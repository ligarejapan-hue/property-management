import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { isAdIntakeSource } from "@/lib/sale-dm-letter/inquiry-source";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requireSaleDmWriteAccess, filterDraftsByFieldStaffScope } from "@/lib/sale-dm-letter/route-guard";
import {
  INQUIRY_STAGES,
  INQUIRY_STAGE_FIELD,
  STAGE_AT_ERROR_MESSAGES,
  alignStageAtToSubmitted,
  checkStageAt,
} from "@/lib/sale-dm-letter/inquiry-stage";

const bodySchema = z.object({
  stage: z.enum(INQUIRY_STAGES),
  /** ISO 8601(タイムゾーン付き)。null=その段階を消す(登録ミスの取り消し)。 */
  at: z.string().datetime({ offset: true }).nullable(),
});

/**
 * 申込の段階(査定実施・媒介契約・成約)の記録・直し・取り消し(広告の成約データを送り返す準備・2026-12-20 発注者)。
 * - 守りは対応状況の変更(PATCH ../route.ts)・営業よけの切り替え(../review)と同じ: 売却DMの書き込み権限+現地担当は担当範囲だけ
 *   (公開ページの申込は物件が無い=現地担当には見えない=404)。
 * - 対象は広告用の公開ページの申込(source=public)だけ(広告に送り返すのはこれだけ)。手紙の QR の申込は 409。
 * - 申込の行を FOR UPDATE でロックしてから読み直して書く(同時に2人が直しても、最後の1回が決まる)。
 * - 監査は段階・操作(set | clear)・日時・変わったか だけ(入力値・連絡先は書かない)。
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ inquiryId: string }> }) {
  try {
    const { session } = await requireSaleDmWriteAccess();
    const { inquiryId } = await params;
    // 形の違う ID は SQL に渡す前に 404(uuid への変換で 500 にしない)。
    if (!z.string().uuid().safeParse(inquiryId).success) throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
    const body = bodySchema.parse(await parseJsonBody(request));
    const requestedAt = body.at === null ? null : new Date(body.at);
    const field = INQUIRY_STAGE_FIELD[body.stage];
    const now = new Date();

    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM dm_inquiries WHERE id = ${inquiryId}::uuid FOR UPDATE`;
      if (rows.length === 0) throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
      const found = await tx.dmInquiry.findUnique({
        where: { id: inquiryId },
        select: {
          source: true,
          submittedAt: true,
          appraisedAt: true,
          mediationAt: true,
          closedAt: true,
          draft: { select: { property: { select: { createdBy: true, assignedTo: true } } } },
        },
      });
      if (!found || filterDraftsByFieldStaffScope([{ property: found.draft?.property ?? null }], session).length === 0) {
        throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
      }
      if (!isAdIntakeSource(found.source)) {
        throw new ApiError(409, "広告用のページ・HP の査定フォームからの申込だけ段階を記録できます", "NOT_PUBLIC_INQUIRY");
      }
      // 画面の日時は分まで=申込と同じ分なら申込の日時に合わせる(秒の差だけで断らない・2027-01-02)。
      const at = requestedAt === null ? null : alignStageAtToSubmitted(requestedAt, found.submittedAt);
      if (at !== null) {
        const check = checkStageAt(at, found.submittedAt, now);
        if (!check.ok) throw new ApiError(400, STAGE_AT_ERROR_MESSAGES[check.reason], "INVALID_STAGE_AT");
      }
      const before = found[field];
      const changed = (before?.getTime() ?? null) !== (at?.getTime() ?? null);
      if (changed) {
        await tx.dmInquiry.update({ where: { id: inquiryId }, data: { [field]: at } });
      }
      return {
        changed,
        at,
        stages: {
          appraisedAt: field === "appraisedAt" ? at : found.appraisedAt,
          mediationAt: field === "mediationAt" ? at : found.mediationAt,
          closedAt: field === "closedAt" ? at : found.closedAt,
        },
      };
    });

    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_inquiry_stage_update",
      targetTable: "dm_inquiries",
      targetId: inquiryId,
      detail: { stage: body.stage, op: result.at === null ? "clear" : "set", at: result.at?.toISOString() ?? null, changed: result.changed },
    });
    return NextResponse.json(
      { inquiry: { id: inquiryId, stages: result.stages } },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
