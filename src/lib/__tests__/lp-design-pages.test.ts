import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
vi.mock("@/lib/sale-dm-letter/config-store", () => ({
  loadSaleDmPublicPageConfig: vi.fn(),
}));
import { loadPublicLpPage } from "@/lib/sale-dm-letter/lp-public-loader";
import { loadSaleDmPublicPageConfig } from "@/lib/sale-dm-letter/config-store";
import {
  LP_COMPARE_VARIANT_BY_SLUG, LP_DESIGN_BY_SLUG, LP_DESIGN_KEYS, LP_SATEI_SAMPLE, QUESTION_COMPOSE_SOURCE, lpCompareVariantForSlug, lpDesignAsksContactPref, lpDesignForSlug, renderLpDesignPage, type LpDesignKey,
} from "@/lib/sale-dm-letter/lp-design-pages";
import { LP_COMPARE_KAITORI_CSS, LP_DESIGN_COMMON_CSS, LP_DESIGN_EXTRA_CSS } from "@/lib/sale-dm-letter/lp-design-styles";
import { INQUIRY_CLIENT_CHECK_SOURCE, LP_PAGE_HEADERS } from "@/lib/sale-dm-letter/lp-page";
import { LP_MARKET_DESIGN_CSS } from "@/lib/sale-dm-letter/lp-market";
import type { LpRenderInput } from "@/lib/sale-dm-letter/lp-render-input";
import { parseInquiryForm } from "@/lib/sale-dm-letter/inquiry-input";

// 2026-11-24 発注者「売却の代表LP 5つの見た目(比較テスト用)」(設計 docs/superpowers/specs/2026-11-24-lp-design-ab/README.md)

// 2026-12-24: 「今の相場の動き」の欄(lp-market.ts・公表から4か月だけ出す)は見本の後に足したもの。
// 見本どおりか・main の出力と同じかは、この欄とその CSS を取り除いて確かめる(欄そのものは lp-market.test.ts)。
const noMarket = (h: string) => h.replace(/<section class="sec light market">[\s\S]*?<\/section>/, "").replace(`<style>${LP_MARKET_DESIGN_CSS}</style>`, "");
const SPEC = join(process.cwd(), "docs/superpowers/specs/2026-11-24-lp-design-ab");
const SAMPLE: Record<LpDesignKey, string> = {
  base: "design-0-base.html", form: "design-1-form.html", question: "design-2-question.html",
  compare: "design-5-compare.html", editorial: "design-8-editorial.html",
};
const NO_AD = { utmSource: null, utmMedium: null, utmCampaign: null, utmTerm: null, utmContent: null, gclid: null, gbraid: null, wbraid: null, yclid: null, oppref: null };
const PRIVACY = "当社は、ご入力いただいた個人情報を査定のご連絡のためにのみ使います。";

const input = (over: Partial<LpRenderInput> = {}, pubOver: Partial<NonNullable<LpRenderInput["public"]>> = {}): LpRenderInput => ({
  mode: "public", headline: "見出し", lead: null, intro: [], sections: [], faq: [], hero: null,
  company: { name: "株式会社リガーレジャパン", contact: "TEL 03-6823-2760", phone: "0368232760" },
  unsubscribeUrl: null, phoneTapToken: null,
  form: { action: "/lp/baikyaku/inquiry", privacyText: PRIVACY, disabled: false },
  public: { adParams: NO_AD, safeQuery: "", google: null, og: { url: "https://app.example.com/lp/baikyaku", imageUrl: null }, ...pubOver },
  tagline: "",
  ...over,
} as LpRenderInput);

/** 画面に出る文字(タグの間の文字)を順に取り出す。head・script・style は除く。 */
function texts(html: string): string[] {
  const body = html.slice(html.indexOf("<body")).replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "").replace(/<svg[\s\S]*?<\/svg>/g, "");
  return body.split(/<[^>]*>/).map((t) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()).filter(Boolean);
}
/** 見本だけの文言(本番では今の LP と同じものに置き換える)。 */
const SAMPLE_ONLY = new Set([
  "確認用の見本のため、送信はされません。本番では、ここで申し込みが完了します。",
  "（本番では、今のLPと同じ個人情報の取り扱いの文面がここに入ります）",
]);
/** 本番だけの文言(今の LP と同じ個人情報の取り扱いの文面・プライバシーポリシーへの案内)。 */
const PROD_ONLY = new Set([PRIVACY, "詳しくは当社の", "プライバシーポリシー", "をご覧ください。",
  // 送信ボタンの直前のお断り文(2026-12-14 発注者・HP の査定フォームと同じ文言・5案すべて)。
  "営業・売り込みを目的としたお問い合わせは、お断りしております。"]);
/** 2026-11-25 発注者の依頼で足した文言(compare・question だけ。ほかの案は見本のまま)。 */
const CONTACT_TEXTS = [
  "ご希望の連絡方法", "電話", "メール", "どちらでも", "メールアドレス（メールをご希望の方）",
  "連絡のつきやすい時間帯（任意）", "指定なし", "平日 10〜12時", "平日 12〜15時", "平日 15〜19時", "いつでも",
];
/** 2026-11-27 発注者: compare 案の冒頭を広告の見出しに合わせた(見本の文言を置き換えた)。 */
const COMPARE_HERO_20261127 = [
  "ご所有の不動産、", "いくらなら売れるか",
  "仲介で売った場合と、当社が買い取る場合。両方の金額を、根拠と一緒にお伝えします。",
];
/** 置き換えたので、見本にあっても出さない文言。 */
const REMOVED: Record<LpDesignKey, Set<string>> = {
  base: new Set(), form: new Set(), question: new Set(), editorial: new Set(),
  compare: new Set(["不動産の売り方は、", "二つあります", "どちらが合うかは、何を優先するかで決まります。当社はどちらもご案内できます。"]),
};
const ADDED_20261125: Record<LpDesignKey, Set<string>> = {
  base: new Set(), form: new Set(), editorial: new Set(),
  compare: new Set([
    ...CONTACT_TEXTS,
    "仲介と買取、両方の金額を2〜3営業日でお答えします。",
    "査定書は、ご家族の話し合いの材料としてお使いいただけます。",
    "お申込みのあと、平日 10:00〜19:00に担当者から1回お電話します。03-6823-2760からおかけします。メールをご希望の方には、メールでお送りします。",
    // 2026-11-27 発注者: 冒頭を広告の見出しに合わせる
    ...COMPARE_HERO_20261127,
  ]),
  question: new Set([
    ...CONTACT_TEXTS,
    "事情が複雑なので、相談しながら進めたい",
    "連絡先を入れるまで、当社からご連絡することはありません。",
    "お電話で直接ご相談:", "（平日 10:00〜19:00）",
    "ご事情があればお書きください（任意）",
    "お名前とお電話番号を、",
    // 査定書の見本(2026-11-25 発注者確認)
    "2〜3営業日で、このような査定書をお届けします。ご家族と話し合うための資料としてお使いいただけます。",
    "画像は見本です。",
  ]),
};

