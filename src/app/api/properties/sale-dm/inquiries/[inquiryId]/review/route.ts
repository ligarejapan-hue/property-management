import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { isSpamReviewSource } from "@/lib/sale-dm-letter/inquiry-source";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requireSaleDmWriteAccess, filterDraftsByFieldStaffScope } from "@/lib/sale-dm-letter/route-guard";
import { nextLpReviewData } from "@/lib/sale-dm-letter/lp-review-mark";

const bodySchema = z.object({ to: z.enum(["normal", "suspect"]) });

/**
 * 広告用の公開ページの申込の「通常に戻す」「要確認にする」(営業よけ・2026-12-14 発注者)。
 * - 守りは対応状況の変更(PATCH ../route.ts)と同じ: 売却DMの書き込み権限(API 側で確かめる)+現地担当は担当範囲だけ
 *   (公開ページの申込は物件が無い=現地担当には見えない=404)。
 * - 対象は公開ページの申込(source=public)だけ。手紙の QR の申込は 409。
 * - 戻しても自動返信・追客メールはあとから始めない(2026-12-14 発注者)。ここは印を変えるだけ。
 * - 監査は申込の ID・操作・変わったか だけ(個人情報・点数・理由の文は書かない)。
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ inquiryId: string }> }) {
  try {
    const { session } = await requireSaleDmWriteAccess();
    const { inquiryId } = await params;
    // 形の違う ID は SQL に渡す前に 404(uuid への変換で 500 にしない)。
    if (!z.string().uuid().safeParse(inquiryId).success) throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
    const body = bodySchema.parse(await parseJsonBody(request));

    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM dm_inquiries WHERE id = ${inquiryId}::uuid FOR UPDATE`;
      if (rows.length === 0) throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
      const found = await tx.dmInquiry.findUnique({
        where: { id: inquiryId },
        select: {
          source: true,
          spamSuspect: true,
          spamReason: true,
          draft: { select: { property: { select: { createdBy: true, assignedTo: true } } } },
        },
      });
      if (!found || filterDraftsByFieldStaffScope([{ property: found.draft?.property ?? null }], session).length === 0) {
        throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
      }
      // 電話で受けて手で登録した申込は対象外(外から届く申込だけ・2026-12-24)。
      if (!isSpamReviewSource(found.source)) {
        throw new ApiError(409, "広告用のページ・HP の査定フォームからの申込だけ切り替えられます", "NOT_PUBLIC_INQUIRY");
      }
      const next = nextLpReviewData({ spamSuspect: found.spamSuspect, spamReason: found.spamReason }, body.to);
      if (next.changed) {
        await tx.dmInquiry.update({ where: { id: inquiryId }, data: next.data });
      }
      return { changed: next.changed, spamSuspect: next.data.spamSuspect, spamReason: next.data.spamReason };
    });

    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_inquiry_review_mark",
      targetTable: "dm_inquiries",
      targetId: inquiryId,
      detail: { to: body.to, changed: result.changed, count: result.changed ? 1 : 0 },
    });
    return NextResponse.json(
      { inquiry: { id: inquiryId, spamSuspect: result.spamSuspect, spamReason: result.spamReason } },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
