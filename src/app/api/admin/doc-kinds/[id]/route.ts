import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, getApiSession, getUserPermissions, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRow } from "@/lib/property-record-guard";
import { DUPLICATE_KIND_MESSAGE, canManageDocKinds } from "@/lib/doc-classify/doc-kind-access";
import {
  CUSTOM_KIND_STAGES,
  checkCustomKindName,
  conflictsWithCustomKind,
  conflictsWithFixedKind,
  isCustomKindCode,
  retitleForRenamedKind,
  sortCustomKinds,
} from "@/lib/doc-classify/custom-kinds";
import { uniqueDocTitle } from "@/lib/doc-classify/title";

// ---------- PATCH /api/admin/doc-kinds/:id  作った種類を直す(管理者だけ・2026-11-30 発注者) ----------
// { name?, stage?, move?: "up"|"down", isActive? } のどれか1つ以上。決まった種類(コードの表)は直せない(この表に無い)。
// - 段階を直したら、その種類が付いている添付も新しい段階へ移す(doc_stage を書き換える・発注者決定)。
// - 名前を直したら、その種類が付いている添付のそろえた名前(docTitle)の頭も新しい名前にする(発注者決定)。
//   ⚠ドライブへ写したファイルは、同期のときに新しい名前に直る(段階のフォルダは移らない=前のフォルダのまま)。
// - 使わないにしても、付いている添付はそのまま(名前も出し続ける)。新しく付けられなくなるだけ。
// ⚠ロックの順番は「物件の行 → 種類の行」(custom-kinds-db.ts の説明)。

const NO_STORE = { "Cache-Control": "no-store" };