describe("公開名と見た目の対応表", () => {
  it("5つの公開名が5つの見た目に対応する・一棟の2つと区分は compare(2026-12-04・12-06)", () => {
    expect(LP_DESIGN_BY_SLUG).toEqual({
      baikyaku: "base", "baikyaku-form": "form", "baikyaku-question": "question", "baikyaku-compare": "compare", "baikyaku-editorial": "editorial",
      "ittou-apartment-compare": "compare", "ittou-mansion-compare": "compare", "kubun-mansion-compare": "compare",
    });
    expect(LP_COMPARE_VARIANT_BY_SLUG).toEqual({ "ittou-apartment-compare": "apartment", "ittou-mansion-compare": "mansion", "kubun-mansion-compare": "kubun" });
    // 標準の見た目の区分LP(公開済み)も対応表に入れない
    expect(lpDesignForSlug("kubun-mansion")).toBeNull();
    expect(lpCompareVariantForSlug("baikyaku-compare")).toBeNull();
    expect(lpCompareVariantForSlug("constructor")).toBeNull();
    // 標準の見た目の一棟LP(公開済み)はこの対応表に入れない=今までの見た目のまま
    expect(lpDesignForSlug("ittou-apartment")).toBeNull();
    expect(lpDesignForSlug("ittou-mansion")).toBeNull();
    expect(lpDesignForSlug("baikyaku-form")).toBe("form");
    expect(lpDesignForSlug("souzoku")).toBeNull();
    expect(lpDesignForSlug("constructor")).toBeNull();
    expect(lpDesignForSlug("toString")).toBeNull();
  });
});

