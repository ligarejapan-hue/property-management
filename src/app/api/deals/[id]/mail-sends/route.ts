import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requireDeal } from "@/lib/deals/guard";
import { loadMailSendConfig } from "@/lib/mail/mail-config";
import { sendMailWithAttachments, type MailAttachment } from "@/lib/mail/transport";
import { getStorage } from "@/lib/storage";
import { loadCompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { canPreviewRegistry, REGISTRY_HIDDEN_FILE_LABEL } from "@/lib/attachments/registry-visibility";
import { canOpenReferralDocument } from "@/lib/uploads-authorization";
import {
  SENDING_STALE_MS,
  isDefiniteSmtpFailure,
  isPlainMailText,
  sendStateLabel,
} from "@/lib/agent-inquiry/material-send";
import { guardSendableFiles } from "@/lib/agent-inquiry/material-send-service";
import { DEAL_DOC_MIME, isDealDocumentStorageKey } from "@/lib/deals/documents/issue";
import { DEAL_MAIL_LIMITS, DEAL_MAIL_LIMIT_LABEL, DEAL_MAIL_MAX_RECIPIENTS } from "@/lib/deals/mail-send-limits";
import {
  IDENTITY_HIDDEN_FILE_LABEL,
  checkDealMailSelection,
  dealSendSummary,
  normalizeRecipients,
  selfCopyMail,
  senderHeaders,
  type DealMailAttachmentRow,
  type DealMailFileType,
  type RecipientState,
} from "@/lib/deals/mail-send";
import {
  canReadDealProperty,
  loadDealAttachments,
  loadDealForMail,
  loadDealMailDocs,
  loadScopeDeals,
} from "@/lib/deals/mail-send-service";

const NO_STORE = { "Cache-Control": "no-store" };
type Ctx = { params: Promise<{ id: string }> };
const idOf = async (ctx: Ctx) => z.string().uuid().parse((await ctx.params).id);
const ATTACHMENT_HIDDEN_FILE_LABEL = "物件の添付ファイル";
const NOT_SELECTABLE_MESSAGE = "送れないファイルが含まれています。画面を開き直してください";
const uniqueIds = z
  .array(z.string().uuid())
  .max(DEAL_MAIL_LIMITS.maxFiles)
  .refine((a) => new Set(a).size === a.length);

const sendSchema = z
  .object({
    to: z.array(z.string().trim().max(254)).min(1).max(DEAL_MAIL_MAX_RECIPIENTS),
    subject: z
      .string()
      .trim()
      .min(1)
      .max(DEAL_MAIL_LIMITS.subject)
      .refine((v) => !/[\r\n]/.test(v) && isPlainMailText(v)),
    // 本文は資料送付と同じ決まり(改行・タブ以外の制御文字を受けない)。
    body: z.string().min(1).max(DEAL_MAIL_LIMITS.body).refine(isPlainMailText),
    documentIds: uniqueIds,
    attachmentIds: uniqueIds,
    sender: z.enum(["self", "info"]),
    clientToken: z.string().uuid(),
  })
  .strict();

type AuditRow = { userId: string; action: string; targetTable: string; targetId: string; detail: Record<string, unknown> };
type StoredState = RecipientState | "sending";

/** 記録の行の状態(送信中のまま失敗の印がある・10分を過ぎた=届いたか分からない)。 */
function storedState(r: { result: "sending" | "sent" | "failed"; errorCode: string | null }, createdAt: Date, now: Date): StoredState {
  if (r.result === "sent") return "sent";
  if (r.result === "failed") return "failed";
  if (r.errorCode) return "unknown";
  return now.getTime() - createdAt.getTime() > SENDING_STALE_MS ? "unknown" : "sending";
}

/** 宛先1件の結果を書く(一時的な失敗は3回までやり直す・送信中の行だけ書く=二重に書かない)。 */
async function finishRecipient(
  recipientId: string,
  data: { result?: "sent" | "failed"; errorCode?: string; finishedAt: Date },
): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    try {
      await prisma.dealMailSendRecipient.updateMany({ where: { id: recipientId, result: "sending", errorCode: null }, data });
      return true;
    } catch (e) {
      // ⚠宛先・ファイル名は出さない(名前の種類と回数だけ)。
      console.error("[deal-mail] mark recipient failed", { attempt: i + 1, name: e instanceof Error ? e.name : "Unknown" });
      if (i < 2) await new Promise((r) => setTimeout(r, 200 * (i + 1)));
    }
  }
  return false;
}