const patchSchema = z
  .object({
    name: z.string().max(200).optional(),
    stage: z.enum(CUSTOM_KIND_STAGES).optional(),
    move: z.enum(["up", "down"]).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

const CONFLICT_MESSAGE = "ほかの人が同時にこの種類を付けました。もう一度押してください";
const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

class Conflict extends Error {}

/**
 * 付いている添付が多い種類でも直せるように、tx の時間の上限を延ばす(既定の 5 秒では、数百の物件の
 * ロックと名前の書き換えで切れて 500 になる・提出前レビュー)。
 */
const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 } as const;

interface KindRow {
  id: string;
  code: string;
  name: string;
  stage: string;
  sort_order: number;
  is_active: boolean;
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);
    if (!canManageDocKinds(perms)) {
      throw new ApiError(403, "添付ファイルの種類を直すのは管理者だけです", "FORBIDDEN");
    }
    if (!z.string().uuid().safeParse(id).success) throw new ApiError(404, "種類が見つかりません", "NOT_FOUND");
    const parsed = patchSchema.safeParse(await parseJsonBody(request));
    if (!parsed.success) throw new ApiError(422, "直す内容が読めません", "VALIDATION_ERROR");
    const body = parsed.data;
    if (body.name === undefined && body.stage === undefined && body.move === undefined && body.isActive === undefined) {
      throw new ApiError(422, "直す内容がありません", "VALIDATION_ERROR");
    }
    let newName: string | undefined;
    if (body.name !== undefined) {
      const checked = checkCustomKindName(body.name);
      if (!checked.ok) throw new ApiError(422, checked.reason, "VALIDATION_ERROR");
      newName = checked.name;
    }

    const before = await prisma.attachmentDocKind.findUnique({ where: { id }, select: { id: true, code: true } });
    if (!before) throw new ApiError(404, "種類が見つかりません", "NOT_FOUND");

    let result;
    try {
      result = await prisma.$transaction(async (tx) => {
        // ① 名前・段階を直すときだけ、その種類が付いている添付の物件の行を先にロック(並びを決めてデッドロックを避ける)。
        //   使わない/使うに戻す・並び順だけなら添付は触らない=種類の行のロックだけでよい(付ける側は物件のロックの
        //   あとに種類の行を FOR SHARE で読むので、使わない印は確実に効く)。
        const touchesAttachments = body.name !== undefined || body.stage !== undefined;
        const owners = touchesAttachments
          ? await tx.attachment.findMany({
              where: { docKind: before.code, targetType: "property" },
              select: { targetId: true },
              distinct: ["targetId"],
            })
          : [];
        const lockedProperties = [...new Set(owners.map((o) => o.targetId))].sort();
        for (const propertyId of lockedProperties) await lockPropertyRow(tx, propertyId);

        // ①' 並び順を動かすときは、同じ段階の種類の行をすべて id の順にロックしてから(自分の行もここで取る)。
        //   自分の行だけ先に取ると、2人が同じ段階で別の種類を同時に動かしたとき、お互いの行を待ってデッドロックになる
        //   (@codex P2)。並び順だけの直しは物件の行を取らないので、物件 → 種類の順は崩れない。
        if (body.move) {
          await tx.$queryRaw`
            SELECT id
            FROM attachment_doc_kinds
            WHERE stage = (SELECT stage FROM attachment_doc_kinds WHERE id = ${id}::uuid)
            ORDER BY id
            FOR UPDATE
          `;
        }

        // ② 種類の行をロックして読み直す。
        const rows = await tx.$queryRaw<KindRow[]>`
          SELECT id, code, name, stage, sort_order, is_active
          FROM attachment_doc_kinds
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const cur = rows[0];
        if (!cur) throw new ApiError(404, "種類が見つかりません", "NOT_FOUND");

        const nextName = newName ?? cur.name;
        const nextStage = body.stage ?? cur.stage;
        const renamed = nextName !== cur.name;
        const moved = nextStage !== cur.stage;
        if (renamed || moved) {
          if (conflictsWithFixedKind(nextStage, nextName)) throw new ApiError(409, DUPLICATE_KIND_MESSAGE, "DUPLICATE");
          const sameStage = await tx.attachmentDocKind.findMany({
            where: { stage: nextStage },
            select: { id: true, stage: true, name: true },
          });
          if (conflictsWithCustomKind(sameStage, nextStage, nextName, cur.id)) {
            throw new ApiError(409, DUPLICATE_KIND_MESSAGE, "DUPLICATE");
          }
        }

        const data: { name?: string; stage?: string; sortOrder?: number; isActive?: boolean } = {};
        if (renamed) data.name = nextName;
        if (moved) {
          data.stage = nextStage;
          const agg = await tx.attachmentDocKind.aggregate({ where: { stage: nextStage }, _max: { sortOrder: true } });
          data.sortOrder = (agg._max.sortOrder ?? 0) + 1;
        }
        if (body.isActive !== undefined && body.isActive !== cur.is_active) data.isActive = body.isActive;

        // ③ 並び順(同じ段階の中で1つ上・下と入れ替える。並び順は 1..n に振り直す)。
        let reordered = false;
        if (body.move && !moved) {
          const list = sortCustomKinds(
            await tx.attachmentDocKind.findMany({
              where: { stage: cur.stage },
              select: { id: true, name: true, sortOrder: true },
            }),
          );
          const at = list.findIndex((k) => k.id === cur.id);
          const to = body.move === "up" ? at - 1 : at + 1;
          if (at >= 0 && to >= 0 && to < list.length) {
            [list[at], list[to]] = [list[to], list[at]];
            for (const [i, k] of list.entries()) {
              if (k.sortOrder !== i + 1) {
                await tx.attachmentDocKind.update({ where: { id: k.id }, data: { sortOrder: i + 1 } });
              }
            }
            reordered = true;
          }
        }

        const changed = Object.keys(data).length > 0 || reordered;
        if (changed) {
          await tx.attachmentDocKind.update({
            where: { id: cur.id },
            data: { ...data, updatedById: session.id, updatedAt: new Date() },
          });
        }

        // ④ 付いている添付を直す(段階・そろえた名前)。ロックしていない物件の添付があれば、やり直し。
        let movedAttachments = 0;
        let retitledAttachments = 0;
        if (renamed || moved) {
          const atts = await tx.attachment.findMany({
            where: { docKind: cur.code, targetType: "property" },
            select: { id: true, targetId: true, docTitle: true, isDeleted: true },
          });
          const locked = new Set(lockedProperties);
          if (atts.some((a) => !locked.has(a.targetId))) throw new Conflict();
          if (moved && atts.length > 0) {
            const r = await tx.attachment.updateMany({
              where: { docKind: cur.code, targetType: "property" },
              data: { docStage: nextStage },
            });
            movedAttachments = r.count;
          }
          if (renamed) {
            const byProperty = new Map<string, typeof atts>();
            for (const a of atts) byProperty.set(a.targetId, [...(byProperty.get(a.targetId) ?? []), a]);
            for (const [propertyId, list] of byProperty) {
              const mine = new Set(list.map((a) => a.id));
              const others = await tx.attachment.findMany({
                where: { targetType: "property", targetId: propertyId, isDeleted: false, docTitle: { not: null } },
                select: { id: true, docTitle: true },
              });
              // 同じ物件のほかの名前と重ならないように(重なれば _2・_3)。直す添付の古い名前は数えない。
              const taken = new Set(others.filter((o) => !mine.has(o.id)).map((o) => o.docTitle as string));
              for (const a of list) {
                const next = retitleForRenamedKind(a.docTitle, cur.name, nextName);
                if (next === null) {
                  if (a.docTitle) taken.add(a.docTitle);
                  continue;
                }
                const unique = a.isDeleted ? next : uniqueDocTitle(next, taken);
                if (!a.isDeleted) taken.add(unique);
                if (unique !== a.docTitle) {
                  await tx.attachment.update({ where: { id: a.id }, data: { docTitle: unique } });
                  retitledAttachments++;
                }
              }
            }
          }
        }

        return {
          cur,
          changed,
          renamed,
          moved,
          activeChanged: data.isActive !== undefined,
          reordered,
          nextName,
          nextStage,
          movedAttachments,
          retitledAttachments,
        };
      }, TX_OPTIONS);
    } catch (e) {
      if (e instanceof Conflict) throw new ApiError(409, CONFLICT_MESSAGE, "CONFLICT");
      if (isUniqueViolation(e)) throw new ApiError(409, DUPLICATE_KIND_MESSAGE, "DUPLICATE");
      throw e;
    }

    if (result.changed) {
      // 名前は個人情報ではない(種類の名前)。添付のファイル名は残さない(件数だけ)。
      const action =
        result.activeChanged && !result.renamed && !result.moved && !result.reordered
          ? body.isActive
            ? "doc_kind_reactivate"
            : "doc_kind_deactivate"
          : "doc_kind_update";
      await writeAuditLog({
        userId: session.id,
        action,
        targetTable: "attachment_doc_kinds",
        targetId: result.cur.id,
        detail: {
          code: result.cur.code,
          stage: result.nextStage,
          name: result.nextName,
          ...(result.moved ? { previousStage: result.cur.stage, movedAttachments: result.movedAttachments } : {}),
          ...(result.renamed ? { previousName: result.cur.name, retitledAttachments: result.retitledAttachments } : {}),
          ...(result.reordered ? { reordered: true } : {}),
          ...(result.activeChanged ? { isActive: body.isActive } : {}),
          result: "updated",
        },
      });
    }

    const kind = await prisma.attachmentDocKind.findUnique({
      where: { id },
      select: { id: true, code: true, name: true, stage: true, sortOrder: true, isActive: true },
    });
    return NextResponse.json(
      { kind, movedAttachments: result.movedAttachments, retitledAttachments: result.retitledAttachments },
      { headers: NO_STORE },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

// ---------- DELETE /api/admin/doc-kinds/:id  作った種類を消す(管理者だけ・2026-12-11 発注者) ----------
// 実機確認で作った試しの種類を画面で片付けるため。消せるのは、その種類が1件も使われていない種類だけ。
// - 数えるもの: 添付(attachments.doc_kind)=ゴミ箱の添付も数える(戻せるため)・物件以外に付いた添付も数える、
//   受け取り箱(report_inbox_items.doc_kind)。どれか1件でもあれば 409(使わないにする、を案内)。
// - FK は無い(文字の写し)ので、ロックで守る: 種類の行を FOR UPDATE → 数える → 消す。
//   付ける側は物件の行のあとに種類の行を FOR SHARE で読む(custom-kinds-db.ts)=消している途中に付けられたら、
//   付けた側の確定を待ってから数える。消したあとに付けようとした側は「知らない種類」で断られる。
// - 消すと段階+名前の一意が外れる=同じ名前でまた作れる。
// - 決まった種類(コードの表)はこの表に無い。万一 custom_ でない行があっても消さない。
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);
    if (!canManageDocKinds(perms)) {
      throw new ApiError(403, "添付ファイルの種類を消すのは管理者だけです", "FORBIDDEN");
    }
    if (!z.string().uuid().safeParse(id).success) throw new ApiError(404, "種類が見つかりません", "NOT_FOUND");

    const deleted = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<KindRow[]>`
        SELECT id, code, name, stage, sort_order, is_active
        FROM attachment_doc_kinds
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const cur = rows[0];
      if (!cur) throw new ApiError(404, "種類が見つかりません", "NOT_FOUND");
      if (!isCustomKindCode(cur.code)) {
        throw new ApiError(422, "決まった種類は消せません", "BUILTIN_KIND");
      }
      // ⚠isDeleted で絞らない(ゴミ箱の添付も数える)・targetType でも絞らない。
      const attachmentCount = await tx.attachment.count({ where: { docKind: cur.code } });
      const inboxCount = await tx.reportInboxItem.count({ where: { docKind: cur.code } });
      if (attachmentCount > 0 || inboxCount > 0) {
        const parts = [
          ...(attachmentCount > 0 ? [`この種類が付いた添付が ${attachmentCount} 件(ゴミ箱の分も含みます)`] : []),
          ...(inboxCount > 0 ? [`受け取り箱に ${inboxCount} 件`] : []),
        ];
        throw new ApiError(
          409,
          `${parts.join("・")}あるため消せません。新しく選べないようにするには「使わない」にしてください`,
          "KIND_IN_USE",
        );
      }
      await tx.attachmentDocKind.delete({ where: { id: cur.id } });
      return cur;
    });

    // 種類の名前は個人情報ではないが、detail は code・段階・件数だけにする(名前は残さない)。
    await writeAuditLog({
      userId: session.id,
      action: "doc_kind_delete",
      targetTable: "attachment_doc_kinds",
      targetId: deleted.id,
      detail: { code: deleted.code, stage: deleted.stage, attachmentCount: 0, inboxCount: 0, result: "deleted" },
    });
    return NextResponse.json({ deleted: deleted.id }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}
