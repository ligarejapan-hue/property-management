import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/sale-dm-letter/config-store", () => ({
  loadSaleDmPublicPageConfig: vi.fn(),
}));
import { loadSaleDmPublicPageConfig } from "@/lib/sale-dm-letter/config-store";
import { loadPublicLpPage } from "@/lib/sale-dm-letter/lp-public-loader";
import {
  listPublishedSearchLps, relatedLpLinks, renderLpSitemapXml, renderRobotsTxt, searchLinkLabelOf,
} from "@/lib/sale-dm-letter/lp-search-index";
import { loadLpSitemap, loadRobotsTxt } from "@/lib/sale-dm-letter/lp-search-routes";
import { KAITORI_DESCRIPTION } from "@/lib/sale-dm-letter/lp-design-pages";
import { renderLpPage } from "@/lib/sale-dm-letter/lp-page";
import type { LpRenderInput } from "@/lib/sale-dm-letter/lp-render-input";
import { saleDmScenarioPatchSchema } from "@/lib/validators-sale-dm";
import { isPublicPath } from "@/proxy";

// 2026-12-07 発注者: 一棟・区分の公開LPを検索に載せる(広告を出さず検索から来てもらう)。
// 2026-12-09 発注者: どれを載せるかは「DMの種類」の「検索に載せるときのリンクの名前」で決める(空=載せない)。

/** migration で今の6つに入れた名前(並び=並び順の想定)。 */
const LABELS: Record<string, string> = {
  "ittou-apartment": "一棟アパートの売却",
  "ittou-mansion": "一棟マンションの売却",
  "kubun-mansion": "区分マンションの売却",
  "ittou-apartment-compare": "一棟アパートの買取",
  "ittou-mansion-compare": "一棟マンションの買取",
  "kubun-mansion-compare": "区分マンションの買取",
};
const SIX = Object.keys(LABELS);
const COMPARE = new Set(["ittou-apartment-compare", "ittou-mansion-compare", "kubun-mansion-compare"]);
const LEAD = "一棟アパートの売却のご相談を承ります。".repeat(10); // 190字=説明文は先頭120字

const cfg = loadSaleDmPublicPageConfig as unknown as ReturnType<typeof vi.fn>;
const CFG = {
  senderName: "株式会社リガーレジャパン", senderContact: "TEL 03-6823-2760",
  trackingBaseUrl: "https://app.example.com", lpPublicEnabled: true, privacyText: null,
  google: null as { tagId: string; convLabel: string | null } | null,
};
/** 開いた LP 自身の行。既定=検索に載せる(名前あり)。 */
const scenario = (over: Record<string, unknown> = {}) => ({
  id: "s1", name: "売却", autoKey: null, searchLinkLabel: "一棟アパートの売却",
  lpHeadline: "売却の見出し", lpLead: LEAD, lpBodyText: "■A\n本文", lpFaqJson: null, media: [],
  ...over,
});
const NOT_INDEXED = { searchLinkLabel: null };
type Row = { publicSlug: string | null; searchLinkLabel: string | null; lpHeadline: string | null; lpBodyText: string | null };
/** findMany が返す行(DB が並び順で並べた形)。 */
const published = (slugs: string[]): Row[] =>
  slugs.map((s) => ({ publicSlug: s, searchLinkLabel: LABELS[s] ?? `${s} の名前`, lpHeadline: "見出し", lpBodyText: "本文" }));
const client = (row: unknown, rows: Row[] = published(SIX)) => ({
  dmScenario: { findFirst: vi.fn(async () => row), findMany: vi.fn(async () => rows) },
});
const FIND_MANY_ARGS = {
  where: { publicSlug: { not: null }, searchLinkLabel: { not: null }, deletedAt: null, active: true },
  select: { publicSlug: true, searchLinkLabel: true, lpHeadline: true, lpBodyText: true },
  orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
};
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

