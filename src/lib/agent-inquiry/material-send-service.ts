import prisma from "@/lib/prisma";
import { ApiError, type ApiSession, type PermissionEntry } from "@/lib/api-helpers";
import { assertPropertyReadable } from "@/lib/agent-inquiry/property-access";
import { MAIL_CONFIG_ID } from "@/lib/mail/mail-config";
import {
  DEFAULT_MATERIAL_BODY,
  DEFAULT_MATERIAL_SUBJECT,
  fillMaterialTemplate,
  propertyDisplayName,
  type MaterialAttachmentRow,
} from "./material-send";
import { DESK_PROPERTY_SELECT, toDeskProperty } from "./desk-property";
import { hasPermission } from "@/lib/permissions";
import {
  authorizeUploadAccess,
  canOpenReferralDocument,
  escapePrismaLikePattern,
  isOwnerPiiDocument,
  isOwnerPiiDocumentType,
  resolveProtectedServeMeta,
  resolveStoredFileUrlToKey,
} from "@/lib/uploads-authorization";

export const MATERIAL_ATTACHMENT_SELECT = {
  id: true, targetType: true, targetId: true, type: true, isDeleted: true,
  fileName: true, fileSize: true, fileUrl: true, mimeType: true, createdAt: true, docKind: true,
} as const;

/** 反響を読み、資料請求か・物件を開けるかを確かめる(候補・記録・送信で共通)。 */
export async function loadMaterialInquiry(id: string, session: ApiSession, perms: PermissionEntry[]) {
  const q = await prisma.agentInquiry.findUnique({
    where: { id },
    select: {
      id: true, kind: true, status: true, version: true, propertyId: true, contactName: true, contactEmail: true,
      agent: { select: { companyName: true } },
      agentNameText: true,
      // 物件名は受付の窓と同じ作り(棟の名前→建物名→町名まで=番地は出さない)。
      property: { select: DESK_PROPERTY_SELECT },
    },
  });
  if (!q) throw new ApiError(404, "反響が見つかりません", "NOT_FOUND");
  if (q.kind !== "material_request") throw new ApiError(400, "資料請求の反響だけ資料を送れます", "NOT_MATERIAL_REQUEST");
  await assertPropertyReadable(q.propertyId, session, perms);
  return q;
}

/** 物件の添付(削除済みも含めて読む=判定は純関数に任せる)。 */
export async function loadPropertyAttachments(propertyId: string, ids?: string[]): Promise<MaterialAttachmentRow[]> {
  return prisma.attachment.findMany({
    where: { targetType: "property", targetId: propertyId, ...(ids ? { id: { in: ids } } : {}) },
    orderBy: { createdAt: "desc" },
    select: MATERIAL_ATTACHMENT_SELECT,
  });
}

/** registryAttachmentId=謄本として扱うときの、実際の謄本の記録(謄本の監査はこれを指す・@codex 25巡目 P2)。 */
export type MaterialFileGuard =
  | { ok: true; key: string; effectiveType: "general" | "registry"; registryAttachmentId: string | null }
  | { ok: false };

/**
 * 取引の書類のメール用(本人確認書類を許すことがある)。identity=本人確認書類として扱う(監査はこの記録を指す)。
 * ⚠本人確認書類を許すのは opts.allowIdentity かつ canOpenReferralDocument の人だけ(2026-12-20 発注者決定)。
 */
export type SendableFileGuard =
  | {
      ok: true;
      key: string;
      effectiveType: "general" | "registry";
      registryAttachmentId: string | null;
      identity: boolean;
      identityAttachmentId: string | null;
    }
  | { ok: false };
export type SendableFileOpts = { propertyId: string; allowIdentity: boolean };

const BATCH = 50;
type KeyRecords = {
  atts: { id: string; targetType: string; targetId: string; propertyId: string | null; type: string; docKind: string | null }[];
  photoPropertyIds: string[];
  other: boolean; // 棟の写真・巡回の写真
};

/**
 * 頼まれたファイルを指す全部の記録を、まとめて引く(ファイルの数によらず 4 表 × 50 件ごと・@codex 4巡目 P2)。
 * 同じファイル(正規化した key の完全一致)だけを数える。
 */
