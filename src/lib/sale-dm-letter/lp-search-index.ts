/**
 * 検索に載せる公開LP(2026-12-07 発注者: 一棟・区分のLPは広告を出さず、検索から来てもらう)。
 *  - 自社HPに同じ内容のページが無いこの6つだけ。ほかの公開LP・DM 用のご案内(/t/)・配信停止(/u/)は今までどおり noindex。
 *  - ⚠対応表は仮の形(LP_DESIGN_BY_SLUG と同じ置き方)。続けて使うなら「DMの種類」に「検索に載せる」の欄を足す(migration は相談)。
 *  - 載せるのは公開の条件(公開ゲート・「使う」・削除済みでない・文章あり)を満たすものだけ。満たさないものは
 *    サイトマップにも LP 同士のリンクにも出さない(中身の有無を漏らさない)。
 *  - URL は「LPの設定」の追跡用URL(公開側のドメイン)+/lp/<公開名>。広告の印(utm など)は付けない。
 */
import { hasRenderableLpVariant } from "./lp-render-input";
import { publicLpUrl } from "./lp-public";

/** 公開名 → LP 同士のリンクの文(並び=リンクの並び)。 */
export const LP_SEARCH_INDEX_SLUGS: Readonly<Record<string, string>> = Object.freeze({
  "ittou-apartment": "一棟アパートの売却",
  "ittou-mansion": "一棟マンションの売却",
  "kubun-mansion": "区分マンションの売却",
  "ittou-apartment-compare": "一棟アパートの買取",
  "ittou-mansion-compare": "一棟マンションの買取",
  "kubun-mansion-compare": "区分マンションの買取",
});

/** 正規化済みの公開名が検索に載せる対象か(Object の既定の鍵は拾わない)。 */
export function isSearchIndexSlug(slug: string): boolean {
  return Object.prototype.hasOwnProperty.call(LP_SEARCH_INDEX_SLUGS, slug);
}

export interface SearchIndexClientLike {
  dmScenario: {
    findMany: (args: {
      where: { publicSlug: { in: string[] }; deletedAt: null; active: true };
      select: { publicSlug: true; lpHeadline: true; lpBodyText: true };
    }) => Promise<Array<{ publicSlug: string | null; lpHeadline: string | null; lpBodyText: string | null }>>;
  };
}

/**
 * 対応表の公開名のうち、公開の条件を満たすもの(対応表の並び)。公開ゲートは呼び出し側で確かめる。
 * 条件は loadPublicLpPage と同じ(公開名が一致・削除済みでない・「使う」・見出しと本文の両方が空白以外)。
 */
export async function listPublishedSearchIndexSlugs(client: SearchIndexClientLike): Promise<string[]> {
  const rows = await client.dmScenario.findMany({
    where: { publicSlug: { in: Object.keys(LP_SEARCH_INDEX_SLUGS) }, deletedAt: null, active: true },
    select: { publicSlug: true, lpHeadline: true, lpBodyText: true },
  });
  const ok = new Set(
    rows.filter((r) => hasRenderableLpVariant({ headline: r.lpHeadline, bodyText: r.lpBodyText })).map((r) => r.publicSlug),
  );
  return Object.keys(LP_SEARCH_INDEX_SLUGS).filter((s) => ok.has(s));
}

/** LP の下の「ほかの物件のご相談」の1行。href は印なしの /lp/<公開名>。 */
export interface LpRelatedLink { href: string; label: string }

/** 自分以外の公開中のものへのリンク(対応表の並び)。 */
export function relatedLpLinks(self: string, published: readonly string[]): LpRelatedLink[] {
  return published.filter((s) => s !== self && isSearchIndexSlug(s)).map((s) => ({ href: `/lp/${s}`, label: LP_SEARCH_INDEX_SLUGS[s] }));
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** サイトマップ。base(追跡用URL)が無い・絶対URLでないときは空の一覧。 */
export function renderLpSitemapXml(base: string | null | undefined, published: readonly string[]): string {
  const urls = published.map((s) => publicLpUrl(s, base)).filter((u): u is string => u !== null);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map((u) => `  <url><loc>${xmlEscape(u)}</loc></url>\n`).join("") + `</urlset>\n`;
}

/**
 * robots.txt。何も禁止しない(今の「robots.txt が無い=全部許可」と同じ扱い・/t/ などは各ページの noindex のまま)。
 * base が絶対URLのときだけ Sitemap の行を出す。
 */
export function renderRobotsTxt(base: string | null | undefined): string {
  // 改行などが混ざった値で行を足させない(値全体が空白なしの絶対URLのときだけ)。
  const b = base && /^https?:\/\/[^/\s]+[^\s]*$/i.test(base) ? base.replace(/\/+$/, "") : null;
  return `User-agent: *\nDisallow:\n` + (b ? `\nSitemap: ${b}/sitemap.xml\n` : "");
}
