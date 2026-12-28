import prisma from "@/lib/prisma";
import { ApiError, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { canExportDealList, requireDeal } from "@/lib/deals/guard";
import { DEAL_DETAIL_SELECT, toDealView } from "@/lib/deals/view";
import { dealListFilterSchema, dealListParams, dealListWhere } from "@/lib/deals/list-where";
import { computeDealCalc } from "@/lib/deals/calc/deal-calc";
import { loadDealSettings } from "@/lib/deals/settings-store";
import { loadCompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { jstDateString } from "@/lib/deals/datetime";
import { buildDealListXlsx, dealListFilterText, dealListXlsxRow, DEAL_LIST_XLSX_MAX } from "@/lib/deals/list-xlsx";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/**
 * 取引の一覧を Excel で保存する(一覧と同じ絞り込み・ページをまたいで全部・新しい順)。
 * 売主・買主の名前がまとめて入るので、取引を見る権限に加えて、物件の一覧の CSV と同じ出力の権限(csv_export・csv_export_personal)を求める。
 * 権限が無ければ、取引を読む前に 403。保存したことは記録に残す。
 * 記録には件数と絞り込みの種類だけを入れる(探した言葉・名前・住所は入れない)。
 */
export async function GET(request: Request) {
  try {
    const { session, perms } = await requireDeal("read");
    if (!canExportDealList(perms)) throw new ApiError(403, "取引の一覧を Excel で保存する権限がありません", "FORBIDDEN");
    const query = dealListFilterSchema.parse(dealListParams(new URL(request.url).searchParams));
    const rows = await prisma.deal.findMany({
      where: dealListWhere(query, session.id),
      select: {
        ...DEAL_DETAIL_SELECT,
        assignee: { select: { name: true } },
        scheduleItems: { select: { label: true, dueDate: true, completedAt: true, excludedAt: true, preIntroduction: true } },
      },
      orderBy: [{ createdAt: "desc" }],
      take: DEAL_LIST_XLSX_MAX + 1,
    });
    // 上限を超えたら、途中までの表は渡さない(欠けた一覧を全部だと思わせない)。
    if (rows.length > DEAL_LIST_XLSX_MAX) {
      throw new ApiError(400, `取引が多すぎます（上限${DEAL_LIST_XLSX_MAX}件）。状態などで絞り込んでから保存してください。`, "EXPORT_LIMIT_EXCEEDED");
    }
    const [rateRows, settings, company] = await Promise.all([prisma.dealRateTable.findMany(), loadDealSettings(), loadCompanyProfile()]);
    const today = jstDateString(new Date());
    const body = await buildDealListXlsx({
      today, filterText: dealListFilterText(query), creator: company.nameJa,
      rows: rows.map((r) => {
        const deal = toDealView(r);
        return dealListXlsxRow({
          deal, calc: computeDealCalc(deal, rateRows, settings.propertyKinds, today), kinds: settings.propertyKinds,
          assigneeName: r.assignee?.name ?? null, today,
          schedule: r.scheduleItems.map((i) => ({
            label: i.label, dueDate: i.dueDate.toISOString().slice(0, 10), completed: i.completedAt !== null, excluded: i.excludedAt !== null, preIntroduction: i.preIntroduction,
          })),
        });
      }),
    });
    await writeAuditLog({
      userId: session.id, action: "deal_list_export", targetTable: "deals",
      detail: {
        count: rows.length, format: "xlsx",
        status: query.status ?? null, businessType: query.businessType ?? null,
        assignee: query.assignee === "me" ? "me" : query.assignee ? "other" : null, hasQuery: query.q !== undefined,
      },
    });
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: {
        "Content-Type": XLSX_MIME,
        "Content-Length": String(body.length),
        "Content-Disposition": `attachment; filename="deals-${today}.xlsx"; filename*=UTF-8''${encodeURIComponent(`取引の一覧_${today}.xlsx`)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
