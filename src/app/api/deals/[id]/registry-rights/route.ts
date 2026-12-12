import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { writeAuditLog } from "@/lib/audit";
import { requireDeal } from "@/lib/deals/guard";
import { loadDealRegistryRightsForDeal } from "@/lib/deals/registry-rights-load";
import { registryResultView, type RegistryRightsView } from "@/lib/deals/registry-rights";
import { loadDealSettings } from "@/lib/deals/settings-store";
import { kindBaseOf } from "@/lib/deals/constants";
import { readTargetParcels } from "@/lib/deals/target-parcels";
import { registryPropertyFor } from "@/lib/deals/registry-doc-info";

type Ctx = { params: Promise<{ id: string }> };

/**
 * 取引の物件の謄本の登記の現況(設計 §4.6.1)。確認用で、取引のデータには書き込まない。
 * 土地のある物件は土地・建物(筆・棟)ごとの最新の全部事項(数値照合と同じ読み方)、ほかは全部事項の最新の1件。
 * 物件を見られない人には何も読まない。権利者名は「所有者の閲覧」もある人だけ。謄本を読んだときは監査に件数だけを残す。
 */
export async function GET(_request: Request, ctx: Ctx) {
  try {
    const { session, perms } = await requireDeal("read");
    const id = z.string().uuid().parse((await ctx.params).id);
    const deal = await prisma.deal.findUnique({ where: { id }, select: { id: true, propertyId: true, propertyKind: true, targetParcels: true } });
    if (!deal) throw new ApiError(404, "取引が見つかりません", "NOT_FOUND");
    const registryProperty = await registryPropertyFor(session, perms, deal.propertyId);
    const kindBase = registryProperty ? kindBaseOf(await loadDealSettings(), deal.propertyKind) : null;
    const state = await loadDealRegistryRightsForDeal(registryProperty, kindBase, readTargetParcels(deal.targetParcels));
    const rights = registryResultView(state, { showNames: hasPermission(perms, "owner", "read") });
    if (state.status !== "none") {
      const views: RegistryRightsView[] = rights.status === "parts" ? rights.parts.map((p) => p.view) : [rights];
      const ok = views.filter((v): v is Extract<RegistryRightsView, { status: "ok" }> => v.status === "ok");
      await writeAuditLog({
        userId: session.id, action: "deal_registry_rights_view", targetTable: "deals", targetId: id,
        detail: {
          status: rights.status,
          activeRights: ok.reduce((n, v) => n + v.activeRights.length, 0),
          cautions: ok.reduce((n, v) => n + v.cautions.length, 0),
          ...(rights.status === "parts" ? { certificates: rights.parts.length, unreadable: views.length - ok.length, gap: !!rights.gap } : {}),
        },
      });
    }
    return NextResponse.json({ rights }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