async function loadKeyRecords(keys: string[]): Promise<Map<string, KeyRecords>> {
  const out = new Map<string, KeyRecords>(keys.map((k) => [k, { atts: [], photoPropertyIds: [], other: false }]));
  const keyOf = (u: string | null | undefined) => {
    const k = resolveStoredFileUrlToKey(u);
    return k != null && out.has(k) ? k : null;
  };
  for (let i = 0; i < keys.length; i += BATCH) {
    const likes = keys.slice(i, i + BATCH).map((k) => ({ contains: escapePrismaLikePattern(k) }));
    const both = likes.flatMap((like) => [{ fileUrl: like }, { thumbnailUrl: like }]);
    const [atts, photos, buildingPhotos, pinPhotos] = await Promise.all([
      prisma.attachment.findMany({
        where: { OR: likes.map((like) => ({ fileUrl: like })) },
        select: { id: true, targetType: true, targetId: true, propertyId: true, fileUrl: true, type: true, docKind: true },
      }),
      prisma.propertyPhoto.findMany({ where: { OR: both }, select: { propertyId: true, fileUrl: true, thumbnailUrl: true } }),
      prisma.buildingPhoto.findMany({ where: { OR: both }, select: { fileUrl: true, thumbnailUrl: true } }),
      prisma.fieldSurveyPinPhoto.findMany({ where: { OR: both }, select: { fileUrl: true, thumbnailUrl: true } }),
    ]);
    for (const a of atts) {
      const k = keyOf(a.fileUrl);
      if (k) out.get(k)!.atts.push(a);
    }
    for (const p of photos) {
      for (const k of new Set([keyOf(p.fileUrl), keyOf(p.thumbnailUrl)])) if (k) out.get(k)!.photoPropertyIds.push(p.propertyId);
    }
    for (const p of [...buildingPhotos, ...pinPhotos]) {
      for (const k of [keyOf(p.fileUrl), keyOf(p.thumbnailUrl)]) if (k) out.get(k)!.other = true;
    }
  }
  return out;
}

/**
 * そのファイルを送ってよいか(記録だけで決める・DB は引かない)。
 * ⚠送る資料は物件に縛る(@codex P2・3巡目): 両方の物件を開ける人が別の物件のファイルをこの物件の添付として
 *   登録し直しても送らない。別の物件・所有者に付いた添付(削除済みも)・別の物件の写真・棟の写真・巡回の写真
 *   (サムネイルも)・受け取り箱の置き場所・別の物件の置き場所・写真の置き場所は送らない。
 * ⚠反響資料・査定報告書・本人確認書類(docKind)の記録(削除済みも)が同じファイルを指せば送らない。謄本の記録が指せば謄本として扱う。
 */
function decideSendableFile(
  row: MaterialAttachmentRow,
  key: string,
  rec: KeyRecords,
  perms: PermissionEntry[],
  opts: SendableFileOpts,
): SendableFileGuard {
  const propertyId = opts.propertyId;
  if (row.targetId !== propertyId) return { ok: false };
  if (key.startsWith("report-inbox/")) return { ok: false };
  const place = /^properties\/([^/]+)\/([^/]+)\//.exec(key);
  if (place && (place[1] !== propertyId || place[2] === "photos")) return { ok: false };
  if (rec.other || rec.photoPropertyIds.some((id) => id !== propertyId)) return { ok: false };
  const onlyHere = rec.atts.every(
    (a) => a.targetType === "property" && a.targetId === propertyId && (a.propertyId == null || a.propertyId === propertyId),
  );
  if (!onlyHere) return { ok: false };
  // 所有者の個人情報が載った書類の記録(削除済みも・選んだ行も)が同じファイルを指すとき。
  // 反響資料・査定報告書(type)は送らない。本人確認書類(docKind だけ)は、許した送り方で開ける人だけ。
  const piiRecords = [row, ...rec.atts].filter((a) => isOwnerPiiDocument(a));
  if (piiRecords.some((a) => isOwnerPiiDocumentType(a.type))) return { ok: false };
  const identity = piiRecords.length > 0;
  if (identity && !(opts.allowIdentity && canOpenReferralDocument(perms))) return { ok: false };
  const identityAttachmentId = identity
    ? (isOwnerPiiDocument(row) ? row.id : (rec.atts.find((a) => isOwnerPiiDocument(a))?.id ?? null))
    : null;
  const effectiveType = row.type === "registry" || rec.atts.some((a) => a.type === "registry") ? "registry" : "general";
  if (
    effectiveType === "registry" &&
    !(hasPermission(perms, "registry_pdf", "preview") && hasPermission(perms, "registry_pdf", "download"))
  ) {
    return { ok: false };
  }
  const registryAttachmentId =
    effectiveType === "registry" ? (row.type === "registry" ? row.id : (rec.atts.find((a) => a.type === "registry")?.id ?? null)) : null;
  return { ok: true, key, effectiveType, registryAttachmentId, identity, identityAttachmentId };
}

