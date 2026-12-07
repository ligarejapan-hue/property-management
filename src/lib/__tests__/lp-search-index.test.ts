import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/sale-dm-letter/config-store", () => ({
  loadSaleDmPublicPageConfig: vi.fn(),
}));
import { loadSaleDmPublicPageConfig } from "@/lib/sale-dm-letter/config-store";
import { loadPublicLpPage } from "@/lib/sale-dm-letter/lp-public-loader";
import {
  LP_SEARCH_INDEX_SLUGS, isSearchIndexSlug, listPublishedSearchIndexSlugs, relatedLpLinks, renderLpSitemapXml, renderRobotsTxt,
} from "@/lib/sale-dm-letter/lp-search-index";
import { loadLpSitemap, loadRobotsTxt } from "@/lib/sale-dm-letter/lp-search-routes";
import { KAITORI_DESCRIPTION } from "@/lib/sale-dm-letter/lp-design-pages";
import { renderLpPage } from "@/lib/sale-dm-letter/lp-page";
import type { LpRenderInput } from "@/lib/sale-dm-letter/lp-render-input";
import { isPublicPath } from "@/proxy";

// 2026-12-07 発注者: 一棟・区分の6つの公開LPだけ検索に載せる(広告を出さず検索から来てもらう)。

const SIX = ["ittou-apartment", "ittou-mansion", "kubun-mansion", "ittou-apartment-compare", "ittou-mansion-compare", "kubun-mansion-compare"];
const COMPARE = new Set(["ittou-apartment-compare", "ittou-mansion-compare", "kubun-mansion-compare"]);
const LEAD = "一棟アパートの売却のご相談を承ります。".repeat(10); // 190字=説明文は先頭120字

const cfg = loadSaleDmPublicPageConfig as unknown as ReturnType<typeof vi.fn>;
const CFG = {
  senderName: "株式会社リガーレジャパン", senderContact: "TEL 03-6823-2760",
  trackingBaseUrl: "https://app.example.com", lpPublicEnabled: true, privacyText: null,
  google: null as { tagId: string; convLabel: string | null } | null,
};
const scenario = (over: Record<string, unknown> = {}) => ({
  id: "s1", name: "売却", autoKey: null,
  lpHeadline: "売却の見出し", lpLead: LEAD, lpBodyText: "■A\n本文", lpFaqJson: null, media: [],
  ...over,
});
type Row = { publicSlug: string | null; lpHeadline: string | null; lpBodyText: string | null };
const published = (slugs: string[]): Row[] => slugs.map((s) => ({ publicSlug: s, lpHeadline: "見出し", lpBodyText: "本文" }));
const client = (row: unknown, rows: Row[] = published(SIX)) => ({
  dmScenario: { findFirst: vi.fn(async () => row), findMany: vi.fn(async () => rows) },
});
const noQuery = () => null;
const head = (html: string) => html.slice(0, html.indexOf("</head>"));
const metaContent = (html: string, name: string) => head(html).match(new RegExp(`<meta name="${name}" content="([^"]*)"`))?.[1] ?? null;
const canonicalOf = (html: string) => head(html).match(/<link rel="canonical" href="([^"]*)"/)?.[1] ?? null;
const linksOf = (html: string) => {
  const m = html.match(/<section class="(?:lp-more|sec dark more)"[\s\S]*?<\/section>/);
  if (!m) return null;
  return [...m[0].matchAll(/<a href="([^"]*)">([^<]*)<\/a>/g)].map((x) => [x[1], x[2]]);
};

beforeEach(() => {
  vi.clearAllMocks();
  cfg.mockResolvedValue({ ...CFG });
});

describe("検索に載せる公開名の対応表", () => {
  it("6つだけ・リンクの文は依頼どおり", () => {
    expect(Object.keys(LP_SEARCH_INDEX_SLUGS)).toEqual(SIX);
    expect(Object.values(LP_SEARCH_INDEX_SLUGS)).toEqual([
      "一棟アパートの売却", "一棟マンションの売却", "区分マンションの売却", "一棟アパートの買取", "一棟マンションの買取", "区分マンションの買取",
    ]);
  });
  it("対応表に無い公開名・Object の既定の鍵は対象外", () => {
    for (const s of ["baikyaku", "baikyaku-compare", "souzoku", "toString", "constructor", "__proto__"]) expect(isSearchIndexSlug(s)).toBe(false);
  });
});

