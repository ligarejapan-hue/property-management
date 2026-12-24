import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { handleApiError } from "@/lib/api-helpers";
import { requireAgentInquiry } from "@/lib/agent-inquiry/guard";
import { jstMonthBuckets } from "@/lib/home/monthly-counts";

/**
 * 画面の動きの改善 P7(M34・M59): ホームの「業者からの反響」の月ごとの件数(届いた日・日本時間の月)。
 * 見られる人は「未対応の反響」の札(counts)と同じ。件数だけを返す(中身・相手は返さない)。読むだけ=AuditLog なし。
 */
export async function GET() {
  try {
    await requireAgentInquiry("read");
    const buckets = jstMonthBuckets(new Date());
    const counts = await Promise.all(
      buckets.map((b) => prisma.agentInquiry.count({ where: { receivedAt: { gte: b.from, lt: b.to } } })),
    );
    return NextResponse.json(
      { months: buckets.map((b, i) => ({ month: b.month, count: counts[i] })) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