/** 資料送付の形にそろえる(本人確認書類は資料送付では送らない=来ても断る)。 */
function toMaterialGuard(g: SendableFileGuard): MaterialFileGuard {
  if (!g.ok || g.identity) return { ok: false };
  return { ok: true, key: g.key, effectiveType: g.effectiveType, registryAttachmentId: g.registryAttachmentId };
}

/**
 * 候補の一覧用: 記録をまとめて引いて決める(行ごとに DB を引かない・@codex 4巡目 P2)。
 * ⚠物件を開けることは呼ぶ側(loadMaterialInquiry)で確かめ済み。送る直前は guardMaterialFiles でさらに
 *   /uploads と同じ判定も通す。
 */
export async function screenMaterialFiles(
  rows: MaterialAttachmentRow[],
  perms: PermissionEntry[],
): Promise<Map<string, MaterialFileGuard>> {
  const out = new Map<string, MaterialFileGuard>();
  const byProperty = new Map<string, MaterialAttachmentRow[]>();
  for (const r of rows) byProperty.set(r.targetId, [...(byProperty.get(r.targetId) ?? []), r]);
  for (const [propertyId, list] of byProperty) {
    const g = await screenSendableFiles(list, perms, { propertyId, allowIdentity: false });
    for (const [id, v] of g) out.set(id, toMaterialGuard(v));
  }
  return out;
}

/** 候補の一覧用(取引の書類のメールと共通)。物件は opts.propertyId に縛る。 */
export async function screenSendableFiles(
  rows: MaterialAttachmentRow[],
  perms: PermissionEntry[],
  opts: SendableFileOpts,
): Promise<Map<string, SendableFileGuard>> {
  const keyed = rows.map((r) => ({ r, key: resolveStoredFileUrlToKey(r.fileUrl) }));
  const records = await loadKeyRecords([...new Set(keyed.flatMap((x) => (x.key ? [x.key] : [])))]);
  return new Map(
    keyed.map(({ r, key }): [string, SendableFileGuard] => [
      r.id,
      key ? decideSendableFile(r, key, records.get(key)!, perms, opts) : { ok: false },
    ]),
  );
}

/**
 * 送る直前の守り(最大 20 ファイル)。まとめての判定に加えて、/uploads で開くときと同じ守り
 * (authorizeUploadAccess をダウンロードの扱いで・resolveProtectedServeMeta)を1つずつ通す(最終レビュー C1)。
 * ⚠添付の記録は手で fileUrl を書いて登録できる(JSON の登録口)=記録の種類と物件だけでは足りない。
 */
export async function guardMaterialFiles(
  rows: MaterialAttachmentRow[],
  session: ApiSession,
  perms: PermissionEntry[],
): Promise<MaterialFileGuard[]> {
  const out: MaterialFileGuard[] = new Array(rows.length);
  const byProperty = new Map<string, number[]>();
  rows.forEach((r, i) => byProperty.set(r.targetId, [...(byProperty.get(r.targetId) ?? []), i]));
  for (const [propertyId, idx] of byProperty) {
    const g = await guardSendableFiles(idx.map((i) => rows[i]), session, perms, { propertyId, allowIdentity: false });
    idx.forEach((i, j) => (out[i] = toMaterialGuard(g[j])));
  }
  return out;
}

/**
 * 送る直前の守り(資料送付と取引の書類のメールで共通)。opts.allowIdentity=true のときだけ、
 * 本人確認書類を開ける人(canOpenReferralDocument)に本人確認書類を許す。反響資料・査定報告書・受け取り箱は送らない。
 */
