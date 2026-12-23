import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { handleApiError } from "@/lib/api-helpers";
import { requireSaleDmAccess } from "@/lib/sale-dm-letter/route-guard";
import { coarsePropertyLocation, propertyTypeLabel } from "@/lib/sale-dm-letter/tags";
import { BULK_ASSESSMENT_SITE_LABELS } from "@/lib/property-types";
import { BULK_ASSESSMENT_ROUTE } from "@/lib/bulk-assessment-site";

/** 導入ルートが一括査定で、サイトが空の物件の札(物件一覧の絞り込みの「不明」と同じ物件・@codex #895 P2)。 */
export const BULK_ASSESSMENT_UNKNOWN_SITE_LABEL = "一括査定（サイト不明）";

/** 一度に返す件数(新しい順)。それより前は物件一覧の「一括査定サイト」の絞り込みで見る。 */
export const BULK_ASSESSMENT_LEADS_LIMIT = 50;

/**
 * 一括査定サイト(HOME4U・タカウル・イエイ)から物件として入った反響を、「査定の申込」の画面に読むだけの行で並べる
 * (2026-12-24 発注者承認・案A=データを二重に持たない)。
 * - 守りは「査定の申込」の一覧と同じ(requireSaleDmAccess)。現地担当は自分が作った・担当の物件だけ。アーカイブした物件は出さない。
 * - 返すのは 物件の番号・サイトの名前・登録日時・市区町村+町名(丁目まで)に丸めた所在・種別 だけ。
 *   所有者の情報・住所そのもの・物件の備考は返さない(一覧の手紙の申込と同じ丸め方)。
 */
export async function GET() {
  try {
    const { session } = await requireSaleDmAccess();
    // 一括査定の物件=サイトが入っている物件と、導入ルートが一括査定でサイトが空の物件(物件一覧の「不明」)。
    const bulk = {
      OR: [{ bulkAssessmentSite: { not: null } }, { introductionRoute: BULK_ASSESSMENT_ROUTE, bulkAssessmentSite: null }],
    };
    const and: object[] = [bulk];
    if (session.role === "field_staff") and.push({ OR: [{ createdBy: session.id }, { assignedTo: session.id }] });
    const rows = await prisma.property.findMany({
      where: { isArchived: false, AND: and },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: BULK_ASSESSMENT_LEADS_LIMIT,
      select: { id: true, bulkAssessmentSite: true, createdAt: true, address: true, propertyType: true },
    });
    const leads = rows.map((r) => ({
      propertyId: r.id,
      siteLabel:
        r.bulkAssessmentSite === null ? BULK_ASSESSMENT_UNKNOWN_SITE_LABEL : (BULK_ASSESSMENT_SITE_LABELS[r.bulkAssessmentSite] ?? "その他"),
      createdAt: r.createdAt.toISOString(),
      location: coarsePropertyLocation(r.address),
      propertyTypeLabel: propertyTypeLabel(r.propertyType),
    }));
    return NextResponse.json({ leads, limit: BULK_ASSESSMENT_LEADS_LIMIT }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