describe("リンクの名前の欄", () => {
  it("空白だけ・空・null は「載せない」", () => {
    for (const v of [null, undefined, "", "   ", "　"]) expect(searchLinkLabelOf(v)).toBeNull();
    expect(searchLinkLabelOf(" 一棟アパートの売却 ")).toBe("一棟アパートの売却");
  });
  it("保存の検査: 前後の空白を落とす・空は null・未指定は触らない", () => {
    expect(saleDmScenarioPatchSchema.parse({ searchLinkLabel: " 一棟アパートの売却 " }).searchLinkLabel).toBe("一棟アパートの売却");
    expect(saleDmScenarioPatchSchema.parse({ searchLinkLabel: "" }).searchLinkLabel).toBeNull();
    expect(saleDmScenarioPatchSchema.parse({ searchLinkLabel: "  " }).searchLinkLabel).toBeNull();
    expect(saleDmScenarioPatchSchema.parse({ searchLinkLabel: null }).searchLinkLabel).toBeNull();
    expect("searchLinkLabel" in saleDmScenarioPatchSchema.parse({ name: "売却" })).toBe(false);
  });
  it("保存の検査: 31字・改行などは拒否(30字は通す)", () => {
    expect(saleDmScenarioPatchSchema.safeParse({ searchLinkLabel: "あ".repeat(30) }).success).toBe(true);
    for (const bad of ["あ".repeat(31), "一棟\nアパート", "一棟\tアパート", "一棟 アパート", "一棟\u0085アパート"]) {
      expect(saleDmScenarioPatchSchema.safeParse({ searchLinkLabel: bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("migration は今の6つに、これまでと同じ名前を入れる(反映の前後で変わらない)", () => {
    const sql = readFileSync(
      join(process.cwd(), "prisma/migrations/20261209000000_dm_scenario_search_link_label/migration.sql"), "utf8",
    ).replace(/\r\n/g, "\n");
    expect(sql).toContain(`ALTER TABLE "dm_scenarios" ADD COLUMN "search_link_label" TEXT;`);
    for (const [slug, label] of Object.entries(LABELS)) expect(sql).toContain(`WHEN '${slug}' THEN '${label}'`);
    const inList = sql.match(/WHERE "public_slug" IN \(([\s\S]*?)\)/)?.[1] ?? "";
    expect([...inList.matchAll(/'([^']+)'/g)].map((m) => m[1])).toEqual(SIX);
    // 列を足して6行に値を入れるだけ(消す・型を変える文は無い)
    const statements = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(statements).not.toMatch(/\b(DROP|DELETE|ALTER COLUMN|TRUNCATE)\b/i);
    expect(statements.match(/;/g)).toHaveLength(2);
  });
});

describe("名前の入った公開LP: index,follow・canonical・description・リンク", () => {
  it.each(SIX)("%s", async (slug) => {
    const r = await loadPublicLpPage(client(scenario({ searchLinkLabel: LABELS[slug] })) as never, slug, noQuery);
    expect(r.kind).toBe("page");
    if (r.kind !== "page") return;
    expect(metaContent(r.html, "robots")).toBe("index,follow");
    expect(head(r.html).match(/name="robots"/g)).toHaveLength(1);
    expect(canonicalOf(r.html)).toBe(`https://app.example.com/lp/${slug}`);
    const desc = metaContent(r.html, "description");
    expect(desc).toBe(COMPARE.has(slug) ? KAITORI_DESCRIPTION : [...LEAD].slice(0, 120).join(""));
    // 自分以外の5つ(DB の並び=並び順)・名前=欄の値・印なしの /lp/<公開名>
    expect(linksOf(r.html)).toEqual(SIX.filter((s) => s !== slug).map((s) => [`/lp/${s}`, LABELS[s]]));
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
  it("公開の条件を満たさないもの・名前が空白だけ・開けない公開名はリンクに出さない", async () => {
    const rows: Row[] = [
      ...published(["ittou-apartment", "kubun-mansion-compare"]),
      { publicSlug: "ittou-mansion", searchLinkLabel: "一棟マンションの売却", lpHeadline: "見出し", lpBodyText: "  " }, // 文章が空白だけ
      { publicSlug: "kubun-mansion", searchLinkLabel: "区分マンションの売却", lpHeadline: null, lpBodyText: "本文" }, // 見出しなし
      { publicSlug: "souzoku", searchLinkLabel: "   ", lpHeadline: "見出し", lpBodyText: "本文" }, // 名前が空白だけ
      { publicSlug: "Old-Slug", searchLinkLabel: "古い公開名", lpHeadline: "見出し", lpBodyText: "本文" }, // 大文字=/lp/ で開けない
    ];
    const c = client(scenario(), rows);
    const r = await loadPublicLpPage(c as never, "ittou-apartment", noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(linksOf(r.html)).toEqual([["/lp/kubun-mansion-compare", "区分マンションの買取"]]);
    expect(c.dmScenario.findMany).toHaveBeenCalledWith(FIND_MANY_ARGS);
  });
  it("6つ以外でも名前を入れれば載る(名前はそのまま・HTML は逃がす)", async () => {
    const rows: Row[] = [
      ...published(["ittou-apartment"]),
      { publicSlug: "souzoku", searchLinkLabel: "相続した<家>の売却", lpHeadline: "見出し", lpBodyText: "本文" },
    ];
    const r = await loadPublicLpPage(client(scenario(), rows) as never, "ittou-apartment", noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(r.html).toContain('<a href="/lp/souzoku">相続した&lt;家&gt;の売却</a>');
    const own = await loadPublicLpPage(client(scenario({ searchLinkLabel: "相続した家の売却" }), rows) as never, "souzoku", noQuery);
    if (own.kind !== "page") throw new Error("page expected");
    expect(metaContent(own.html, "robots")).toBe("index,follow");
    expect(canonicalOf(own.html)).toBe("https://app.example.com/lp/souzoku");
  });
  it("ほかに公開中のものが無ければリンクの節ごと出さない", async () => {
    const r = await loadPublicLpPage(client(scenario(), published(["kubun-mansion"])) as never, "kubun-mansion", noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(linksOf(r.html)).toBeNull();
    expect(r.html).not.toContain("ほかの物件のご相談");
    expect(r.html).not.toContain(".lp-more{");
  });
});

describe("名前が空の公開LP・DM 用のご案内は今までどおり", () => {
  it.each([
    ["baikyaku-compare", null], ["baikyaku", null], ["souzoku", "  "], ["ittou-apartment", null], ["kubun-mansion-compare", ""],
  ])("%s(名前=%j)は noindex,nofollow・canonical なし・リンクなし", async (slug, label) => {
    const c = client(scenario({ searchLinkLabel: label }));
    const r = await loadPublicLpPage(c as never, slug, noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(metaContent(r.html, "robots")).toBe("noindex,nofollow");
    expect(canonicalOf(r.html)).toBeNull();
    expect(linksOf(r.html)).toBeNull();
    expect(r.html).not.toContain("ほかの物件のご相談");
    expect(c.dmScenario.findMany).not.toHaveBeenCalled();
  });
  it("名前が空のページはほかのページの出力に触らない(リンクの CSS も足さない)", async () => {
    const r = await loadPublicLpPage(client(scenario(NOT_INDEXED)) as never, "baikyaku-compare", noQuery);
    if (r.kind !== "page") throw new Error("page expected");
    expect(r.html).not.toContain(".morel");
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
  it("名前の入った公開中のものだけ(印なしの絶対URL・DB の並び=並び順)", async () => {
    const rows: Row[] = [
      ...published(["kubun-mansion-compare", "ittou-apartment"]),
      { publicSlug: "ittou-mansion", searchLinkLabel: "一棟マンションの売却", lpHeadline: "見出し", lpBodyText: "" },
      { publicSlug: "souzoku", searchLinkLabel: "", lpHeadline: "見出し", lpBodyText: "本文" },
    ];
    const c = client(null, rows);
    const xml = await loadLpSitemap(c as never);
    expect(xml).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
      `  <url><loc>https://app.example.com/lp/kubun-mansion-compare</loc></url>\n` +
      `  <url><loc>https://app.example.com/lp/ittou-apartment</loc></url>\n</urlset>\n`,
    );
    expect(xml).not.toContain("souzoku");
    expect(xml).not.toContain("ittou-mansion<");
    expect(c.dmScenario.findMany).toHaveBeenCalledWith(FIND_MANY_ARGS);
  });
  it("6つとも公開中なら6行", async () => {
    const xml = await loadLpSitemap(client(null, published(SIX)) as never);
    expect(xml.match(/<loc>/g)).toHaveLength(6);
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
  it("一覧の取り出しは DB の並びのまま・自分を除いたリンク", async () => {
    const list = await listPublishedSearchLps(client(null, published([...SIX].reverse())) as never);
    expect(list.map((p) => p.slug)).toEqual([...SIX].reverse());
    expect(relatedLpLinks("ittou-mansion", list).map((l) => l.href)).not.toContain("/lp/ittou-mansion");
    expect(relatedLpLinks("ittou-mansion", list)).toHaveLength(5);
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
