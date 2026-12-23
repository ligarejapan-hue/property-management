import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { AD_INTAKE_SOURCES } from "@/lib/sale-dm-letter/inquiry-source";
import { ApiError, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requireSaleDmAccess, filterDraftsByFieldStaffScope } from "@/lib/sale-dm-letter/route-guard";
import { buildGoogleAdsConversionCsv, parseConversionRange } from "@/lib/sale-dm-letter/conversion-csv";
import { formatJstSeconds } from "@/lib/sale-dm-letter/inquiry-stage";

/**
 * Google 広告のオフラインコンバージョン用 CSV(広告の成約データを送り返す準備 Phase 1・2026-12-20 発注者)。
 * 手で Google 広告にアップロードする(API への自動送信はしない)。
 * - 権限は今ある売却DMの CSV 出力と同じ(requireSaleDmAccess)。現地担当は担当範囲だけ
 *   =物件の無い公開ページの申込は見えない=空の CSV。
 * - 対象: 広告用の公開ページの申込で、gclid があり、段階の日時が入っているもの。要確認(営業よけ)の申込は出さない。
 *   ?from=YYYY-MM-DD&to=YYYY-MM-DD(日本時間・段階の日時で絞る・どちらも任意)。
 * - 中身はクリックID・段階・日時だけ(conversion-csv.ts)。読み出しの select にも個人情報の列を入れない。
 * - 監査は件数・条件・実行者(userId)だけ。
 */
export async function GET(req: NextRequest) {
  try {
    const { session } = await requireSaleDmAccess();
    const sp = new URL(req.url).searchParams;
    const parsed = parseConversionRange(sp.get("from"), sp.get("to"));
    if (!parsed.ok) throw new ApiError(400, "期間の指定が正しくありません", "INVALID_RANGE");
    const { range } = parsed;

    const stageInRange = range.from || range.toExclusive
      ? { gte: range.from ?? undefined, lt: range.toExclusive ?? undefined }
      : { not: null };
    const rows = await prisma.dmInquiry.findMany({
      where: {
        // 広告から来た反響(広告用の公開ページ・HP の査定フォーム)だけ。
        source: { in: [...AD_INTAKE_SOURCES] },
        spamSuspect: false,
        gclid: { not: null },
        OR: [{ appraisedAt: stageInRange }, { mediationAt: stageInRange }, { closedAt: stageInRange }],
      },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
      // ⚠個人情報の列(氏名・電話・メール・所在地・要望・メモ)は読まない。
      select: {
        gclid: true,
        appraisedAt: true,
        mediationAt: true,
        closedAt: true,
        draft: { select: { property: { select: { createdBy: true, assignedTo: true } } } },
      },
    });
    const visible = filterDraftsByFieldStaffScope(rows.map((r) => ({ ...r, property: r.draft?.property ?? null })), session);
    const out = buildGoogleAdsConversionCsv(
      visible.map((r) => ({ gclid: r.gclid, appraisedAt: r.appraisedAt, mediationAt: r.mediationAt, closedAt: r.closedAt })),
      range,
    );

    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_conversion_csv_export",
      targetTable: "dm_inquiries",
      detail: { count: out.rowCount, inquiryCount: out.inquiryCount, from: parsed.from, to: parsed.to, format: "google_ads_click" },
    });
    const stamp = formatJstSeconds(new Date()).slice(0, 10).replace(/-/g, "");
    return new NextResponse(out.csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="google-ads-conversions-${stamp}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
