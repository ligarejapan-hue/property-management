import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { writeAuditLog } from "@/lib/audit";
import { recordChangesInTx } from "@/lib/change-log";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { assertActiveUser } from "@/lib/agent-inquiry/user-check";
import { requireDeal, requireDealAdmin, DEAL_VERSION_CONFLICT_MESSAGE } from "@/lib/deals/guard";
import { dealUpdateSchema } from "@/lib/deals/schemas";
import { loadDealSettings } from "@/lib/deals/settings-store";
import { isKnownPropertyKind } from "@/lib/deals/settings";
import { DEAL_TRACKED_FIELDS, dealChangeValues, toDealUpdateData } from "@/lib/deals/change-values";
import { DEAL_DETAIL_SELECT, toDealView } from "@/lib/deals/view";
import { syncDealScheduleSafe, taxesEnteredOf } from "@/lib/deals/schedule-sync";
import { readTerms } from "@/lib/deals/inputs";
import { sellerTaxableOf, taxPartChanged } from "@/lib/deals/calc/settlement";
import type { ScheduleEvent } from "@/lib/deals/schedule";
import { canChangeDealAssignee, canChangeDealStatus, caseStatusWouldMove, syncCaseStatusFromDeals, syncDealDocRetention } from "@/lib/deals/status-link";
import { syncCaseDatesFromDeals } from "@/lib/deals/case-dates-sync";
import { lockPropertyRow } from "@/lib/property-record-guard";
import { summarizePropertyDeals } from "@/lib/property-business-type";
import { supportsUnitFields } from "@/lib/property-building-name";
import { dealParcelOptions, readTargetParcels } from "@/lib/deals/target-parcels";
import { propertySalePriceOf } from "@/lib/deals/business-prefill";
import { withMailbox } from "@/lib/deals/mailbox";
import { withDeliveryBox } from "@/lib/deals/delivery-box";
import { withDealKeys } from "@/lib/deals/deal-keys";
import { brokeragePaidOverOf } from "@/lib/deals/brokerage-paid";
import { computeDealCalc } from "@/lib/deals/calc/deal-calc";
import { jstDateString } from "@/lib/deals/datetime";

type Ctx = { params: Promise<{ id: string }> };
const NO_STORE = { "Cache-Control": "no-store" };
const jsonObject = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const idOf = async (ctx: Ctx) => z.string().uuid().parse((await ctx.params).id);

/**
 * 取引の詳しい中身。物件を開くリンクは、その物件を見られる人にだけ出す。
 * relatedDeals = 同じ物件のほかの取引(買取再販の仕入と売却を行き来する・2026-11-05)。取引を見られる人なら見られる。
 * parcelOptions = この取引の土地・建物で選べるもの(物件を見られる人だけ・足した行の無い物件と区分は空=選ぶ欄を出さない)。
 */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const { session, perms } = await requireDeal("read");
    const id = await idOf(ctx);
    const row = await prisma.deal.findUnique({ where: { id }, select: { ...DEAL_DETAIL_SELECT, createdById: true } });
    if (!row) throw new ApiError(404, "取引が見つかりません", "NOT_FOUND");
    const p = row.propertyId
      ? await prisma.property.findUnique({
        where: { id: row.propertyId },
        select: { createdBy: true, assignedTo: true, propertyType: true, lotNumber: true, buildingNumber: true, extraParcels: true, salePrice: true },
      })
      : null;
    const canOpenProperty = !!p && hasPermission(perms, "property", "read") && canAccessPropertyRecord(session, p);
    const canChangeStatus = canChangeDealStatus(session, row, p);
    const canChangeAssignee = canChangeDealAssignee(session, row, p);
    const canMoveCaseStatus = !!p && hasPermission(perms, "property", "write") && canAccessPropertyRecord(session, p);
    // 「この取引を削除」を出すか(管理者で・状態が中止のとき・2026-12-11 発注者)。書類・リンク・添付の有無は押したときに
    // サーバーが数え直して 409 で断る(ここでは数えない)。
    const canDelete = hasPermission(perms, "user_management", "write") && row.status === "cancelled";
    const related = row.propertyId ? await prisma.deal.findMany({
      where: { propertyId: row.propertyId, id: { not: id } }, orderBy: [{ createdAt: "asc" }],
      select: { id: true, dealNo: true, businessType: true, tradeSide: true, status: true, price: true, settlementAt: true, createdAt: true, parties: { select: { role: true, isSelf: true } } },
    }) : [];
    const relatedDeals = summarizePropertyDeals(related).map((d, i) => ({ ...d, price: related[i].price === null ? null : Number(related[i].price) }));
    const parcelOptions = p && canOpenProperty && !supportsUnitFields(p.propertyType) ? dealParcelOptions(p, { always: !!readTargetParcels(row.targetParcels) }) : [];
    // 物件の販売価格(事業計画書の「売却価格」が空のときの最初の値・物件を見られる人だけ・保存は万円なので円にして返す・2026-12-25)。
    const propertySalePrice = p && canOpenProperty ? propertySalePriceOf(p.salePrice) : null;
    return NextResponse.json({ deal: toDealView(row), canOpenProperty, canChangeStatus, canChangeAssignee, canMoveCaseStatus, canDelete, relatedDeals, parcelOptions, propertySalePrice }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}

