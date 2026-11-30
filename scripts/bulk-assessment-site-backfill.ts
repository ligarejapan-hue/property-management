/**
 * 既にある「導入ルート=一括査定」の物件に、一括査定の会社を入れる — one-shot CLI(冪等・再実行可)。
 * 実体は src/lib/bulk-assessment-site-backfill.ts(テスト済)。判定は src/lib/bulk-assessment-site.ts。
 *
 * 既定は **dry-run**(件数だけ・書き込みなし)。`--apply` で書く。
 * 会社が既に入っている物件は上書きしない。判定できない物件は空のまま(物件の詳細で選ぶ)。
 *
 * 実行(VPS・root で app.env を通してから。サービスは止めなくてよい):
 *   cd /opt/property-management && set -a && source /etc/property-management/app.env && set +a
 *   sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npx tsx scripts/bulk-assessment-site-backfill.ts
 *   sudo -E -u www-data env HOME=/var/www npm_config_cache=/var/www/.npm npx tsx scripts/bulk-assessment-site-backfill.ts --apply
 *
 * ⚠出すのは件数だけ(住所・名前・備考の中身は出さない)。監査ログも件数だけ。
 */
import { backfillBulkAssessmentSite, prismaSiteBackfillDeps } from "../src/lib/bulk-assessment-site-backfill";
import { BULK_ASSESSMENT_SITE_LABELS } from "../src/lib/property-types";

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  if (!process.env.DATABASE_URL) {
    process.stderr.write("停止: DATABASE_URL が設定されていません(app.env を source してください)。\n");
    process.exit(1);
  }
  const r = await backfillBulkAssessmentSite(await prismaSiteBackfillDeps(), { apply });
  const bySite = Object.entries(r.bySite)
    .map(([k, v]) => `${BULK_ASSESSMENT_SITE_LABELS[k] ?? k} ${v} 件`)
    .join(" / ");
  process.stdout.write(`${apply ? "apply" : "dry-run"}: 導入ルートが一括査定で会社が空の物件 ${r.targets} 件\n`);
  process.stdout.write(`  判定できた: ${bySite}\n`);
  process.stdout.write(`  判定できない(空のまま): ${r.unknown} 件\n`);
  process.stdout.write(`  既に会社が入っている(触らない): ${r.alreadySet} 件\n`);
  if (apply) {
    process.stdout.write(`  書いた ${r.changed} 件 / 先に変わっていた ${r.skipped} 件 / 失敗 ${r.failed} 件\n`);
  } else {
    process.stdout.write("  (--apply で判定できた物件に会社を入れます)\n");
  }
  const { default: prisma } = await import("../src/lib/prisma");
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error("停止:", e instanceof Error ? e.message : "不明なエラー");
  process.exit(1);
});