describe("6つの公開LP: index,follow・canonical・description・リンク", () => {
  it.each(SIX)("%s", async (slug) => {
    const r = await loadPublicLpPage(client(scenario()) as never, slug, noQuery);
    expect(r.kind).toBe("page");
    if (r.kind !== "page") return;
    expect(metaContent(r.html, "robots")).toBe("index,follow");
    expect(head(r.html).match(/name="robots"/g)).toHaveLength(1);
    expect(canonicalOf(r.html)).toBe(`https://app.example.com/lp/${slug}`);
    const desc = metaContent(r.html, "description");
    expect(desc).toBe(COMPARE.has(slug) ? KAITORI_DESCRIPTION : [...LEAD].slice(0, 120).join(""));
    // 自分以外の5つ(対応表の並び)・印なしの /lp/<公開名>
    expect(linksOf(r.html)).toEqual(SIX.filter((s) => s !== slug).map((s) => [`/lp/${s}`, LP_SEARCH_INDEX_SLUGS[s]]));
    expect(r.html).toContain("ほかの物件のご相談");
  });
  it("compare の説明文=最初の画面の2文をつないだもの", () => {
    expect(KAITORI_DESCRIPTION).toBe("当社が直接買い取る場合の金額と、仲介で売った場合の金額。両方を、根拠と一緒にお伝えします。入居者がいるまま、そのままの状態で買い取ります。");
  });
  it("リンクの節は標準=会社の案内の上・compare=フッターの上", async () => {
    const std = await loadPublicLpPage(client(scenario()) as never, "ittou-apartment", noQuery);
    const cmp = await loadPublicLpPage(client(scenario()) as never, "kubun-mansion-compare", noQuery);
    if (std.kind !== "page" || cmp.kind !== "page") throw new Error("page expected");
    expect(std.html.indexOf('class="lp-more"')).toBeLessThan(std.html.indexOf('class="company"'));
    expect(std.html.indexOf('id="inquiry"')).toBeGreaterThan(0);
    expect(std.html.indexOf('class="lp-more"')).toBeGreaterThan(std.html.indexOf('id="inquiry"'));
    expect(cmp.html.indexOf('class="sec dark more"')).toBeGreaterThan(cmp.html.indexOf('id="apply"'));
    expect(cmp.html.indexOf('class="sec dark more"')).toBeLessThan(cmp.html.indexOf("<footer"));
  });
  it("広告の印(utm・gclid)付きで開いても canonical・og:url は印なし", async () => {
    const q = new URLSearchParams("utm_source=google&utm_medium=cpc&utm_campaign=x&gclid=abc");
    const r = await loadPublicLpPage(client(scenario()) as never, "ittou-mansion", (k) => q.get(k));
    if (r.kind !== "page") throw new Error("page expected");
    expect(canonicalOf(r.html)).toBe("https://app.example.com/lp/ittou-mansion");
    expect(head(r.html)).toContain('property="og:url" content="https://app.example.com/lp/ittou-mansion"');
    expect(head(r.html)).not.toMatch(/canonical[^>]*(utm|gclid|\?)/);
    expect(linksOf(r.html)!.every(([href]) => !href.includes("?"))).toBe(true);
  });
  it("追跡用URLが無ければ canonical は出さない(index,follow とリンクは出す)", async () => {
    cfg.mockResolvedValue({ ...CFG, trackingBaseUrl: null });
    const r = await loadPublicLpPage(client(scenario()) as never, "ittou-apartment", noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(canonicalOf(r.html)).toBeNull();
    expect(metaContent(r.html, "robots")).toBe("index,follow");
    expect(linksOf(r.html)).toHaveLength(5);
  });
  it("公開の条件を満たさないもの(文章なし・行なし)はリンクに出さない", async () => {
    const rows: Row[] = [
      ...published(["ittou-apartment", "kubun-mansion-compare"]),
      { publicSlug: "ittou-mansion", lpHeadline: "見出し", lpBodyText: "  " }, // 文章が空白だけ
      { publicSlug: "kubun-mansion", lpHeadline: null, lpBodyText: "本文" }, // 見出しなし
      { publicSlug: "baikyaku-compare", lpHeadline: "見出し", lpBodyText: "本文" }, // 対応表に無い
    ];
    const c = client(scenario(), rows);
    const r = await loadPublicLpPage(c as never, "ittou-apartment", noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(linksOf(r.html)).toEqual([["/lp/kubun-mansion-compare", "区分マンションの買取"]]);
    expect(c.dmScenario.findMany).toHaveBeenCalledWith({
      where: { publicSlug: { in: SIX }, deletedAt: null, active: true },
      select: { publicSlug: true, lpHeadline: true, lpBodyText: true },
    });
  });
  it("ほかに公開中のものが無ければリンクの節ごと出さない", async () => {
    const r = await loadPublicLpPage(client(scenario(), published(["kubun-mansion"])) as never, "kubun-mansion", noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(linksOf(r.html)).toBeNull();
    expect(r.html).not.toContain("ほかの物件のご相談");
    expect(r.html).not.toContain(".lp-more{");
  });
});

describe("対応表に無い公開LP・DM 用のご案内は今までどおり", () => {
  it.each(["baikyaku-compare", "baikyaku", "souzoku"])("%s は noindex,nofollow・canonical なし・リンクなし", async (slug) => {
    const c = client(scenario());
    const r = await loadPublicLpPage(c as never, slug, noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(metaContent(r.html, "robots")).toBe("noindex,nofollow");
    expect(canonicalOf(r.html)).toBeNull();
    expect(linksOf(r.html)).toBeNull();
    expect(r.html).not.toContain("ほかの物件のご相談");
    expect(c.dmScenario.findMany).not.toHaveBeenCalled();
  });
  it("DM 用(/t/<token>=live)・プレビューは noindex,nofollow", () => {
    for (const mode of ["live", "preview"] as const) {
      const html = renderLpPage({
        mode, headline: "見出し", lead: null, intro: [], sections: [], faq: [], hero: null,
        company: { name: "株式会社リガーレジャパン", contact: null, phone: null },
        unsubscribeUrl: null, phoneTapToken: null, form: null, public: null, tagline: "",
      } as unknown as LpRenderInput);
      expect(metaContent(html, "robots")).toBe("noindex,nofollow");
      expect(canonicalOf(html)).toBeNull();
    }
  });
});

describe("サイトマップ", () => {
  it("公開の条件を満たす対応表の公開名だけ(印なしの絶対URL・対応表の並び)", async () => {
    const rows: Row[] = [
      ...published(["kubun-mansion-compare", "ittou-apartment"]),
      { publicSlug: "ittou-mansion", lpHeadline: "見出し", lpBodyText: "" },
      { publicSlug: "souzoku", lpHeadline: "見出し", lpBodyText: "本文" },
    ];
    const xml = await loadLpSitemap(client(null, rows) as never);
    expect(xml).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      `  <url><loc>https://app.example.com/lp/ittou-apartment</loc></url>\n` +
      `  <url><loc>https://app.example.com/lp/kubun-mansion-compare</loc></url>\n</urlset>\n`,
    );
    expect(xml).not.toContain("souzoku");
    expect(xml).not.toContain("ittou-mansion<");
  });
  it("6つとも公開中なら6行・baikyaku-compare などは載らない", async () => {
    const xml = await loadLpSitemap(client(null, [...published(SIX), ...published(["baikyaku-compare"])]) as never);
    expect(xml.match(/<loc>/g)).toHaveLength(6);
    expect(xml).not.toContain("baikyaku");
  });
  it("公開ゲートが閉じていれば空(DB の行は読まない)", async () => {
    cfg.mockResolvedValue({ ...CFG, lpPublicEnabled: false });
    const c = client(null);
    const xml = await loadLpSitemap(c as never);
    expect(xml).not.toContain("<url>");
    expect(c.dmScenario.findMany).not.toHaveBeenCalled();
  });
  it("追跡用URLが無い・絶対URLでなければ空", () => {
    expect(renderLpSitemapXml(null, SIX)).not.toContain("<url>");
    expect(renderLpSitemapXml("app.example.com", SIX)).not.toContain("<url>");
  });
  it("一覧の取り出しは対応表の並び・自分を除いたリンク", async () => {
    const list = await listPublishedSearchIndexSlugs(client(null, published([...SIX].reverse())) as never);
    expect(list).toEqual(SIX);
    expect(relatedLpLinks("ittou-mansion", list).map((l) => l.href)).not.toContain("/lp/ittou-mansion");
  });
});

describe("robots.txt", () => {
  it("何も禁止しない+Sitemap の行", async () => {
    expect(await loadRobotsTxt()).toBe("User-agent: *\nDisallow:\n\nSitemap: https://app.example.com/sitemap.xml\n");
  });
  it("末尾の / は1つにまとめる", () => {
    expect(renderRobotsTxt("https://app.example.com/")).toContain("Sitemap: https://app.example.com/sitemap.xml\n");
  });
  it("追跡用URLが無い・改行が混ざる・絶対URLでなければ Sitemap の行なし", () => {
    for (const b of [null, "", "app.example.com", "https://app.example.com\nDisallow: /"]) {
      expect(renderRobotsTxt(b)).toBe("User-agent: *\nDisallow:\n");
    }
  });
  it("設定が読めなくても全部許可のまま(Sitemap の行なし)", async () => {
    cfg.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await loadRobotsTxt()).toBe("User-agent: *\nDisallow:\n");
    spy.mockRestore();
  });
});

describe("認証なしで開ける口", () => {
  it("/sitemap.xml と /robots.txt は完全一致だけ公開", () => {
    expect(isPublicPath("/sitemap.xml")).toBe(true);
    expect(isPublicPath("/robots.txt")).toBe(true);
    expect(isPublicPath("/sitemap.xml/x")).toBe(false);
    expect(isPublicPath("/robots.txt.bak")).toBe(false);
  });
});