/** 基本・物件の写し・相手方の仲介会社の変更(版の番号で 409・送っていない項目は触らない)。 */
export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const { session, perms } = await requireDeal("write");
    const id = await idOf(ctx);
    const { version, ...patch } = dealUpdateSchema.parse(await parseJsonBody(request));
    for (const key of ["assigneeId", "licensedAgentId", "salesStaffId", "opsStaffId"] as const) {
      await assertActiveUser(patch[key], "INVALID_STAFF");
    }
    if (patch.propertyKind !== undefined && !isKnownPropertyKind(await loadDealSettings(), patch.propertyKind)) {
      throw new ApiError(422, "物件種別を選び直してください", "UNKNOWN_PROPERTY_KIND");
    }

    let event: ScheduleEvent = {};
    let caseStatusNotChanged = false;
    await prisma.$transaction(async (tx) => {
      const cur = await tx.deal.findUnique({ where: { id }, select: { ...DEAL_DETAIL_SELECT, createdById: true } });
      if (!cur) throw new ApiError(404, "取引が見つかりません", "NOT_FOUND");
      // 権限の判定に使う行と、書き込む行を同じ版にそろえる(下の updateMany も同じ版を条件にする)。
      if (cur.version !== version) throw new ApiError(409, DEAL_VERSION_CONFLICT_MESSAGE, "VERSION_CONFLICT");
      // 案件ステータスと連動する(lib/deals/status-link.ts)。ロックは物件の行 → 取引の行(下の updateMany)の順。
      const statusChanges = patch.status !== undefined && patch.status !== cur.status;
      const linkedPropertyId = statusChanges ? cur.propertyId : null;
      // 物件の契約日・決済予定日は連動する取引の日付の写し(2026-11-26 発注者)。日付か状態を送ったら物件の側もそろえる。
      const datesPropertyId = statusChanges || patch.contractAt !== undefined || patch.settlementAt !== undefined ? cur.propertyId : null;
      // 状態を変えるとき(linkedPropertyId)は必ず datesPropertyId も同じ物件=ロックは1回で足りる。
      if (datesPropertyId) await lockPropertyRow(tx, datesPropertyId);
      const assigneeChanges = patch.assigneeId !== undefined && patch.assigneeId !== cur.assigneeId;
      let canMoveCase = false;
      if (statusChanges || assigneeChanges) {
        const property = cur.propertyId
          ? await tx.property.findUnique({ where: { id: cur.propertyId }, select: { createdBy: true, assignedTo: true } })
          : null;
        // ⚠案件ステータスを動かすのは、その物件を編集できる人だけ。ロック後に担当範囲を見る(作成時と同じ)。
        canMoveCase = !!property && hasPermission(perms, "property", "write") && canAccessPropertyRecord(session, property);
        if (statusChanges && !canChangeDealStatus(session, cur, property)) {
          throw new ApiError(403, "取引の状態を変えられるのは、管理者と担当者だけです", "DEAL_STATUS_FORBIDDEN");
        }
        if (assigneeChanges && !canChangeDealAssignee(session, cur, property)) {
          throw new ApiError(403, "取引の担当者を変えられるのは、管理者と担当者だけです", "DEAL_ASSIGNEE_FORBIDDEN");
        }
      }
      // 売主が課税業者の取引は、固都税を合計額だけでは保存しない(建物分の消費税を出せないため・2026-11-12 発注者指示)。
      // 固都税の部分を変えた保存だけを止める(敷金の扱い・管理費だけの保存や物件の取り直しは止めない)。
      if (patch.settlementTerms !== undefined) {
        const next = patch.settlementTerms;
        if (next.taxInputMode === "total" && taxPartChanged(readTerms(cur.settlementTerms, cur.overrides), next)
          && sellerTaxableOf({ settlementTerms: next, parties: cur.parties })) {
          throw new ApiError(422, "売主が課税業者の取引は、土地・建物ごとに入力してください", "TAXABLE_TOTAL_NOT_ALLOWED");
        }
      }
      const data = toDealUpdateData(patch, cur.businessType);
      // 資金計画表・事業計画書は plan_inputs のそれぞれの鍵(funding / business)だけを差し替える(ほかの鍵は残す)。
      if (patch.businessPlan !== undefined && (patch.businessType ?? cur.businessType) !== "resale") {
        throw new ApiError(422, "事業計画書は買取再販の取引だけで使えます", "NOT_RESALE");
      }
      if (patch.fundingPlan !== undefined || patch.businessPlan !== undefined) {
        data.planInputs = {
          ...jsonObject(cur.planInputs),
          ...(patch.fundingPlan !== undefined ? { funding: patch.fundingPlan } : {}),
          ...(patch.businessPlan !== undefined ? { business: patch.businessPlan } : {}),
        };
      }
      // 集合ポスト・鍵の記録・宅配ボックスは checklist_state のそれぞれの鍵(mailbox / keys / deliveryBox)だけを差し替える(ほかの鍵は残す)。
      // 同じ保存で複数が来ても片方を落とさないよう、差し替えをつなぐ。
      if (patch.mailbox !== undefined || patch.keys !== undefined || patch.deliveryBox !== undefined) {
        let next: unknown = cur.checklistState;
        if (patch.mailbox !== undefined) next = withMailbox(next, patch.mailbox);
        if (patch.keys !== undefined) next = withDealKeys(next, patch.keys);
        if (patch.deliveryBox !== undefined) next = withDeliveryBox(next, patch.deliveryBox);
        data.checklistState = next as Record<string, unknown>;
      }
      const res = await tx.deal.updateMany({ where: { id, version }, data: { ...data, version: { increment: 1 } } });
      if (res.count === 0) throw new ApiError(409, DEAL_VERSION_CONFLICT_MESSAGE, "VERSION_CONFLICT");
      // 契約時に受け取った仲介手数料は、保存した後の売買価格・特例・手で直した手数料で計算した額(税込)を超えたら保存しない
      // (金額・費用タブの保存=costs を送る保存だけで見る・@codex P2)。超えていれば取引の行の書き込みごと戻す。
      const paidSent = patch.costs?.brokeragePaid;
      if (paidSent && (paidSent.seller !== null || paidSent.buyer !== null)) {
        const saved = await tx.deal.findUnique({ where: { id }, select: DEAL_DETAIL_SELECT });
        if (saved) {
          const view = toDealView(saved);
          const [rateRows, settings] = await Promise.all([tx.dealRateTable.findMany(), loadDealSettings()]);
          const over = brokeragePaidOverOf(view, computeDealCalc(view, rateRows, settings.propertyKinds, jstDateString(new Date())));
          if (over) {
            const who = over.side === "seller" ? "売主から" : "買主から";
            throw new ApiError(422, `契約時に受け取った仲介手数料(${who})が、仲介手数料(税込 ${over.total.toLocaleString("ja-JP")}円)より多いです。保存していません。`, "BROKERAGE_PAID_OVER");
          }
        }
      }
      if (statusChanges && patch.status) await syncDealDocRetention(tx, id, cur.status, patch.status);
      // 段取りの自動の完了は「変わったとき」だけ(完了を取り消した項目を、ほかの保存で戻さない)。
      event = {
        settled: patch.status === "settled" && cur.status !== "settled",
        taxesEntered: patch.settlementTerms !== undefined && taxesEnteredOf(patch.settlementTerms) && !taxesEnteredOf(cur.settlementTerms),
      };
      await recordChangesInTx(tx, {
        targetTable: "deals", targetId: id, changedBy: session.id,
        oldValues: dealChangeValues(cur), newValues: dealChangeValues({ ...cur, ...data }),
        trackedFields: DEAL_TRACKED_FIELDS, source: "manual",
      });
      if (linkedPropertyId) {
        if (canMoveCase) await syncCaseStatusFromDeals(tx, { propertyId: linkedPropertyId, changedBy: session.id });
        else caseStatusNotChanged = await caseStatusWouldMove(tx, linkedPropertyId);
      }
      // 日付は写しなので、物件を編集できない人の保存でもそろえる(物件の画面では入れられない)。
      if (datesPropertyId) await syncCaseDatesFromDeals(tx, { propertyId: datesPropertyId, changedBy: session.id });
    });

    // 日付・条件・担当の変更を段取りに反映する(失敗しても保存は止めない)。
    await syncDealScheduleSafe(id, { userId: session.id, event });

    await writeAuditLog({
      userId: session.id, action: "deal_update", targetTable: "deals", targetId: id,
      detail: { fields: Object.keys(patch).sort() },
    });
    return NextResponse.json({ version: version + 1, ...(caseStatusNotChanged ? { caseStatusNotChanged: true } : {}) }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}

