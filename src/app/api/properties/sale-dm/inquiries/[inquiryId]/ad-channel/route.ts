import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { isAdIntakeSource } from "@/lib/sale-dm-letter/inquiry-source";
import { AD_CHANNELS, adChannelOf, isAdChannel } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requireSaleDmWriteAccess, filterDraftsByFieldStaffScope } from "@/lib/sale-dm-letter/route-guard";

const bodySchema = z.object({
  /** 直した値。null=手で直した印を外し、保存済みのクリックID・utm_source から決め直す。 */
  channel: z.enum(AD_CHANNELS).nullable(),
});

/**
 * 申込の「どの広告から来たか」を手で直す(2026-12-24 発注者承認)。
 * - 守りは段階の記録(../stage)と同じ: 売却DMの書き込み権限+現地担当は担当範囲だけ(広告から来た申込は物件が無い=404)。
 * - 対象は広告から来た反響(公開ページ・HP)だけ。手紙の QR の申込は 409。
 * - 行を FOR UPDATE でロックしてから読み直して書く(同時に2人が直しても、最後の1回が決まる)。
 * - 監査は前と後の種類・手で直した印・変わったか だけ(名前・電話・utm の生の値は書かない)。
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ inquiryId: string }> }) {
  try {
    const { session } = await requireSaleDmWriteAccess();
    const { inquiryId } = await params;
    if (!z.string().uuid().safeParse(inquiryId).success) throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
    const body = bodySchema.parse(await parseJsonBody(request));

    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM dm_inquiries WHERE id = ${inquiryId}::uuid FOR UPDATE`;
      if (rows.length === 0) throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
      const found = await tx.dmInquiry.findUnique({
        where: { id: inquiryId },
        select: {
          source: true,
          adChannel: true,
          adChannelManual: true,
          utmSource: true,
          gclid: true,
          gbraid: true,
          wbraid: true,
          yclid: true,
          oppref: true,
          draft: { select: { property: { select: { createdBy: true, assignedTo: true } } } },
        },
      });
      if (!found || filterDraftsByFieldStaffScope([{ property: found.draft?.property ?? null }], session).length === 0) {
        throw new ApiError(404, "申込が見つかりません", "NOT_FOUND");
      }
      if (!isAdIntakeSource(found.source)) {
        throw new ApiError(409, "広告用のページ・HP の査定フォームからの申込だけ、どこから来たかを直せます", "NOT_PUBLIC_INQUIRY");
      }
      const before = isAdChannel(found.adChannel) ? found.adChannel : "unknown";
      const next = body.channel ?? adChannelOf(found);
      const manual = body.channel !== null;
      const changed = before !== next || found.adChannelManual !== manual;
      if (changed) {
        await tx.dmInquiry.update({ where: { id: inquiryId }, data: { adChannel: next, adChannelManual: manual } });
      }
      return { before, next, manual, changed };
    });

    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_inquiry_ad_channel_update",
      targetTable: "dm_inquiries",
      targetId: inquiryId,
      detail: { before: result.before, after: result.next, manual: result.manual, changed: result.changed },
    });
    return NextResponse.json(
      { inquiry: { id: inquiryId, adChannel: { channel: result.next, manual: result.manual } } },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
