import { afterEach, describe, expect, it, vi } from "vitest";
import { LP_MARKET, lpMarketSectionHtml, lpMarketVisible } from "../lp-market";
import { renderLpPage } from "../lp-page";
import { LP_DESIGN_KEYS, renderLpDesignPage } from "../lp-design-pages";
import { renderFigureHtml } from "../lp-figures";
import type { LpRenderInput } from "../lp-render-input";

// 2026-12-24 発注者「LP を最新のデータ・市況に書き換え」

const input = (over: Partial<LpRenderInput> = {}): LpRenderInput => ({
  mode: "live", headline: "見出し", lead: null, intro: [], sections: [], faq: [], hero: null,
  company: { name: "株式会社リガーレジャパン", contact: null, phone: null }, unsubscribeUrl: null, phoneTapToken: null,
  form: null, public: null, tagline: "", ...over,
}) as LpRenderInput;

afterEach(() => vi.useRealTimers());

describe("今の相場の動き", () => {
  it("公表から4か月の前日までは出し、4か月たったら出さない", () => {
    expect(lpMarketVisible(new Date("2026-12-24T00:00:00Z"))).toBe(true);
    expect(lpMarketVisible(new Date("2027-04-09T23:59:00Z"))).toBe(true);
    expect(lpMarketVisible(new Date("2027-04-10T00:00:00Z"))).toBe(false);
    expect(lpMarketSectionHtml("default", new Date("2027-05-01T00:00:00Z"))).toBe("");
  });

  it("数字・時点・出典を出し、急がせる言い回しは入れない", () => {
    const html = lpMarketSectionHtml("default", new Date("2026-12-24T00:00:00Z"));
    for (const r of LP_MARKET.rows) expect(html).toContain(r.value);
    expect(html).toContain("東日本不動産流通機構");
    expect(html).toContain("2026年12月時点");
    expect(html).toContain("1.5%程度");
    expect(html).toContain("7か月続けて前年を下回っています");
    for (const w of ["今のうちに", "至急", "値下がりする前に", "今だけ"]) expect(html).not.toContain(w);
  });

  it("一棟の版は単価の表を出さない", () => {
    const html = lpMarketSectionHtml("ittou", new Date("2026-12-24T00:00:00Z"));
    expect(html).not.toContain('class="mkt"');
    expect(html).not.toContain("75.08万円");
    expect(html).toContain("約3割");
  });

  it("どの段落も最後の文節は途中で折らない(文末の1文字だけが次の行に落ちない)", () => {
    for (const kind of ["default", "ittou"] as const) {
      const html = lpMarketSectionHtml(kind, new Date("2026-12-24T00:00:00Z"));
      const paras = html.match(/<p class="[^"]*">[\s\S]*?<\/p>/g) ?? [];
      expect(paras.length).toBe(3);
      for (const p of paras) expect(p).toMatch(/<span class="mkt-tail">[^<]{2,}<\/span><\/p>$/);
      // 2026-12-24 375px で一棟の版の1段落目が「た。」だけ次の行に落ちた。
      expect(html).toContain('<span class="mkt-tail">引き上げました。</span>');
    }
    // 描く関数は今の日付で欄を出すか決める=4か月たっても落ちないよう日付を固定する(@codex #899 P2)。
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
    expect(renderLpPage(input())).toContain(".mkt-tail{white-space:nowrap}");
    expect(renderLpDesignPage("compare", input())).toContain(".mkt-tail{white-space:nowrap}");
  });

  it("今までの見た目の LP: FAQ の前に入り、見出しに「一棟」があれば表を出さない", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
    const html = renderLpPage(input({ faq: [{ q: "質問", a: "答え" }] }));
    expect(html).toContain("今の相場の動き");
    expect(html.indexOf("今の相場の動き")).toBeLessThan(html.indexOf("よくあるご質問"));
    expect(html).toContain(".mkt-row");
    const ittou = renderLpPage(input({ headline: "一棟アパートの売却" }));
    expect(ittou).toContain("今の相場の動き");
    expect(ittou).not.toContain('class="mkt"');
  });

  it("見た目ごとのページ: 全ての案で FAQ の前に入り、一棟の版は表を出さない・区分の版は出す", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
    for (const d of LP_DESIGN_KEYS) {
      const html = renderLpDesignPage(d, input());
      expect(html).toContain('class="sec light market"');
      expect(html.indexOf("market")).toBeLessThan(html.indexOf('id="faq"'));
    }
    expect(renderLpDesignPage("compare", input(), "apartment")).not.toContain('class="mkt"');
    expect(renderLpDesignPage("compare", input(), "mansion")).not.toContain('class="mkt"');
    expect(renderLpDesignPage("compare", input(), "kubun")).toContain('class="mkt"');
  });

  it("4か月たったら、どの LP にも欄も CSS も出さない", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-05-01T00:00:00Z"));
    expect(renderLpPage(input())).not.toContain("今の相場の動き");
    expect(renderLpPage(input())).not.toContain(".mkt-row");
    expect(renderLpDesignPage("compare", input())).not.toContain("今の相場の動き");
  });
});

describe("期限の図: 令和9年度税制改正大綱の予定", () => {
  it("今の制度の期限は残し、大綱の予定を「予定」として書く", () => {
    const html = renderFigureHtml("inheritance_deadlines");
    expect(html).toContain("今の制度では2027年12月31日までの売却が対象です");
    expect(html).toContain("2031年12月31日まで延ばす予定です");
    expect(html).toContain("2001年12月31日以前に建てられた家まで対象を広げる予定です");
    expect(html).toContain("法律が成立してから確定します");
    expect(html).toContain("2026年12月時点の制度");
    expect(html).not.toContain("2026年10月時点の制度");
  });
});