/** 1通送って結果を書く。 */
async function sendOne(
  config: NonNullable<Awaited<ReturnType<typeof loadMailSendConfig>>>,
  recipientId: string,
  mail: Parameters<typeof sendMailWithAttachments>[1],
): Promise<RecipientState> {
  const r = await sendMailWithAttachments(config, mail);
  const finishedAt = new Date();
  if (r.ok) {
    await finishRecipient(recipientId, { result: "sent", finishedAt });
    return "sent";
  }
  if (isDefiniteSmtpFailure(r.code)) {
    await finishRecipient(recipientId, { result: "failed", errorCode: r.code ?? undefined, finishedAt });
    return "failed";
  }
  // 送れたか分からない(時間切れ・切断)=送信中のまま失敗の印だけ付ける。同じ鍵の押し直しで2通目を出さない。
  await finishRecipient(recipientId, { errorCode: r.code ?? "UNKNOWN", finishedAt });
  return "unknown";
}

/** 送った記録(新しい順に 50 件)。 */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const { session, perms } = await requireDeal("read");
    const id = await idOf(ctx);
    const deal = await loadDealForMail(id);
    // 物件の添付を見られない人には、添付の名前を出さない(添付の一覧と同じ線・送ったこと・大きさは見せる)。
    const showAttachmentNames = await canReadDealProperty(deal.propertyId, session, perms);
    const rows = await prisma.dealMailSend.findMany({
      where: { dealId: id },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true, createdAt: true, subject: true, senderMode: true, attachments: true, totalSize: true,
        sentBy: { select: { name: true } },
        recipients: {
          orderBy: { sortOrder: "asc" },
          select: { id: true, toAddress: true, isSelfCopy: true, result: true, errorCode: true },
        },
      },
    });
    const now = new Date();
    // 謄本PDFの元の名前は registry_pdf:preview の無い人に、本人確認書類の名前は開けない人に出さない(送ったこと・大きさは見せる)。
    const showRegistryName = canPreviewRegistry(perms);
    const showIdentityName = canOpenReferralDocument(perms);
    const mask = (list: unknown): unknown =>
      !Array.isArray(list)
        ? []
        : list.map((a) => {
            if (!a || typeof a !== "object") return a;
            const t = (a as { type?: unknown }).type;
            if ((a as { kind?: unknown }).kind === "attachment" && !showAttachmentNames) {
              return { ...(a as object), fileName: ATTACHMENT_HIDDEN_FILE_LABEL };
            }
            // 謄本かつ本人確認書類(同じファイルを両方の記録が指す)もある=両方の権限がそろうときだけ元の名前。
            const isIdentity = t === "identity" || (a as { identity?: unknown }).identity === true;
            if (isIdentity && !showIdentityName) return { ...(a as object), fileName: IDENTITY_HIDDEN_FILE_LABEL };
            if (t === "registry" && !showRegistryName) return { ...(a as object), fileName: REGISTRY_HIDDEN_FILE_LABEL };
            return a;
          });
    return NextResponse.json(
      {
        items: rows.map((r) => ({
          id: r.id,
          createdAt: r.createdAt,
          subject: r.subject,
          senderMode: r.senderMode,
          totalSize: r.totalSize,
          sentByName: r.sentBy.name,
          attachments: mask(r.attachments),
          recipients: r.recipients.map((x) => ({
            id: x.id,
            to: x.toAddress,
            isSelfCopy: x.isSelfCopy,
            state: sendStateLabel({ result: x.result, createdAt: r.createdAt, errorCode: x.errorCode }, now),
          })),
        })),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * 取引の書類をメールで送る。1人ずつ別のメール(cc・bcc は使わない)・同じファイルを付ける。最後に自分へ控えを1通。
 * 応答: 全部送れた=201 / 一部送れなかった=200(partial) / 全部はっきり送れなかった=502。
 */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const { session, perms } = await requireDeal("read");
    const id = await idOf(ctx);
    const input = sendSchema.parse(await parseJsonBody(request));

    // 同じ人が同じ鍵で押し直した=送らずに前の結果を返す。鍵は取引ごと(別の取引の結果は返さない)。
    const replay = async () => {
      const prev = await prisma.dealMailSend.findFirst({
        where: { sentById: session.id, clientToken: input.clientToken },
        select: {
          id: true, dealId: true, createdAt: true,
          recipients: {
            orderBy: { sortOrder: "asc" },
            select: { id: true, toAddress: true, isSelfCopy: true, result: true, errorCode: true },
          },
        },
      });
      if (!prev) return null;
      if (prev.dealId !== id) throw new ApiError(409, "画面を開き直してから送ってください", "CLIENT_TOKEN_MISMATCH");
      const now = new Date();
      const self = prev.recipients.find((r) => r.isSelfCopy);
      return NextResponse.json(
        {
          id: prev.id,
          results: prev.recipients
            .filter((r) => !r.isSelfCopy)
            .map((r) => ({ recipientId: r.id, to: r.toAddress, state: storedState(r, prev.createdAt, now) })),
          selfCopy: self ? storedState(self, prev.createdAt, now) : "skipped",
          replayed: true,
        },
        { headers: NO_STORE },
      );
    };
    const prev = await replay();
    if (prev) return prev;

    const deal = await loadDealForMail(id);
    const me = await prisma.user.findUnique({ where: { id: session.id }, select: { name: true, email: true } });
    const rec = normalizeRecipients(input.to, me?.email);
    if (!rec.ok) {
      const msg = {
        INVALID_ADDRESS: "宛先のメールアドレスを、1件ずつ正しい形で入れてください",
        NO_RECIPIENTS: "宛先を入れてください",
        TOO_MANY_RECIPIENTS: `一度に送れるのは ${DEAL_MAIL_MAX_RECIPIENTS} 人までです`,
        DUPLICATE_RECIPIENT: "同じ宛先が2回入っています",
      }[rec.code];
      throw new ApiError(400, msg, rec.code);
    }
    const config = await loadMailSendConfig();
    if (!config) throw new ApiError(409, "管理画面のメール設定が必要です", "MAIL_NOT_CONFIGURED");

    // 送る直前に DB から読み直して確かめ直す(画面の古い一覧・手で作った要求を通さない)。
    const docs = input.documentIds.length > 0 ? await loadDealMailDocs(id, input.documentIds) : [];
    let atts: DealMailAttachmentRow[] = [];
    let scopeDeals: Awaited<ReturnType<typeof loadScopeDeals>> = [];
    if (input.attachmentIds.length > 0) {
      // 物件の添付を見られない人(物件の無い取引も)は、添付を送れない。
      if (!(await canReadDealProperty(deal.propertyId, session, perms))) {
        throw new ApiError(400, NOT_SELECTABLE_MESSAGE, "NOT_SELECTABLE");
      }
      [atts, scopeDeals] = await Promise.all([
        loadDealAttachments(deal.propertyId!, input.attachmentIds),
        loadScopeDeals(deal.propertyId!),
      ]);
    }
    const sel = checkDealMailSelection({
      docs, atts, documentIds: input.documentIds, attachmentIds: input.attachmentIds, deal, deals: scopeDeals, perms,
    });
    if (!sel.ok) {
      const msg = {
        NOT_SELECTABLE: NOT_SELECTABLE_MESSAGE,
        TOO_LARGE: `ファイルの合計が ${DEAL_MAIL_LIMIT_LABEL} を超えています`,
        NO_FILES: "送るファイルを選んでください",
        TOO_MANY: `一度に送れるのは ${DEAL_MAIL_LIMITS.maxFiles} ファイルまでです`,
      }[sel.code];
      throw new ApiError(400, msg, sel.code);
    }
    // 発行した書類は、この取引の書類の置き場所にあるものだけ。
    const dealPrefix = `deals/${id.toLowerCase()}/`;
    for (const d of sel.docs) {
      if (!d.pdfKey || !isDealDocumentStorageKey(d.pdfKey) || !d.pdfKey.toLowerCase().startsWith(dealPrefix)) {
        throw new ApiError(400, NOT_SELECTABLE_MESSAGE, "NOT_SELECTABLE");
      }
    }
    // 添付はファイルごとに /uploads と同じ守りを通す(ダウンロードの扱い・本人確認書類は開ける人だけ)。
    const checks = sel.atts.length > 0
      ? await guardSendableFiles(sel.atts, session, perms, { propertyId: deal.propertyId!, allowIdentity: true })
      : [];
    const guarded = sel.atts.map((row, i) => {
      const g = checks[i];
      if (!g.ok) throw new ApiError(400, NOT_SELECTABLE_MESSAGE, "NOT_SELECTABLE");
      return { row, ...g };
    });

    // 実際に読んだ大きさで上限を確かめる(記録の大きさは手で書ける)。
    const storage = getStorage();
    const files: MailAttachment[] = [];
    // identity=本人確認書類の印(謄本と両方に当たるときも残す=履歴で両方の権限を求める・@codex P1)。
    const record: {
      kind: "document" | "attachment"; id: string; fileName: string; fileSize: number; type: DealMailFileType; identity?: true;
    }[] = [];
    let readBytes = 0;
    const take = (n: number) => {
      readBytes += n;
      if (readBytes > DEAL_MAIL_LIMITS.maxTotalBytes) {
        throw new ApiError(400, `ファイルの合計が ${DEAL_MAIL_LIMIT_LABEL} を超えています`, "TOO_LARGE");
      }
    };
    for (const d of sel.docs) {
      const got = await storage.read(d.pdfKey!);
      const fileName = `${d.fileBaseName}.pdf`;
      if (!got) throw new ApiError(409, `「${fileName}」を読み出せませんでした`, "FILE_UNAVAILABLE");
      take(got.body.length);
      files.push({ filename: fileName, content: got.body, contentType: DEAL_DOC_MIME.pdf });
      record.push({ kind: "document", id: d.id, fileName, fileSize: got.body.length, type: "document" });
    }
    for (const g of guarded) {
      const got = await storage.read(g.key);
      if (!got) throw new ApiError(409, `「${g.row.fileName}」を読み出せませんでした`, "FILE_UNAVAILABLE");
      take(got.body.length);
      // ファイルの種類もストレージの値を使う(記録の mimeType は手で書ける)。
      files.push({ filename: g.row.fileName, content: got.body, contentType: got.contentType });
      const type: DealMailFileType = g.effectiveType === "registry" ? "registry" : g.identity ? "identity" : "general";
      record.push({
        kind: "attachment", id: g.row.id, fileName: g.row.fileName, fileSize: got.body.length, type,
        ...(g.identity ? { identity: true as const } : {}),
      });
    }

    // 予約(一意制約で二重送信を防ぐ)。宛先ごとの行と、控えの行を同じ取引で作る。
    const selfAddress = rec.selfCopy ? me!.email.trim() : null;
    let claim: { id: string; recipients: { id: string; toAddress: string; isSelfCopy: boolean; sortOrder: number }[] };
    try {
      claim = await prisma.$transaction(async (tx) =>
        tx.dealMailSend.create({
          data: {
            dealId: id,
            sentById: session.id,
            subject: input.subject,
            senderMode: input.sender,
            attachments: record,
            totalSize: readBytes,
            clientToken: input.clientToken,
            recipients: {
              create: [
                ...rec.to.map((to, i) => ({ toAddress: to, sortOrder: i, isSelfCopy: false })),
                ...(selfAddress ? [{ toAddress: selfAddress, sortOrder: rec.to.length, isSelfCopy: true }] : []),
              ],
            },
          },
          select: {
            id: true,
            recipients: { orderBy: { sortOrder: "asc" }, select: { id: true, toAddress: true, isSelfCopy: true, sortOrder: true } },
          },
        }),
      );
    } catch (e) {
      if ((e as { code?: string } | null)?.code === "P2002") {
        const again = await replay();
        if (again) return again;
      }
      throw e;
    }

    const company = input.sender === "self" ? await loadCompanyProfile() : null;
    const headers = senderHeaders(input.sender, { name: me?.name ?? "", email: me?.email ?? null }, company?.nameJa ?? "");
    // 1人ずつ順に送る(同じファイルの中身を使い回す)。cc・bcc は使わない。
    const results: { recipientId: string; to: string; state: RecipientState }[] = [];
    for (const r of claim.recipients.filter((x) => !x.isSelfCopy)) {
      const state = await sendOne(config, r.id, {
        to: r.toAddress, subject: input.subject, text: input.body, attachments: files, ...headers,
      });
      results.push({ recipientId: r.id, to: r.toAddress, state });
    }

    // 自分への控え(ファイルは付けない=送った宛先と結果・付けたファイルの名前・本文)。失敗しても全体の結果は変えない。
    let selfCopy: RecipientState | "skipped" = "skipped";
    const selfRow = claim.recipients.find((x) => x.isSelfCopy);
    if (selfRow) {
      const copy = selfCopyMail({
        subject: input.subject,
        body: input.body,
        results: results.map((r) => ({ to: r.to, state: r.state })),
        fileNames: record.map((f) => f.fileName),
      });
      try {
        selfCopy = await sendOne(config, selfRow.id, { to: selfRow.toAddress, subject: copy.subject, text: copy.text, attachments: [], ...headers });
      } catch (e) {
        selfCopy = "unknown";
        console.error("[deal-mail] self copy failed", { name: e instanceof Error ? e.name : "Unknown" });
      }
    }

    const summary = dealSendSummary(results.map((r) => r.state));
    // 監査は、届いたか届いたかもしれない宛先があるときだけ(全部はっきり送れなかった=何も渡していない)。
    // ⚠宛先・ファイル名・件名は書かない(操作・ID・件数だけ)。
    if (summary.sent + summary.unknown > 0) {
      const auditRows: AuditRow[] = [
        {
          userId: session.id,
          action: "deal_mail_send",
          targetTable: "deals",
          targetId: id,
          detail: {
            sendId: claim.id,
            recipients: results.length,
            sent: summary.sent,
            failed: summary.failed,
            unknown: summary.unknown,
            selfCopy,
            sender: input.sender,
            documents: sel.docs.length,
            attachments: guarded.length,
            files: files.length,
            totalSize: readBytes,
          },
        },
        // 謄本の取り扱いの記録(実際の謄本の記録を指す・選んだ添付が別の記録ならそれも残す)。
        ...guarded
          .filter((g) => g.effectiveType === "registry")
          .map((g) => ({
            userId: session.id,
            action: "registry_pdf_mail_send",
            targetTable: "attachments",
            targetId: g.registryAttachmentId ?? g.row.id,
            detail: {
              dealId: id,
              sendId: claim.id,
              ...(g.registryAttachmentId && g.registryAttachmentId !== g.row.id ? { selectedAttachmentId: g.row.id } : {}),
            },
          })),
        // 本人確認書類の取り扱いの記録。
        ...guarded
          .filter((g) => g.identity)
          .map((g) => ({
            userId: session.id,
            action: "identity_document_mail_send",
            targetTable: "attachments",
            targetId: g.identityAttachmentId ?? g.row.id,
            detail: { dealId: id, sendId: claim.id },
          })),
      ];
      try {
        await prisma.$transaction(async (tx) => {
          await tx.auditLog.createMany({ data: auditRows.map((a) => ({ ...a, detail: a.detail as object })) });
        });
      } catch (e) {
        console.error("[deal-mail] audit write failed", { name: e instanceof Error ? e.name : "Unknown" });
        for (const row of auditRows) await writeAuditLog(row);
      }
    }

    const payload = { id: claim.id, results, selfCopy };
    if (summary.status === 502) {
      return NextResponse.json(
        { ...payload, error: { code: "SEND_FAILED", message: "送れませんでした。時間をおいてもう一度お試しください" } },
        { status: 502, headers: NO_STORE },
      );
    }
    return NextResponse.json(
      summary.partial ? { ...payload, partial: true } : payload,
      { status: summary.status, headers: NO_STORE },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