export async function guardSendableFiles(
  rows: MaterialAttachmentRow[],
  session: ApiSession,
  perms: PermissionEntry[],
  opts: SendableFileOpts,
): Promise<SendableFileGuard[]> {
  const screened = await screenSendableFiles(rows, perms, opts);
  const identityAllowed = opts.allowIdentity && canOpenReferralDocument(perms);
  const out: SendableFileGuard[] = [];
  for (const r of rows) {
    const g = screened.get(r.id)!;
    if (!g.ok) {
      out.push(g);
      continue;
    }
    if ((await authorizeUploadAccess({ key: g.key, session, permissions: perms, downloadIntent: true })) !== "ok") {
      out.push({ ok: false });
      continue;
    }
    const meta = await resolveProtectedServeMeta(g.key);
    if (meta !== null && meta.kind !== "registry") {
      // 本人確認書類だけは、許した送り方で開ける人に送る。反響資料・査定報告書(受け取り箱も)は送らない。
      if (meta.kind === "identity" && identityAllowed) {
        out.push({ ...g, identity: true, identityAttachmentId: g.identityAttachmentId ?? meta.attachmentId ?? null });
      } else {
        out.push({ ok: false });
      }
      continue;
    }
    if (meta?.kind === "registry" && g.effectiveType !== "registry") {
      out.push(
        hasPermission(perms, "registry_pdf", "preview") && hasPermission(perms, "registry_pdf", "download")
          ? { ...g, effectiveType: "registry", registryAttachmentId: meta.attachmentId ?? null }
          : { ok: false },
      );
      continue;
    }
    out.push(g);
  }
  return out;
}

/**
 * 送信済みでまだ反響へ反映していない記録を反映する(反響を done・宛先を最後に送った先に)(@codex 2巡目 P2)。
 * ⚠送信のあとの反響の更新が落ちても、押し直し・記録を開いたときにここを通って反映し直す。
 *   印(inquiryAppliedAt)を先に付けた人だけが反響を書く=二重に書かない。反映済みなら何もしない。
 *   ⚠反響の version は見ないが、**送った時点から手で変えられた欄は上書きしない**(状態を戻した・宛先を直した、
 *   を古い送信で戻さない)。メモ・担当など別の欄の変更では止めない(@codex 8巡目)。比べるのは
 *   最初の未反映の送信の時点(statusAtSend / contactEmailAtSend)。
 */