const deleteVersionSchema = z.coerce.number().int().min(1);
const isFkViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2003";
const DEAL_DELETE_BLOCKED_MESSAGE = "発行した書類・提出用リンク・この取引に振り分けた添付のどれかがあるため、削除できません";

/** 版の番号は `?version=` か本文の `{ version }` で受ける(どちらも無ければ 422)。 */
async function readDeleteVersion(request: Request): Promise<number> {
  const q = new URL(request.url).searchParams.get("version");
  if (q !== null) {
    const r = deleteVersionSchema.safeParse(q);
    if (r.success) return r.data;
    throw new ApiError(422, "版の番号が読めません。画面を読み込み直してください。", "VALIDATION_ERROR");
  }
  const text = await request.text().catch(() => "");
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  const r = deleteVersionSchema.safeParse((body as { version?: unknown } | null)?.version);
  if (!r.success) throw new ApiError(422, "版の番号が読めません。画面を読み込み直してください。", "VALIDATION_ERROR");
  return r.data;
}

/**
 * 中止の取引を消す(管理者だけ・2026-12-11 発注者「実機確認の架空の取引を画面で片付けたい」)。
 * 消せるのは、状態が中止で、発行した書類(deal_documents)・提出用リンク(deal_doc_links)・この取引に振り分けた添付
 * (attachments.deal_id・ゴミ箱の分も含む)が1件も無い取引だけ。当事者・段取りは一緒に消える(Cascade)。
 * - 物件ごと消えた添付(ゴミ箱にあって物件のつながりが無いもの)は数えない(2026-12-11 夕方 発注者・実機確認)。
 *   物件の削除で添付はゴミ箱に入り、物件が無いので画面から戻せない。取引を消すと deal_id は SET NULL で外れ、
 *   添付は今までどおり 90 日でお掃除が消す。
 * - ⚠ロック順は物件の行 → 取引の行(status-link.ts)。書類の発行・リンクの発行も取引の行を押さえてから書くので、
 *   押さえた後に数えれば増えない。添付の振り分けは取引の行を押さえない(数えた後に振り分けられても FK は SET NULL で
 *   添付は「共通」に戻るだけ)。DB の RESTRICT に当たったら素の 500 にせず 409 にする。
 * - 消したあと、物件の契約日・決済予定日を残りの取引からそろえ直す(残りが無ければ物件の値はそのまま)。
 * - ⚠取引番号は「最大+1」で振るので、一番新しい取引を消すと同じ番号がまた使われる(仕様として受け入れる)。
 */
