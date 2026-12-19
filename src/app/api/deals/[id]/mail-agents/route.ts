import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { handleApiError } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { requireDeal } from "@/lib/deals/guard";
import { escapePrismaLikePattern } from "@/lib/uploads-authorization";

const NO_STORE = { "Cache-Control": "no-store" };
type Ctx = { params: Promise<{ id: string }> };

/**
 * 宛先の候補(業者一覧から・会社名で探す)。取引を見られて、反響(業者一覧)も見られる人だけ。
 * 見られない人には空の一覧を返す(断らない=小窓はそのまま使える)。保管した業者・メールの無い業者は出さない。
 */
export async function GET(req: Request, ctx: Ctx) {
  try {
    const { perms } = await requireDeal("read");
    z.string().uuid().parse((await ctx.params).id);
    if (!hasPermission(perms, "agent_inquiry", "read")) {
      return NextResponse.json({ agents: [] }, { headers: NO_STORE });
    }
    const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 50);
    const agents = await prisma.agent.findMany({
      where: {
        isArchived: false,
        email: { not: null },
        ...(q ? { companyName: { contains: escapePrismaLikePattern(q), mode: "insensitive" as const } } : {}),
      },
      orderBy: { companyName: "asc" },
      take: 20,
      select: { id: true, companyName: true, branchName: true, email: true },
    });
    return NextResponse.json(
      { agents: agents.filter((a) => (a.email ?? "").trim() !== "") },
      { headers: NO_STORE },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