export async function applySentMaterialToInquiry(
  inquiryId: string,
  actorUserId: string,
): Promise<{ version: number; statusChanged: boolean; contactChanged: boolean; wrote: boolean } | null> {
  const pendingWhere = { inquiryId, result: "sent" as const, inquiryAppliedAt: null };
  if ((await prisma.agentInquiryMaterialSend.findMany({ where: pendingWhere, select: { id: true }, take: 1 })).length === 0) {
    return null;
  }
  return prisma.$transaction(async (tx) => {
    // 同じ反響の反映し直しは1つずつ(反響の行を押さえてから読む・@codex 9巡目 P2)。
    await tx.$queryRaw`SELECT id FROM agent_inquiries WHERE id = ${inquiryId}::uuid FOR UPDATE`;
    const pending = await tx.agentInquiryMaterialSend.findMany({
      where: pendingWhere,
      orderBy: { reserveSeq: "asc" },
      select: {
        id: true,
        toAddress: true,
        statusAtSend: true,
        contactEmailAtSend: true,
        statusEditSeqAtSend: true,
        contactEmailEditSeqAtSend: true,
        reserveSeq: true,
      },
    });
    if (pending.length === 0) return null;
    const claimed = await tx.agentInquiryMaterialSend.updateMany({
      where: { id: { in: pending.map((p) => p.id) }, inquiryAppliedAt: null },
      data: { inquiryAppliedAt: new Date() },
    });
    if (claimed.count === 0) return null;
    const cur = await tx.agentInquiry.findUnique({
      where: { id: inquiryId },
      select: { status: true, contactEmail: true, version: true, statusEditSeq: true, contactEmailEditSeq: true },
    });
    if (!cur) return null;
    const latest = pending[pending.length - 1];
    // 後から作った送信が先に反映済みなら、古い送信では宛先も状態も書かない(順番が入れ替わって終わった=
    // その後の手の変更を古い時点で戻さない・@codex 20・21巡目 P2)。
    const newerApplied = await tx.agentInquiryMaterialSend.findMany({
      where: {
        inquiryId,
        result: "sent",
        inquiryAppliedAt: { not: null },
        reserveSeq: { gt: latest.reserveSeq },
        id: { notIn: pending.map((p) => p.id) },
      },
      take: 1,
      select: { id: true },
    });
    // ⚠送った後に人が変えたかは、値の一致ではなく**人が変えた回数**で見る(@codex 22巡目 P2): 元の値に戻した・
    //   資料送付が書いた値(回数は増えない)・メモや担当だけの変更、をどれも取り違えない。比べるのは最新の未反映の送信の時点。
    const statusUntouched = cur.statusEditSeq === latest.statusEditSeqAtSend;
    const emailUntouched = cur.contactEmailEditSeq === latest.contactEmailEditSeqAtSend;
    const to = latest.toAddress;
    const setDone = statusUntouched && cur.status !== "done" && newerApplied.length === 0;
    const setEmail = emailUntouched && (cur.contactEmail ?? "") !== to && newerApplied.length === 0;
    if (!setDone && !setEmail) return { version: cur.version, statusChanged: false, contactChanged: false, wrote: false };
    const u = await tx.agentInquiry.update({
      where: { id: inquiryId },
      data: { ...(setDone ? { status: "done" as const } : {}), ...(setEmail ? { contactEmail: to } : {}), version: { increment: 1 } },
      select: { version: true },
    });
    // 反響を書いた監査は、反映済みの印・反響の書き込みと同じ取引で(監査だけ抜けない・@codex 12巡目 P2)。
    await tx.auditLog.create({
      data: {
        userId: actorUserId,
        action: "agent_inquiry_material_apply",
        targetTable: "agent_inquiries",
        targetId: inquiryId,
        detail: { statusChanged: setDone, contactChanged: setEmail },
      },
    });
    return { version: u.version, statusChanged: setDone, contactChanged: setEmail, wrote: true };
  });
}

/** 送れたのに反響へ反映できていない記録があるか(読むだけ=書き換えない)。 */
export async function hasUnappliedMaterialSend(inquiryId: string): Promise<boolean> {
  return (await prisma.agentInquiryMaterialSend.count({ where: { inquiryId, result: "sent", inquiryAppliedAt: null } })) > 0;
}

/**
 * 反映し直し(押し直し・反映し直しの口)。書き換えたときの監査は反映と同じ取引で書く。落ちても画面の操作は止めない。
 * ⚠呼ぶ側で agent_inquiry:write と物件を開けることを確かめてから呼ぶ。
 */
export async function reconcileMaterialSends(inquiryId: string, userId: string): Promise<boolean> {
  try {
    const a = await applySentMaterialToInquiry(inquiryId, userId);
    return a?.wrote === true;
  } catch (e) {
    console.error("[material-send] inquiry reconcile failed", { name: e instanceof Error ? e.name : "Unknown" });
    return false;
  }
}

/** ひな形(未登録なら既定)に差し込んだ件名・本文。 */
export async function initialMaterialText(
  q: Awaited<ReturnType<typeof loadMaterialInquiry>>,
  senderName: string,
): Promise<{ subject: string; body: string }> {
  const row = await prisma.mailConfig.findUnique({
    where: { id: MAIL_CONFIG_ID },
    select: { materialSendSubject: true, materialSendBody: true },
  });
  const v = {
    propertyName: propertyDisplayName(toDeskProperty(q.property)),
    // 名簿に入れずに受け付けた反響は、受付で打った名前(2026-11-25)。
    companyName: q.agent?.companyName ?? q.agentNameText ?? "",
    contactName: q.contactName,
    senderName,
  };
  return {
    subject: fillMaterialTemplate(row?.materialSendSubject || DEFAULT_MATERIAL_SUBJECT, v),
    body: fillMaterialTemplate(row?.materialSendBody || DEFAULT_MATERIAL_BODY, v),
  };
}