describe.each(LP_DESIGN_KEYS)("見た目 %s", (design) => {
  const html = renderLpDesignPage(design, input());

  it("見本の文言をそのまま出し、足さない", () => {
    const sample = readFileSync(join(SPEC, SAMPLE[design]), "utf8");
    const want = texts(sample).filter((t) => !SAMPLE_ONLY.has(t) && !REMOVED[design].has(t));
    const got = texts(noMarket(html));
    const missing = [...new Set(want)].filter((t) => !got.includes(t));
    const added = [...new Set(got)].filter((t) => !want.includes(t) && !PROD_ONLY.has(t) && !ADDED_20261125[design].has(t));
    expect(missing).toEqual([]);
    expect(added).toEqual([]);
  });

  it("申込フォーム: 今の受け口・欄の名前・同意(必須)・ボット除け・注意の置き場", () => {
    expect(html).toContain('action="/lp/baikyaku/inquiry"');
    expect(html).toContain('method="post"');
    expect(html).toContain('data-inquiry="1"');
    expect(html).toContain('name="name"');
    expect(html).toContain('name="phone"');
    expect(html).toMatch(/<input type="checkbox" name="consent" value="yes" required>/);
    expect(html).toContain('name="hp_extra_note"');
    expect(html).toContain('class="inq-msg"');
    expect(html).toContain('data-err-for="consent"');
    expect(html).toContain(PRIVACY);
    expect(html).toContain('href="https://ligarejapan.com/privacypolicy/"');
    // 送信中・完了・エラーの表示は今の LP と同じ送信スクリプト(すべてのフォームに付ける)
    expect(html).toContain('querySelectorAll("form[data-inquiry]")');
    expect(html).toContain("lp:inquiry-done");
  });

  it("広告の印の隠し欄(値があるものだけ)", () => {
    const h = renderLpDesignPage(design, input({}, { adParams: { ...NO_AD, utmSource: "smartnews", utmCampaign: "c1", gclid: "G1" } }));
    expect(h).toContain('<input type="hidden" name="utm_source" value="smartnews">');
    expect(h).toContain('<input type="hidden" name="utm_campaign" value="c1">');
    expect(h).toContain('<input type="hidden" name="gclid" value="G1">');
    expect(h).not.toContain('name="utm_medium"');
  });

  it("広告のクリックID(2026-12-20): 隠し欄と、タブの中に覚えるスクリプト", () => {
    const h = renderLpDesignPage(design, input({}, { adParams: { ...NO_AD, gbraid: "GB1", yclid: "Y.1", oppref: "O1" } }));
    expect(h).toContain('<input type="hidden" name="gbraid" value="GB1">');
    expect(h).toContain('<input type="hidden" name="yclid" value="Y.1">');
    expect(h).toContain('<input type="hidden" name="oppref" value="O1">');
    expect(h).toContain('<script data-lp-click-ids="1">');
  });

  it("外部の書体・画像・スクリプトを読まない(ロゴは自サイト)", () => {
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/src="(https?:)?\/\//i);
    expect(html).not.toMatch(/url\(/i);
    expect(html).not.toMatch(/@import/i);
    expect(html).not.toMatch(/fonts\.googleapis|fonts\.gstatic|Shippori|Zen Kaku|Cormorant/);
    expect(html).toContain('src="/lp-assets/brand/logo-light.png"');
  });

  it("Google のタグは設定があるときだけ(今の公開ページと同じ)", () => {
    expect(html).not.toContain("googletagmanager");
    const h = renderLpDesignPage(design, input({}, { google: { tagId: "AW-1234", convLabel: "abcd1234" } }));
    expect(h).toContain('src="https://www.googletagmanager.com/gtag/js?id=AW-1234"');
    expect(h).toContain("send_to:'AW-1234/abcd1234'");
  });

  it("noindex・OG", () => {
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
    expect(html).toContain('property="og:url" content="https://app.example.com/lp/baikyaku"');
  });

  it("</script> などを含む値を入れても壊れない", () => {
    const evil = `</script><script>alert(1)</script>"'<i id=x>`;
    const h = renderLpDesignPage(design, input(
      { headline: evil, company: { name: evil, contact: null, phone: null }, form: { action: "/lp/baikyaku/inquiry", privacyText: evil, disabled: false } },
      { adParams: { ...NO_AD, utmSource: evil } },
    ));
    expect(h).not.toContain("<script>alert(1)");
    expect(h).not.toContain("<i id=x>");
    expect(h).toContain("&lt;/script&gt;&lt;script&gt;alert(1)");
  });

  it("電話番号が無いときは電話の案内を出さない", () => {
    const h = renderLpDesignPage(design, input({ company: { name: null, contact: null, phone: null } }));
    expect(h).not.toContain("tel:");
    expect(h).toContain('<div class="one">');
    // 2026-11-25: 電話の文と導線も出さない
    expect(h).not.toContain("お電話で直接ご相談");
    expect(h).not.toContain("からおかけします");
    expect(h).not.toContain('class="s"');
  });

  it("下の固定バーの「電話」ボタンに番号を出す(2026-11-25)", () => {
    expect(html).toContain('<a class="s" href="tel:0368232760"><small>電話</small>03-6823-2760</a>');
  });

  it("連絡方法・時間帯の欄は compare・question だけ", () => {
    const asks = design === "compare" || design === "question";
    // スクリプトの中の欄の名前(送信スクリプトが読む)は除いて、画面の欄だけを見る
    const markup = html.replace(/<script[\s\S]*?<\/script>/g, "");
    for (const s of ['name="contactPref"', 'name="contactTime"', 'name="email"', 'data-either-email="1"']) {
      expect(markup.includes(s)).toBe(asks);
    }
  });
});

// 2026-11-25 発注者: compare・question の改善(連絡方法・時間帯)
describe("連絡方法・時間帯の欄(compare・question)", () => {
  it.each(["compare", "question"] as const)("%s: 既定は電話・メール欄・時間帯は選ぶだけ(任意)", (d) => {
    const h = renderLpDesignPage(d, input());
    expect(h).toContain('<input type="radio" name="contactPref" value="phone" checked>');
    expect(h).toContain('<input type="radio" name="contactPref" value="email">');
    expect(h).toContain('<input type="radio" name="contactPref" value="either">');
    expect(h).toMatch(/<input id="[a-z]*em" type="email" name="email" placeholder=" " autocomplete="email" maxlength="254">/);
    expect(h).toMatch(/<select id="[a-z]*ctm" name="contactTime"><option value="">指定なし<\/option><option>平日 10〜12時<\/option><option>平日 12〜15時<\/option><option>平日 15〜19時<\/option><option>いつでも<\/option><\/select>/);
    expect(h).toContain(`data-err-for="email"`);
    // 電話番号は必須のまま
    expect(h).toMatch(/type="tel" name="phone"[^>]*required/);
    // ページ内の id は重ならない(フォームが2つあるため)
    const ids = [...h.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  type Err = { f: string; m: string };
  const check = new Function(`return (${INQUIRY_CLIENT_CHECK_SOURCE})`)() as (v: Record<string, unknown>) => Err[];
  const base = { name: "架空 太郎", phone: "090-1234-5678", email: "", consent: true };
  it("画面内のチェック: メール・どちらでも(この2案)はメールアドレスが要る", () => {
    expect(check({ ...base, pref: "email", ee: true }).map((e) => e.f)).toEqual(["email"]);
    expect(check({ ...base, pref: "either", ee: true }).map((e) => e.f)).toEqual(["email"]);
    expect(check({ ...base, pref: "phone", ee: true })).toEqual([]);
    expect(check({ ...base, pref: "either", ee: true, email: "a@example.com" })).toEqual([]);
    // 今の LP・DM 用(印なし)は「どちらでも」でメールなしを今までどおり通す
    expect(check({ ...base, pref: "either" })).toEqual([]);
  });
  it("送信スクリプトはフォームの印(data-either-email)を読む", () => {
    const h = renderLpDesignPage("compare", input());
    expect(h).toContain('ee:f.getAttribute("data-either-email")==="1"');
  });
  it("受け口の検証: emailRequiredForEither のときは「どちらでも」でメールが要る・時間帯はそのまま保存", () => {
    const f = (o: Record<string, string>) => (k: string) => ({ name: "架空 太郎", phone: "090-1234-5678", consent: "yes", ...o } as Record<string, string>)[k] ?? null;
    expect(parseInquiryForm(f({ contactPref: "either" }), { emailRequiredForEither: true })).toEqual({ kind: "invalid", errors: ["email_required_for_pref"] });
    expect(parseInquiryForm(f({ contactPref: "email" }), { emailRequiredForEither: true })).toEqual({ kind: "invalid", errors: ["email_required_for_pref"] });
    expect(parseInquiryForm(f({ contactPref: "either" }))).toMatchObject({ kind: "ok" });
    expect(parseInquiryForm(f({ contactPref: "either", email: "a@example.com", contactTime: "平日 12〜15時" }), { emailRequiredForEither: true }))
      .toMatchObject({ kind: "ok", value: { contactPref: "either", email: "a@example.com", contactTime: "平日 12〜15時" } });
  });
  it("この印を付ける公開名は compare・question だけ", () => {
    expect(lpDesignAsksContactPref("baikyaku-compare")).toBe(true);
    expect(lpDesignAsksContactPref("baikyaku-question")).toBe(true);
    expect(lpDesignAsksContactPref("ittou-apartment-compare")).toBe(true);
    expect(lpDesignAsksContactPref("ittou-mansion-compare")).toBe(true);
    expect(lpDesignAsksContactPref("kubun-mansion-compare")).toBe(true);
    expect(lpDesignAsksContactPref("ittou-apartment")).toBe(false);
    expect(lpDesignAsksContactPref("kubun-mansion")).toBe(false);
    for (const s of ["baikyaku", "baikyaku-form", "baikyaku-editorial", "souzoku", "constructor"]) expect(lpDesignAsksContactPref(s)).toBe(false);
  });
});

describe("compare 案の文言(2026-11-25)", () => {
  const h = renderLpDesignPage("compare", input());
  it("冒頭の直下・ボタンの近く・フォームの直前", () => {
    expect(h).toContain("仲介と買取、両方の金額を2〜3営業日でお答えします。");
    const both = h.indexOf("両方の金額を無料で確かめる");
    const family = h.indexOf("査定書は、ご家族の話し合いの材料としてお使いいただけます。");
    expect(family).toBeGreaterThan(both);
    const call = h.indexOf("お申込みのあと、平日 10:00〜19:00に担当者から1回お電話します。03-6823-2760からおかけします。メールをご希望の方には、メールでお送りします。");
    expect(call).toBeGreaterThan(0);
    expect(call).toBeLessThan(h.indexOf('id="form"'));
    // 冒頭の節の中
    expect(h.indexOf("仲介と買取、両方の金額を2〜3営業日でお答えします。")).toBeLessThan(h.indexOf("</section>"));
  });
  it("ほかの案には出さない", () => {
    for (const d of ["base", "form", "question", "editorial"] as const) {
      const o = renderLpDesignPage(d, input());
      expect(o).not.toContain("両方の金額を2〜3営業日でお答えします");
      expect(o).not.toContain("からおかけします");
      expect(o).not.toContain("ご家族の話し合いの材料として");
    }
  });
});

describe("compare 案の冒頭: 広告の見出しに合わせる(2026-11-27)", () => {
  const h = renderLpDesignPage("compare", input());
  const hero = h.slice(h.indexOf('id="hero"'), h.indexOf("</section>", h.indexOf('id="hero"')));
  it("見出しは2行・読み上げは1文", () => {
    expect(hero).toContain('<h1 class="h1 hc" aria-label="ご所有の不動産、いくらなら売れるか">' +
      '<span class="m" aria-hidden="true"><span>ご所有の不動産、</span></span>' +
      '<span class="m" aria-hidden="true"><span>いくらなら売れるか</span></span></h1>');
    expect(h).not.toContain("不動産の売り方は、");
  });
  it("見出しの下の文・日数の一言・申込欄へのボタンの順", () => {
    const lede = hero.indexOf('<p class="lede f d3">仲介で売った場合と、当社が買い取る場合。両方の金額を、根拠と一緒にお伝えします。</p>');
    const cpq = hero.indexOf('<p class="cpq f d4">仲介と買取、両方の金額を2〜3営業日でお答えします。</p>');
    const cta = hero.indexOf('<a class="cta f d4" href="#apply"><span>無料査定を申し込む</span><span class="ar" aria-hidden="true"></span></a>');
    expect(lede).toBeGreaterThan(0);
    expect(cpq).toBeGreaterThan(lede);
    expect(cta).toBeGreaterThan(cpq);
    expect(h).toContain('id="apply"');
  });
  it("各行は途中で折り返さず、幅に合わせて文字を小さくする(compare 案だけ)", () => {
    expect(LP_DESIGN_EXTRA_CSS.compare).toContain(".hc .m>span{white-space:nowrap}");
    expect(LP_DESIGN_EXTRA_CSS.compare).toContain(".hc{font-size:clamp(22px,calc((min(100vw,560px) - 44px) / 10),46px)}");
    for (const d of ["base", "form", "question", "editorial"] as const) {
      expect(LP_DESIGN_EXTRA_CSS[d]).not.toContain(".hc");
      expect(renderLpDesignPage(d, input())).not.toContain('class="h1 hc"');
    }
  });
  it("文の固まりは上の線画の下から始める(2026-11-29・compare 案だけ)", () => {
    // 線画は上から64px・高さ min(25svh,210px)。その下に20pxあける
    expect(LP_DESIGN_COMMON_CSS).toContain(".sky{position:absolute;left:0;right:0;top:64px;height:25svh;max-height:210px;");
    expect(h).toContain('<section class="hero dark skyclear" id="hero">');
    expect(LP_DESIGN_EXTRA_CSS.compare).toContain(".hero.skyclear{padding-top:calc(64px + min(25svh,210px) + 20px)}");
    for (const d of ["base", "form", "question", "editorial"] as const) {
      expect(LP_DESIGN_EXTRA_CSS[d]).not.toContain("skyclear");
      expect(renderLpDesignPage(d, input())).not.toContain("skyclear");
    }
  });
});

describe("question 案: 相談の分岐・安心の一言・電話・ご事情の欄(2026-11-25)", () => {
  const h = renderLpDesignPage("question", input());
  const compose = new Function(`return (${QUESTION_COMPOSE_SOURCE})`)() as (k: string, p: string, c: string, n?: string, cs?: boolean) => { message: string; propertyAddress: string };
  it("質問1に「相談しながら進めたい」を足す(選ぶと分岐)", () => {
    expect(h).toContain('data-qcs="事情が複雑なので、相談しながら進めたい"');
    expect(h.match(/class="tile"/g)?.length).toBe(9);
    expect(h).toContain('w.classList.toggle("cs",cs)');
  });
  it("相談を選んだら message はその選択だけ(種類・所在地・ご事情は入れない)", () => {
    expect(compose("戸建て", "東京都", "世田谷区", "書いた", true)).toEqual({ message: "ご希望: 事情が複雑なので、相談しながら進めたい", propertyAddress: "" });
  });
  it("ご事情の欄は答えの後ろに足す・上限に収める・受け口の検証を通る", () => {
    expect(compose("戸建て", "東京都", "世田谷区", " 兄弟で共有しています\r\n急ぎません ")).toEqual({
      message: "物件の種類: 戸建て\nご事情: 兄弟で共有しています\n急ぎません", propertyAddress: "東京都世田谷区",
    });
    expect(compose("", "", "", "だけ")).toEqual({ message: "ご事情: だけ", propertyAddress: "" });
    const long = compose("マンション", "", "", "あ".repeat(2000));
    expect([...long.message].length).toBe(1000);
    const r = parseInquiryForm((k) => ({ name: "架空 太郎", phone: "090-1234-5678", consent: "yes", ...long } as Record<string, string>)[k] ?? null);
    expect(r.kind).toBe("ok");
    // NFKC で伸びる文字(「…」→「...」)を詰めても、受け口の上限を超えない
    const dots = compose("戸建て", "", "", "…".repeat(900));
    expect([...dots.message].length).toBeLessThanOrEqual(1000);
    const r2 = parseInquiryForm((k) => ({ name: "架空 太郎", phone: "090-1234-5678", consent: "yes", ...dots } as Record<string, string>)[k] ?? null);
    expect(r2.kind).toBe("ok");
    // 欄は名前を持たない(そのままは送らない)・上限つき
    expect(h).toMatch(/<textarea id="wnt" data-q-note="1" maxlength="\d+" rows="4"><\/textarea>/);
    expect(h).toContain("ご事情があればお書きください（任意）");
  });
  it("質問1・2に「連絡先を入れるまで…」、各段に電話(番号と受付時間)", () => {
    expect(h.match(/連絡先を入れるまで、当社からご連絡することはありません。/g)?.length).toBe(2);
    const line = 'お電話で直接ご相談: <a href="tel:0368232760">03-6823-2760</a>（平日 10:00〜19:00）';
    // 質問1・質問2・ご事情の欄のすぐ下・相談の段
    expect(h.split(line).length - 1).toBe(4);
    const note = h.indexOf('data-q-note="1"');
    expect(h.indexOf(line, note)).toBeGreaterThan(note);
    expect(h.indexOf(line, note)).toBeLessThan(h.indexOf('name="name"', note));
  });
  it("連絡先の前に査定書の見本(画像は実在・見本と明記・相談の段では出さない)", () => {
    expect(existsSync(join(process.cwd(), "public", LP_SATEI_SAMPLE.src))).toBe(true);
    const img = h.indexOf(LP_SATEI_SAMPLE.src);
    expect(img).toBeGreaterThan(-1);
    expect(h.split(LP_SATEI_SAMPLE.src).length - 1).toBe(1);
    // 質問2の後・ご事情の欄とお届け先の欄より前、相談のときは隠れる .qn-only の中
    expect(img).toBeLessThan(h.indexOf('data-q-note="1"'));
    expect(img).toBeLessThan(h.indexOf('name="name"'));
    expect(h.lastIndexOf('class="qn-only"', img)).toBeGreaterThan(h.lastIndexOf('class="stp"', img));
    expect(h).toContain("2〜3営業日で、このような査定書をお届けします。ご家族と話し合うための資料としてお使いいただけます。");
    expect(h).toContain("画像は見本です。");
  });
});

describe("スクリプトが止まっても読める・動きを減らす設定", () => {
  const css = (LP_DESIGN_COMMON_CSS + Object.values(LP_DESIGN_EXTRA_CSS).join("")).replace(/\/\*[\s\S]*?\*\//g, "");
  it("現れる前に隠す・畳むのは html.rv(スクリプトが動く印)のときだけ", () => {
    // 隠す宣言は .rv で始まる規則の中だけにある
    const rules = css.replace(/@media[^{]*\{([\s\S]*?\})\s*\}/g, "$1").match(/[^{}]+\{[^{}]*\}/g) ?? [];
    const hiding = rules.filter((r) => /opacity:(0|\.16)[;}]|translateY\((108|22)|scaleX\(0\)|scaleY\(0\)|grid-template-rows:0fr|inset\(0 100% 0 0\)|inset\(0 0 0 100%\)|translateY\(110%\)|\.stp\{display:none/.test(r));
    expect(hiding.length).toBeGreaterThan(8);
    for (const r of hiding) {
      const sel = r.slice(0, r.indexOf("{")).trim();
      // keyframes の from は対象外(CSS だけで動き、最後は見える)
      if (/^from$/.test(sel)) continue;
      // ボタンの塗り・入力欄の下線(飾り・文字は隠さない)
      if (sel === ".cta::before" || sel === ".fld::after") continue;
      expect(sel.split(",").map((s) => s.trim()).filter((s) => !s.startsWith(".rv "))).toEqual([]);
    }
  });
  it("最初に印を付け、本体が動かなければ外す", () => {
    const h = renderLpDesignPage("base", input());
    const head = h.slice(0, h.indexOf("</head>"));
    expect(head).toContain('document.documentElement.classList.add("rv")');
    expect(head).toContain('classList.remove("rv")');
    expect(h).toContain("window.__lpDesignReady=1");
  });
  it("prefers-reduced-motion で動きを止める", () => {
    expect(css).toContain("@media (prefers-reduced-motion:reduce)");
    expect(css).toContain(".say span{opacity:1!important}");
  });
});

describe("question 案: 種類・都県・市区町村を message / propertyAddress に入れる", () => {
  const compose = new Function(`return (${QUESTION_COMPOSE_SOURCE})`)() as (k: string, p: string, c: string) => { message: string; propertyAddress: string };
  it("種類は message、都県+市区町村は propertyAddress", () => {
    expect(compose("戸建て", "東京都", "世田谷区")).toEqual({ message: "物件の種類: 戸建て", propertyAddress: "東京都世田谷区" });
    expect(compose("", "千葉県", "")).toEqual({ message: "", propertyAddress: "千葉県" });
    expect(compose("土地", "", " 横浜市 ")).toEqual({ message: "物件の種類: 土地", propertyAddress: "横浜市" });
    expect(compose("マンション", "神奈川県", "神奈川県川崎市")).toEqual({ message: "物件の種類: マンション", propertyAddress: "神奈川県川崎市" });
  });
  it("ページに隠し欄があり、受け口の検証を通る", () => {
    const h = renderLpDesignPage("question", input());
    expect(h).toContain('<input type="hidden" name="message" value="">');
    expect(h).toContain('<input type="hidden" name="propertyAddress" value="">');
    expect(h).toContain('data-qk="戸建て"');
    expect(h).toContain('data-qp="埼玉県"');
    // 市区町村の欄は名前を持たない(そのままは送らない)
    expect(h).toMatch(/<input id="wct" type="text" data-q-city="1"/);
    // 都県(最長4字)とつないでも所在地の上限(200字)に収まる
    expect(h).toContain('data-q-city="1" maxlength="196"');
    // 日本語入力の変換を確定する Enter では次の質問へ進まない
    expect(h).toContain("if(e.isComposing||e.keyCode===229)return;");
    const v = compose("戸建て", "埼玉県", "さいたま市");
    const form: Record<string, string> = { name: "架空 太郎", phone: "090-1234-5678", consent: "yes", ...v };
    const r = parseInquiryForm((k) => form[k] ?? null);
    expect(r).toMatchObject({ kind: "ok", value: { message: "物件の種類: 戸建て", propertyAddress: "埼玉県さいたま市" } });
  });
});

// 2026-11-24 発注者: 査定書はこの表の形式では作らない(査定では仲介と買取の両方の金額を伝える)=金額の表と注記を外す。
describe("compare 案: 金額の表を外す", () => {
  const h = renderLpDesignPage("compare", input());
  it("表の仮の金額と注記を出さない", () => {
    expect(h).not.toContain("○,○○○万円");
    expect(h).not.toContain("体裁の見本");
    expect(h).not.toContain('class="cmp');
    expect(LP_DESIGN_EXTRA_CSS.compare).not.toContain(".cmp");
  });
  it("新しい見出し(2行)と説明文・ボタンはそのまま", () => {
    expect(h).toContain('<h2 class="h2"><span class="m"><span>迷うときは、</span></span><span class="m"><span>両方の金額を聞いてから</span></span></h2>');
    expect(h).toContain("査定では、仲介で売る場合の金額と、買取の場合の金額の両方をお伝えします。比べてから、お決めください。");
    expect(h).not.toContain("両方の金額を並べて</span>");
    expect(h).toContain("両方の金額を無料で確かめる");
  });
  it.each(["base", "form", "question", "editorial"] as const)("ほかの案(%s)には compare 案の節が入らず、表の CSS も無い", (d) => {
    const o = renderLpDesignPage(d, input());
    expect(o).not.toContain("両方の金額を聞いてから");
    expect(o).not.toContain("両方の金額を無料で確かめる");
    expect(o).not.toContain(".cmp");
    // 仲介と買取の節(今のまま)
    expect(o).toContain("どちらもご案内できます。迷うときは、両方の金額を並べてお出しします。");
  });
});

describe("form 案: 冒頭と下の2つのフォーム", () => {
  it("2つとも今の受け口に送り、id が重ならない", () => {
    const h = renderLpDesignPage("form", input());
    expect(h.match(/data-inquiry="1"/g)?.length).toBe(2);
    const ids = [...h.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

it("濃い地用のロゴを public/lp-assets/brand に置いた", () => {
  expect(existsSync(join(process.cwd(), "public/lp-assets/brand/logo-light.png"))).toBe(true);
});

// ── 公開ページの読み込み ──
const cfg = loadSaleDmPublicPageConfig as unknown as ReturnType<typeof vi.fn>;
const CFG = {
  senderName: "株式会社リガーレジャパン", senderContact: "TEL 03-6823-2760",
  trackingBaseUrl: "https://app.example.com", lpPublicEnabled: true, privacyText: null,
  google: null as { tagId: string; convLabel: string | null } | null,
};
const scenario = (over: Record<string, unknown> = {}) => ({
  id: "s1", name: "売却", autoKey: null,
  lpHeadline: "売却の見出し", lpLead: null, lpBodyText: "■A\n本文", lpFaqJson: null, media: [],
  ...over,
});
// findMany = 検索に載せる公開LPのリンク用(2026-12-07)。ここでは公開中のほかの LP なし。
const client = (row: unknown) => ({ dmScenario: { findFirst: vi.fn(async () => row), findMany: vi.fn(async () => []) } });
const noQuery = () => null;

// 2026-12-04 発注者: 一棟アパート・一棟マンション用に、compare と同じ見た目で文言と線画だけ違う LP を2つ
// 2026-12-06 発注者: 3本(一棟2本+区分マンション)を「買取」で探している人向けの構成に組み直す
const Q_QUIET = ["入居者や管理会社に知られずに相談できますか？", "はい。査定の段階で、入居者の方や管理会社へ当社から連絡することはありません。"] as const;
const Q_TENANT = ["入居者がいるままでも売れますか？", "はい、ご相談いただけます。入居中の方との賃貸借契約は、新しい持ち主に引き継がれます。"] as const;
const Q_LOAN = ["借入が残っていても売れますか？", "売却代金などで借入を返済し、担保を外せる見込みがあれば売却できます。残っている金額と価格の目安を比べて、ご説明します。"] as const;
const Q_NOT_SELL = ["相談したら、必ず売らないといけませんか？", "いいえ。持ち続けるという結論でも構いません。ご相談いただいたからといって、売却をしつこくお勧めすることはありません。"] as const;
const Q_FEE = ["査定に費用はかかりますか？", "かかりません。査定とご相談は無料です。"] as const;
const Q_SUBLEASE = ["一括借り上げ(サブリース)の契約中でも相談できますか？", "はい。契約の内容によって売り方が変わるため、契約書を一緒に確かめるところから承ります。"] as const;
/** 登録済みの6問の前に足す2問(2026-12-06 発注者)。 */
const Q_HEAD = [
  ["買取と仲介は、どう違いますか？", "買取は、当社が直接買い取る方法です。仲介は、当社が買い手を探して売る方法です。どちらが合うかは、価格を優先するか、早さや手間の少なさを優先するかで変わります。"],
  ["買取と仲介、両方の金額を聞くことはできますか？", "はい。両方の金額をお伝えしますので、比べてからお決めください。"],
  // 2026-12-06 発注者の確認済み(買取の2問の後)
  ["買取の金額は、どのくらいで分かりますか？", "お申し込みから1週間ほどでお伝えします。物件の状況によって前後することがあります。"],
] as const;
const KAITORI = {
  apartment: {
    slug: "ittou-apartment-compare", kind: "一棟アパート", hcDiv: "12.5", loan: false,
    // /lp/ittou-apartment に登録済みの6問
    faq: [Q_QUIET, Q_TENANT, ["空室が多くても売れますか？", "はい、ご相談いただけます。空室の状況を踏まえた価格の目安と、売り方の見通しをお伝えします。"], Q_LOAN, Q_NOT_SELL, Q_FEE],
  },
  mansion: {
    slug: "ittou-mansion-compare", kind: "一棟マンション", hcDiv: "13.5", loan: false,
    // /lp/ittou-mansion に登録済みの6問
    faq: [Q_QUIET, Q_TENANT, Q_LOAN, Q_SUBLEASE, Q_NOT_SELL, Q_FEE],
  },
  kubun: {
    slug: "kubun-mansion-compare", kind: "区分マンション", hcDiv: "13.5", loan: true,
    // /lp/kubun-mansion に登録済みの6問(借入の答えだけ一棟と違う)
    faq: [Q_QUIET, Q_TENANT,
      ["借入が残っていても売れますか？", "売却代金などで借入を返済し、担保を外せる見込みがあれば売却できます。売却価格が借入の残りを下回る場合は、差額のご用意が必要です。"],
      Q_SUBLEASE, Q_NOT_SELL, Q_FEE],
  },
} as const;
const CALL_WITH_TEL = "お申し込みのあと、平日 10:00〜19:00に担当者から1回お電話します。03-6823-2760からおかけします。メールをご希望の方には、メールでご連絡します。しつこい電話はしません。";
const CALL_NO_TEL = "お申し込みのあと、担当者から1回お電話します。メールをご希望の方には、メールでご連絡します。しつこい電話はしません。";

describe.each(["apartment", "mansion", "kubun"] as const)("買取の compare(%s)", (v) => {
  const spec = KAITORI[v];
  const kInput = (pubOver: Partial<NonNullable<LpRenderInput["public"]>> = {}, over: Partial<LpRenderInput> = {}) =>
    input({ form: { action: `/lp/${spec.slug}/inquiry`, privacyText: PRIVACY, disabled: false }, ...over }, pubOver);
  const html = renderLpDesignPage("compare", kInput(), v);
  const got = texts(html);
  const base = renderLpDesignPage("compare", input());
  const hero = html.slice(html.indexOf('id="hero"'), html.indexOf("</section>", html.indexOf('id="hero"')));
  const inOrder = (h: string, parts: string[]) => {
    const at = parts.map((s) => h.indexOf(s));
    expect(at.every((i) => i >= 0), JSON.stringify(parts.filter((_, i) => at[i] < 0))).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  };

  it("compare の見た目・動き(compare の CSS の後ろに買取の CSS を足すだけ・同じ動きのスクリプト・同じ印)", () => {
    expect(html).toContain('data-lp-design="compare"');
    expect(html).toContain(`<style>${LP_DESIGN_COMMON_CSS}\n${LP_DESIGN_EXTRA_CSS.compare}\n${LP_COMPARE_KAITORI_CSS}</style>`);
    const scripts = (h: string) => [...h.matchAll(/<script>[\s\S]*?<\/script>/g)].map((m) => m[0]);
    expect(scripts(html)).toEqual(scripts(base));
  });

  it("冒頭: 小見出し・2行の見出し(読み上げは1文)・文・一言・ボタン・ボタンのすぐ下の電話の一言", () => {
    const kicker = `${spec.kind}の買取・売却`;
    const h1 = [`${spec.kind}、買取なら`, "いくらになるか"];
    expect(got).toContain(kicker);
    expect(html).toContain(`aria-label="${h1.join("")}"`);
    inOrder(hero, [
      `<p class="kicker f">${kicker}</p>`, `<span>${h1[0]}</span>`, `<span>${h1[1]}</span>`,
      "当社が直接買い取る場合の金額と、仲介で売った場合の金額。両方を、根拠と一緒にお伝えします。",
      `<p class="cpq f d4">入居者がいるまま、そのままの状態で<span class="nb">買い取ります。</span></p>`,
      '<a class="cta f d4" href="#apply"><span>無料査定を申し込む</span>',
      `お申し込み後のお電話は、担当者から1回です。<span class="nb">しつこい電話はしません。</span>`,
    ]);
    // ボタンと電話の一言のあいだに、ほかの文を挟まない
    const cta = hero.indexOf('<a class="cta f d4"');
    expect(hero.slice(hero.indexOf("</a>", cta) + 4).startsWith('<p class="note cpnote f d4">')).toBe(true);
    // 見出しは途中で折り返さず、長い1行目に合わせて文字を小さくする(320px で1字だけ次の行に残らない)
    expect(hero).toContain(`<h1 class="h1 hc" style="font-size:clamp(20px,calc((min(100vw,560px) - 44px) / ${spec.hcDiv}),46px)"`);
  });

  it("線画は家の線画ではない・線の組は同じ・区分は一棟マンションと違う絵", () => {
    const skyOf = (h: string) => h.slice(h.indexOf('<div class="sky"'), h.indexOf('<div class="veil">'));
    const sky = skyOf(html);
    expect(sky).not.toBe(skyOf(base));
    expect(sky).not.toContain("M34 262 V176 L92 128 L150 176 V262");
    for (const c of ["s1", "s2", "s3", "s4 thin", "s5", "s6 thin"]) expect(sky).toContain(`class="${c}"`);
    expect(sky).toContain('preserveAspectRatio="xMidYMax meet"');
    if (v === "kubun") expect(sky).not.toBe(skyOf(renderLpDesignPage("compare", input(), "mansion")));
  });

  it("節の並び: 冒頭 → 2枚 → 両方の金額 → どちらが合うか → 連絡しません(→ 区分は借入)→ 約束 → 五つの段階 → FAQ → 申込・事例は出さない", () => {
    inOrder(html, [
      'id="hero"', "<h3>買取で売る</h3>", "迷うときは、", "買取と仲介、", "入居者や管理会社へ、",
      ...(spec.loan ? ["借入が残っている"] : []),
      'id="say"', "お引き渡しまで、", "よくあるご質問", 'id="apply"',
    ]);
    expect(html.includes("部屋もご相談ください")).toBe(spec.loan);
    expect(html).not.toContain('class="cases"');
    expect(html).not.toContain("これまでの");
    // 売り方の4枚の節は「どちらが合うか」に置き換えた
    expect(html).not.toContain('id="ways"');
    expect(html).not.toContain("答えではありません");
    expect(got).toContain("査定の段階で、入居者の方や管理会社へ当社から連絡することはありません。まだ売ると決めていない段階でも、安心してご相談ください。");
  });

  it("2枚は買取 → 仲介の順・先の買取を目立つ地(a)に・文は 12-04 の版のまま", () => {
    expect(html.match(/<div class="pane [ab] wipe/g)).toHaveLength(2);
    expect(html.indexOf("<h3>買取で売る</h3>")).toBeLessThan(html.indexOf("<h3>仲介で売る</h3>"));
    expect(html).toMatch(/<div class="pane a wipe"><small>早く確実に売りたい方<\/small><h3>買取で売る<\/h3>/);
    expect(html).toMatch(/<div class="pane b wipe r"><small>価格を重視したい方<\/small><h3>仲介で売る<\/h3>/);
    expect(got.some((t) => t.includes("入居者がいるままで買い取ります。"))).toBe(true);
    // 2026-12-06 発注者の確認済み: 買取の札に2行(仲介の札には出さない)
    const paneA = html.slice(html.indexOf('<div class="pane a wipe">'), html.indexOf('<div class="pane b wipe r">'));
    expect(paneA).toContain("<p>当社が直接買い取るため、仲介手数料はかかりません。</p>");
    expect(paneA).toContain("<p>室内や建物を直さず、そのままの状態で買い取ります。</p>");
    const paneB = html.slice(html.indexOf('<div class="pane b wipe r">'));
    expect(paneB.slice(0, paneB.indexOf("</div>"))).not.toContain("仲介手数料");
  });

  it("両方の金額: 表は置かない・ボタンはある・買取の金額は1週間ほどの一文(仲介の日数は書かない)", () => {
    expect(html).not.toMatch(/<table\b/);
    expect(got).toContain("両方の金額を無料で確かめる");
    expect(got).toContain("査定では、仲介で売る場合の金額と、買取の場合の金額の両方をお伝えします。比べてから、お決めください。");
    const both = html.slice(html.indexOf("両方の金額を聞いてから"), html.indexOf("両方の金額を無料で確かめる"));
    expect(both).toContain(`買取の金額は、お申し込みから1週間ほどで<span class="nb">お伝えします。</span>`);
  });

  it("書くこと: 仲介手数料はかかりません・そのままの状態で買い取ります・1週間ほど(2026-12-06 発注者の確認済み)", () => {
    for (const w of ["仲介手数料はかかりません", "そのままの状態で", "1週間ほど"]) expect(texts(html).join("").includes(w), w).toBe(true);
  });

  it("どちらが合うか: 買取の4つ・仲介の2つ・結びの一文", () => {
    const fits = html.slice(html.indexOf('<div class="fits"'), html.indexOf("</section>", html.indexOf('<div class="fits"')));
    const plain = (s: string) => s.replace(/<[^>]+>/g, "");
    expect([...fits.matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1])).toEqual(["買取が向いている方", "仲介が向いている方"]);
    const lists = [...fits.matchAll(/<ul>([\s\S]*?)<\/ul>/g)].map((m) => [...m[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((l) => plain(l[1])));
    expect(lists).toEqual([
      ["早く現金にしたい", "買い手を探す手間や内見の対応を減らしたい", "売り出していることを周りに知られたくない", "売るときの費用を抑えたい"],
      ["時間がかかっても、価格を優先したい", "広く買い手を探したい"],
    ]);
    expect(got).toContain("迷うときは、両方の金額を聞いてからお決めください。");
  });

  it.runIf(spec.loan)("区分だけ: 借入が残っている部屋の節", () => {
    expect(got).toContain("売却価格が借入の残りを下回る場合は、差額をご用意いただく必要があります。残っている金額と価格の目安を比べて、売る時期も含めてご説明します。");
  });

  it("約束の一文はそのまま・五つの段階の最後に買取の一文・日数は書かない", () => {
    const say = base.match(/<p class="say"[\s\S]*?<\/p>/)![0];
    expect(html).toContain(say);
    expect(got).toContain("ご相談からお引き渡しまで、3〜6か月ほどが目安です。途中でやめても構いません。");
    expect(html.match(/<div class="step">/g)).toHaveLength(5);
    expect(got).toContain("机上の査定、または現地を確認したうえで、査定書をお届けします。");
    const end = `当社が買い取る場合は、買い手を探す期間が<span class="nb">ありません。</span>`;
    expect(html.indexOf(end)).toBeGreaterThan(html.lastIndexOf('<div class="step">'));
    expect(html.indexOf(end)).toBeLessThan(html.indexOf("よくあるご質問"));
  });

  it("FAQ は新しい3問が先・残り6問は登録済みと同じ文・同じ並び(計9問)", () => {
    const faq = html.slice(html.indexOf('id="faq"'));
    const qs = [...faq.matchAll(/<button type="button" aria-expanded="(?:true|false)">([^<]+)<span/g)].map((m) => m[1]);
    const as = [...faq.matchAll(/<div class="a"><div><p>([^<]+)<\/p>/g)].map((m) => m[1]);
    const want = [...Q_HEAD, ...spec.faq];
    expect(qs).toHaveLength(9);
    expect(qs).toEqual(want.map(([q]) => q));
    expect(as).toEqual(want.map(([, a]) => a));
  });

  it("フォームの直前: 番号と受付時間があれば1文にまとめる・無ければ指定の一文(どちらも1回だけ)", () => {
    const beforeForm = (h: string) => `<body>${h.slice(h.indexOf('id="apply"'), h.indexOf('id="form"'))}`;
    const withTel = beforeForm(html);
    expect(texts(withTel)).toContain(CALL_WITH_TEL);
    expect(withTel.match(/担当者から1回お電話します/g)).toHaveLength(1);
    // もとの compare の一文(お申込み・お送りします)は出さない
    expect(html).not.toContain("メールでお送りします");
    const noTel = renderLpDesignPage("compare", kInput({}, { company: { name: "株式会社リガーレジャパン", contact: "", phone: null } }), v);
    expect(texts(beforeForm(noTel))).toContain(CALL_NO_TEL);
    expect(beforeForm(noTel).match(/担当者から1回お電話します/g)).toHaveLength(1);
    expect(noTel).not.toContain("からおかけします");
  });

  it("書かない言葉(仲介の査定の日数・最短・決済までの期間・A〜C 以外の条件の言い切り・高価買取・実績・リースバック・古い家)を含まない", () => {
    for (const w of [
      "2〜3営業日", "営業日", "最短", "代金のお支払いまで", "高価買取", "高く買い取ります", "契約不適合責任",
      "実績", "リースバック", "古い家", "古くなった", "荷物が残ったまま", "住宅ローン", "お住まい",
    ]) {
      expect(html.includes(w), w).toBe(false);
    }
  });

  it("フォーム: 今の受け口・欄・連絡方法と時間帯・同意(必須)・ボット除け・広告の印の隠し欄", () => {
    const h = renderLpDesignPage("compare", kInput({ adParams: { ...NO_AD, utmSource: "google", gclid: "G1" } }), v);
    expect(h).toContain(`action="/lp/${spec.slug}/inquiry"`);
    expect(h).toContain('data-either-email="1"');
    for (const s of ['name="name"', 'name="phone"', 'name="contactPref"', 'name="email"', 'name="contactTime"', 'name="hp_extra_note"']) expect(h).toContain(s);
    expect(h).toMatch(/<input type="checkbox" name="consent" value="yes" required>/);
    expect(h).toContain('<input type="hidden" name="utm_source" value="google">');
    expect(h).toContain('<input type="hidden" name="gclid" value="G1">');
    expect(h).toContain(PRIVACY);
    expect(h).toContain("lp:inquiry-done");
  });
});

it("買取の版の文言・CSS は、もとの compare とほかの案には出さない", () => {
  for (const d of LP_DESIGN_KEYS) {
    const h = renderLpDesignPage(d, input());
    // 「区分」は question 案の選択肢(1室・区分)にもともとあるので、版の言葉で見る
    for (const w of ["一棟", "区分マンション", "入居者", "買取なら", "どちらが合うか", "買い手を探す期間", "仲介手数料はかかりません", "そのままの状態で", "買取の金額は、", ".fits{", "bothx"]) expect(h.includes(w), `${d}:${w}`).toBe(false);
  }
  // compare 以外の見た目に版を渡しても変わらない
  expect(renderLpDesignPage("base", input(), "apartment")).toBe(renderLpDesignPage("base", input()));
  expect(renderLpDesignPage("question", input(), "kubun")).toBe(renderLpDesignPage("question", input()));
});

// 2026-12-14: 営業よけで、送信ボタンの直前のお断り文と送信スクリプト(reCAPTCHA の券を取る部分)の分だけ変わった
// (キーなしの出力を main と比べ、違いはこの2つだけと確かめてからハッシュを更新)。
// 2026-12-20: 広告のクリックIDをタブの中に覚えるスクリプト(<script data-lp-click-ids>)が1つ増えた
// (それを取り除いた出力が前のハッシュ fa164932… と一致すると確かめてから更新)。
// 2026-12-24: そのスクリプトが utm も覚えるようになった(スクリプトを前の版に戻した出力が前のハッシュ e028f1fd… と一致すると確かめてから更新)。
// 2026-12-24(2): そのスクリプトが「同じタブで最初に来た広告」を残すようになった(スクリプトを前の版に戻した出力が前のハッシュ 579b27ef… と一致すると確かめてから更新)。
it("もとの compare(/lp/baikyaku-compare)の出力は変えない(main の出力のハッシュ)", () => {
  const sha = (h: string) => createHash("sha256").update(h).digest("hex");
  expect(sha(noMarket(renderLpDesignPage("compare", input())))).toBe("416a370067578bfa276578cf236b64240115f5f8e2e3751d5b64b939665db155");
});

describe("loadPublicLpPage と見た目の対応表", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cfg.mockResolvedValue({ ...CFG });
  });
  it.each(Object.entries(LP_DESIGN_BY_SLUG))("対応表にある公開名 %s は新しい見た目(%s)", async (slug, design) => {
    const r = await loadPublicLpPage(client(scenario()) as never, slug, noQuery);
    expect(r.kind).toBe("page");
    if (r.kind !== "page") return;
    expect(r.html).toContain(`data-lp-design="${design}"`);
    expect(r.html).toContain(`action="/lp/${slug}/inquiry"`);
    expect(r.headers["Content-Security-Policy"]).toBe(LP_PAGE_HEADERS["Content-Security-Policy"]);
  });
  it.each(Object.entries(LP_COMPARE_VARIANT_BY_SLUG))("買取の版の公開名 %s は文言の版(%s)を渡す", async (slug, v) => {
    const r = await loadPublicLpPage(client(scenario()) as never, slug, noQuery);
    const kicker = { apartment: "一棟アパートの買取・売却", mansion: "一棟マンションの買取・売却", kubun: "区分マンションの買取・売却" }[v];
    expect(r.kind === "page" && r.html.includes(kicker)).toBe(true);
  });
  it("大文字の公開名も正規化してから引く", async () => {
    const r = await loadPublicLpPage(client(scenario()) as never, "BAIKYAKU-Compare", noQuery);
    expect(r.kind === "page" && r.html.includes('data-lp-design="compare"')).toBe(true);
  });
  it("対応表に無い公開名は今までの見た目", async () => {
    const r = await loadPublicLpPage(client(scenario()) as never, "souzoku", noQuery);
    expect(r.kind).toBe("page");
    if (r.kind !== "page") return;
    expect(r.html).not.toContain("data-lp-design");
    expect(r.html).toContain("売却の見出し");
  });
  it("公開ゲートが閉じていれば none(新しい見た目でも)", async () => {
    cfg.mockResolvedValue({ ...CFG, lpPublicEnabled: false });
    const c = client(scenario());
    expect(await loadPublicLpPage(c as never, "baikyaku", noQuery)).toEqual({ kind: "none" });
    expect(c.dmScenario.findFirst).not.toHaveBeenCalled();
  });
  it("「使う」でない・削除済み(行が見つからない)なら none", async () => {
    const c = client(null);
    expect(await loadPublicLpPage(c as never, "baikyaku-form", noQuery)).toEqual({ kind: "none" });
    expect(c.dmScenario.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { publicSlug: "baikyaku-form", deletedAt: null, active: true } }));
  });
  it("文章が無ければ none(中身の有無を漏らさない)", async () => {
    expect(await loadPublicLpPage(client(scenario({ lpBodyText: "  " })) as never, "baikyaku-question", noQuery)).toEqual({ kind: "none" });
    expect(await loadPublicLpPage(client(scenario({ lpHeadline: null })) as never, "baikyaku-editorial", noQuery)).toEqual({ kind: "none" });
  });
});