export async function DELETE(request: Request, ctx: Ctx) {
  try {
    const session = await requireDealAdmin();
    const id = await idOf(ctx);
    const version = await readDeleteVersion(request);
    // ロックの前に物件を知る(物件の行を先に押さえるため)。押さえた後に読み直して食い違えば 409。
    const pre = await prisma.deal.findUnique({ where: { id }, select: { propertyId: true } });
    if (!pre) throw new ApiError(404, "取引が見つかりません", "NOT_FOUND");

    let deleted: { dealNo: string; status: string; propertyId: string | null; partyCount: number; scheduleItemCount: number };
    try {
      deleted = await prisma.$transaction(async (tx) => {
        if (pre.propertyId) await lockPropertyRow(tx, pre.propertyId);
        await tx.$queryRaw`SELECT "id" FROM "deals" WHERE "id" = ${id}::uuid FOR UPDATE`;
        const cur = await tx.deal.findUnique({
          where: { id },
          select: { dealNo: true, status: true, version: true, propertyId: true, _count: { select: { parties: true, scheduleItems: true } } },
        });
        if (!cur) throw new ApiError(404, "取引が見つかりません", "NOT_FOUND");
        if (cur.version !== version || cur.propertyId !== pre.propertyId) {
          throw new ApiError(409, DEAL_VERSION_CONFLICT_MESSAGE, "VERSION_CONFLICT");
        }
        if (cur.status !== "cancelled") {
          throw new ApiError(409, "削除できるのは、状態が「中止」の取引だけです", "NOT_CANCELLED");
        }
        const [documents, docLinks, attachments, mailSends] = await Promise.all([
          tx.dealDocument.count({ where: { dealId: id } }),
          tx.dealDocLink.count({ where: { dealId: id } }),
          // ⚠ゴミ箱の添付も数える(戻すと取引の振り分けも戻るため)。ただし物件ごと消えた添付(ゴミ箱で物件のつながりが無い=戻せない)は数えない。
          tx.attachment.count({ where: { dealId: id, NOT: { isDeleted: true, propertyId: null } } }),
          // メールで送った記録(送った証拠=消さない・FK は RESTRICT)。
          tx.dealMailSend.count({ where: { dealId: id } }),
        ]);
        if (documents > 0 || docLinks > 0 || attachments > 0 || mailSends > 0) {
          const parts = [
            ...(documents > 0 ? [`発行した書類 ${documents} 件`] : []),
            ...(docLinks > 0 ? [`提出用リンク ${docLinks} 件`] : []),
            ...(attachments > 0 ? [`この取引に振り分けた添付 ${attachments} 件(ゴミ箱の分も含みます)`] : []),
            ...(mailSends > 0 ? [`メールの送付履歴 ${mailSends} 件`] : []),
          ];
          throw new ApiError(409, `${parts.join("・")}があるため、削除できません`, "DEAL_HAS_RECORDS");
        }
        await tx.deal.delete({ where: { id } });
        if (cur.propertyId) await syncCaseDatesFromDeals(tx, { propertyId: cur.propertyId, changedBy: session.id });
        return {
          dealNo: cur.dealNo, status: cur.status, propertyId: cur.propertyId,
          partyCount: cur._count.parties, scheduleItemCount: cur._count.scheduleItems,
        };
      });
    } catch (e) {
      if (isFkViolation(e)) throw new ApiError(409, DEAL_DELETE_BLOCKED_MESSAGE, "DEAL_HAS_RECORDS");
      throw e;
    }

    // 取引番号・状態・件数だけ(お客様名・住所・金額は載せない)。
    await writeAuditLog({
      userId: session.id, action: "deal_delete", targetTable: "deals", targetId: id,
      detail: {
        dealNo: deleted.dealNo, status: deleted.status, propertyId: deleted.propertyId,
        partyCount: deleted.partyCount, scheduleItemCount: deleted.scheduleItemCount, deletedAt: new Date().toISOString(),
      },
    });
    return NextResponse.json({ deleted: id }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}
