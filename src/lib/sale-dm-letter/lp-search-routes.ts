/**
 * /sitemap.xml と /robots.txt の中身(route から呼ぶ・テストできるよう route の外に置く)。
 * 設定は loadSaleDmPublicPageConfig(公開ゲート・追跡用URL など表示判定に要る列だけ)。
 */
import { loadSaleDmPublicPageConfig } from "./config-store";
import { listPublishedSearchLps, renderLpSitemapXml, renderRobotsTxt, type SearchIndexClientLike } from "./lp-search-index";

/** 公開ゲートが閉じていれば空の一覧(DB の行は読まない)。 */
export async function loadLpSitemap(client: SearchIndexClientLike): Promise<string> {
  const cfg = await loadSaleDmPublicPageConfig();
  if (!cfg.lpPublicEnabled) return renderLpSitemapXml(cfg.trackingBaseUrl, []);
  return renderLpSitemapXml(cfg.trackingBaseUrl, (await listPublishedSearchLps(client)).map((p) => p.slug));
}

/** 設定が読めないときは Sitemap の行なし(全部許可のまま)。 */
export async function loadRobotsTxt(): Promise<string> {
  try {
    const cfg = await loadSaleDmPublicPageConfig();
    return renderRobotsTxt(cfg.trackingBaseUrl);
  } catch (err) {
    console.error("[robots_txt] config load failed", { name: err instanceof Error ? err.name : "Unknown" });
    return renderRobotsTxt(null);
  }
}
