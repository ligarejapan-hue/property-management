import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError } from "@/lib/api-helpers";
import { requireDeal } from "@/lib/deals/guard";
import { dealRevision } from "@/lib/deals/remote-version-watch";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 画面の動きの改善 P7(M63): 取引の版の番号だけ(ほかで更新されたら画面に知らせる)。
 * 返すのは「取引の版の番号+当事者それぞれの id と版の番号」のしるしだけ(当事者の追加・変更・削除は取引の版を上げないため・@codex #907 P2)。
 * ⚠名前・住所・金額などは返さない。見られる人は取引の詳しい中身(GET /api/deals/[id])と同じ=取引の read。
 * 読むだけなので AuditLog には残さない。
 */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    await requireDeal("read");
    const id = z.string().uuid().parse((await ctx.params).id);
    const row = await prisma.deal.findUnique({ where: { id }, select: { version: true, parties: { select: { id: true, version: true } } } });
    if (!row) throw new ApiError(404, "取引が見つかりません", "NOT_FOUND");
    return NextResponse.json({ revision: dealRevision(row.version, row.parties) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
