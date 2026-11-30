/**
 * 既にある「導入ルート=一括査定」の物件に、一括査定の会社を入れる(2026-11-30 発注者)。
 * 実行は scripts/bulk-assessment-site-backfill.ts(既定は下見だけ・--apply で書く)。
 *
 * - 対象: 導入ルートが一括査定で、会社がまだ空の物件(保管した物件も含む)。
 * - 判定: 取り込みで物件に残した備考の見出しの行と査定ナンバー(detectBulkAssessmentSiteFromStored)。
 *   確実に分かるものだけ。分からない物件は空のまま。
 * - 書き方: 物件の行をロックしてから読み直し、**まだ一括査定で・会社が空のときだけ**書く
 *   (画面で同時に選ばれた会社を上書きしない)。版番号も進める(編集画面の保存と食い違わない)。
 * - 記録: 監査ログは件数だけ(物件ごとの記録・住所・備考は残さない)。
 * ⚠出力も件数だけ(住所・名前・備考の中身は出さない)。
 */
import type { BulkAssessmentSiteValue } from "@/lib/property-types";
import { BULK_ASSESSMENT_SITE_VALUES } from "@/lib/property-types";
import { BULK_ASSESSMENT_ROUTE, detectBulkAssessmentSiteFromStored } from "@/lib/bulk-assessment-site";

export interface SiteBackfillCandidate {
  id: string;
  note: string | null;
  externalLinkKey: string | null;
}

export interface SiteBackfillDeps {
  /** 導入ルートが一括査定で、会社が空の物件。 */
  listTargets: () => Promise<SiteBackfillCandidate[]>;
  /** 導入ルートが一括査定で、会社がもう入っている物件の数(下見に出すだけ)。 */
  countAlreadySet: () => Promise<number>;
  /** 1件に書く。書いたら true(読み直したら会社が入っていた・一括査定でなくなっていた等は false)。 */
  setSite: (a: { id: string; site: BulkAssessmentSiteValue }) => Promise<boolean>;
  /** 件数だけを監査ログに残す。 */
  audit: (counts: Record<string, number>) => Promise<void>;
}

export interface SiteBackfillReport {
  /** 会社が空の対象の数。 */
  targets: number;
  /** 判定できた数(会社ごと)。 */
  bySite: Record<BulkAssessmentSiteValue, number>;
  /** 判定できなかった数(空のまま)。 */
  unknown: number;
  /** 既に会社が入っていた数(触らない)。 */
  alreadySet: number;
  /** --apply で書いた数・書かなかった数(読み直したら変わっていた)・失敗した数。 */
  changed: number;
  skipped: number;
  failed: number;
}

function emptyBySite(): Record<BulkAssessmentSiteValue, number> {
  return Object.fromEntries(BULK_ASSESSMENT_SITE_VALUES.map((v) => [v, 0])) as Record<BulkAssessmentSiteValue, number>;
}

export async function backfillBulkAssessmentSite(
  deps: SiteBackfillDeps,
  opts: { apply: boolean },
): Promise<SiteBackfillReport> {
  const targets = await deps.listTargets();
  const out: SiteBackfillReport = {
    targets: targets.length,
    bySite: emptyBySite(),
    unknown: 0,
    alreadySet: await deps.countAlreadySet(),
    changed: 0,
    skipped: 0,
    failed: 0,
  };
  const planned: { id: string; site: BulkAssessmentSiteValue }[] = [];
  for (const t of targets) {
    const site = detectBulkAssessmentSiteFromStored(t);
    if (site === null) {
      out.unknown++;
      continue;
    }
    out.bySite[site]++;
    planned.push({ id: t.id, site });
  }
  if (!opts.apply) return out;

  for (const p of planned) {
    try {
      if (await deps.setSite(p)) out.changed++;
      else out.skipped++;
    } catch {
      out.failed++;
    }
  }
  await deps.audit({
    targets: out.targets,
    changed: out.changed,
    skipped: out.skipped,
    failed: out.failed,
    unknown: out.unknown,
    ...Object.fromEntries(Object.entries(out.bySite).map(([k, v]) => [`site_${k}`, v])),
  });
  return out;
}

/** 本番の DB に向けた deps(scripts/bulk-assessment-site-backfill.ts から使う)。 */
export async function prismaSiteBackfillDeps(): Promise<SiteBackfillDeps> {
  const { default: prisma } = await import("@/lib/prisma");
  const { lockPropertyRow } = await import("@/lib/property-record-guard");
  const { writeAuditLog } = await import("@/lib/audit");
  const emptyWhere = { introductionRoute: BULK_ASSESSMENT_ROUTE, bulkAssessmentSite: null };
  return {
    listTargets: () =>
      prisma.property.findMany({
        where: emptyWhere,
        select: { id: true, note: true, externalLinkKey: true },
        orderBy: { createdAt: "asc" },
      }),
    countAlreadySet: () =>
      prisma.property.count({ where: { introductionRoute: BULK_ASSESSMENT_ROUTE, bulkAssessmentSite: { not: null } } }),
    setSite: ({ id, site }) =>
      prisma.$transaction(async (tx) => {
        await lockPropertyRow(tx, id);
        // ⚠ロックしたあと、条件(一括査定・会社が空)のまま書く=上書きしない。
        const r = await tx.property.updateMany({
          where: { id, ...emptyWhere },
          data: { bulkAssessmentSite: site, version: { increment: 1 } },
        });
        return r.count === 1;
      }),
    audit: (counts) =>
      writeAuditLog({
        userId: null,
        action: "bulk_assessment_site_backfill",
        targetTable: "properties",
        detail: counts,
      }),
  };
}
