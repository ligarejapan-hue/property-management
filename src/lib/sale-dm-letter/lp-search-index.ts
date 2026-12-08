/**
 * 検索に載せる公開LP(2026-12-07 発注者: 一棟・区分のLPは広告を出さず、検索から来てもらう)。
 *  - どれを載せるかは「DMの種類」の「検索に載せるときのリンクの名前」(search_link_label・2026-12-09)で決める。
 *    空=載せない(今までどおり noindex)。DM 用のご案内(/t/)・配信停止(/u/)はこの欄に関係なく noindex。
 *  - 載せるのは公開の条件(公開ゲート・「使う」・削除済みでない・文章あり)を満たすものだけ。満たさないものは
 *    サイトマップにも LP 同士のリンクにも出さない(中身の有無を漏らさない)。
 *  - 並び=「DMの種類」の並び順(同じなら名前順・一覧の画面と同じ)。
 *  - URL は「LPの設定」の追跡用URL(公開側のドメイン)+/lp/<公開名>。広告の印(utm など)は付けない。
 */
import { hasRenderableLpVariant } from "./lp-render-input";
import { normalizePublicSlug, publicLpUrl } from "./lp-public";

/** 名前が入っている(空白だけでない)ときだけその名前=検索に載せる種類。 */
export function searchLinkLabelOf(label: string | null | undefined): string | null {
  const t = (label ?? "").trim();
  return t === "" ? null : t;
}

export interface SearchIndexClientLike {
  dmScenario: {
    findMany: (args: {
      where: { publicSlug: { not: null }; searchLinkLabel: { not: null }; deletedAt: null; active: true };
      select: { publicSlug: true; searchLinkLabel: true; lpHeadline: true; lpBodyText: true };
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }];
    }) => Promise<Array<{ publicSlug: string | null; searchLinkLabel: string | null; lpHeadline: string | null; lpBodyText: string | null }>>;
  };
}

/** 公開中の、検索に載せる LP の1件。 */
export interface PublishedSearchLp { slug: string; label: string }

/**
 * 名前の入った種類のうち、公開の条件を満たすもの(並び順)。公開ゲートは呼び出し側で確かめる。
 * 条件は loadPublicLpPage と同じ(公開名が規則どおり・削除済みでない・「使う」・見出しと本文の両方が空白以外)。
 */
export async function listPublishedSearchLps(client: SearchIndexClientLike): Promise<PublishedSearchLp[]> {
  const rows = await client.dmScenario.findMany({
    where: { publicSlug: { not: null }, searchLinkLabel: { not: null }, deletedAt: null, active: true },
    select: { publicSlug: true, searchLinkLabel: true, lpHeadline: true, lpBodyText: true },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const out: PublishedSearchLp[] = [];
  for (const r of rows) {
    const label = searchLinkLabelOf(r.searchLinkLabel);
    const n = normalizePublicSlug(r.publicSlug);
    // 公開ページの道で開ける形の公開名だけ(loadPublicLpPage は正規化した値で行を探す)。
    if (!label || n.kind !== "ok" || n.value !== r.publicSlug) continue;
    if (!hasRenderableLpVariant({ headline: r.lpHeadline, bodyText: r.lpBodyText })) continue;
    out.push({ slug: n.value, label });
  }
  return out;
}

/** LP の下の「ほかの物件のご相談」の1行。href は印なしの /lp/<公開名>。 */
export interface LpRelatedLink { href: string; label: string }

/** 自分以外の公開中のものへのリンク(並び順)。 */
export function relatedLpLinks(self: string, published: readonly PublishedSearchLp[]): LpRelatedLink[] {
  return published.filter((p) => p.slug !== self).map((p) => ({ href: `/lp/${p.slug}`, label: p.label }));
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
