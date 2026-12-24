import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { handleApiError } from "@/lib/api-helpers";
import { requireSaleDmAccess } from "@/lib/sale-dm-letter/route-guard";
import { jstMonthBuckets } from "@/lib/home/monthly-counts";

/**
 * 画面の動きの改善 P7(M34・M59): ホームの「売主からの査定の申込」の月ごとの件数(申込の日・日本時間の月)。
 * 見られる人は査定の申込の一覧(../route.ts)と同じ守り。現地担当は一覧と同じく、自分が作った物件か担当の物件の分だけ
 * (宛先の物件が無い広告・HP からの申込は数えない=一覧にも出ない)。迷惑の疑いが付いたものは数えない。
 * 件数だけを返す(名前・連絡先・住所は返さない)。読むだけ=AuditLog なし。
 */
export async function GET() {
  try {
    const { session } = await requireSaleDmAccess();
    const scopeWhere =
      session.role === "field_staff"
        ? { draft: { property: { OR: [{ createdBy: session.id }, { assignedTo: session.id }] } } }
        : {};
    const buckets = jstMonthBuckets(new Date());
    const counts = await Promise.all(
      buckets.map((b) =>
        prisma.dmInquiry.count({
          where: { ...scopeWhere, spamSuspect: false, submittedAt: { gte: b.from, lt: b.to } },
        }),
      ),
    );
    return NextResponse.json(
      { months: buckets.map((b, i) => ({ month: b.month, count: counts[i] })) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
