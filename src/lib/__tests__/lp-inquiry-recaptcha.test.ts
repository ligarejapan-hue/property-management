import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import vm from "node:vm";

vi.mock("next/server", () => ({ NextResponse: Response }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  default: { dmScenario: { findFirst: vi.fn(), findMany: vi.fn(async () => []) } },
}));
vi.mock("@/lib/sale-dm-letter/lp-public-record", () => ({ recordPublicInquiry: vi.fn() }));
vi.mock("@/lib/sale-dm-letter/inquiry-notify", () => ({ startInquiryNotify: vi.fn() }));
vi.mock("@/lib/sale-dm-letter/inquiry-auto-reply", () => ({ startInquiryAutoReply: vi.fn() }));
vi.mock("@/lib/sale-dm-letter/config-store", () => ({ loadSaleDmPublicPageConfig: vi.fn() }));

import { GET } from "@/app/lp/[slug]/route";
import { POST } from "@/app/lp/[slug]/inquiry/route";
import { recordPublicInquiry } from "@/lib/sale-dm-letter/lp-public-record";
import { startInquiryNotify } from "@/lib/sale-dm-letter/inquiry-notify";
import { startInquiryAutoReply } from "@/lib/sale-dm-letter/inquiry-auto-reply";
import { writeAuditLog } from "@/lib/audit";
import prisma from "@/lib/prisma";
import { loadSaleDmPublicPageConfig } from "@/lib/sale-dm-letter/config-store";
import { HONEYPOT_FIELD } from "@/lib/sale-dm-letter/inquiry-input";
import {
  judgeLpRecaptchaResponse, lpInquiryReviewOf, readLpRecaptchaKeys, verifyLpRecaptcha, LP_RECAPTCHA_VERIFY_URL,
} from "@/lib/sale-dm-letter/lp-recaptcha";
import {
  formatLpRecaptchaScore, lpRecaptchaUnverifiedLabel, lpSpamReasonLabel, LP_SALES_NOTICE_TEXT,
} from "@/lib/sale-dm-letter/lp-recaptcha-shared";
import { LP_DESIGN_BY_SLUG, renderLpDesignPage, LP_DESIGN_KEYS } from "@/lib/sale-dm-letter/lp-design-pages";
import { INQUIRY_SUBMIT_ALL_FORMS_SCRIPT, renderLpPage } from "@/lib/sale-dm-letter/lp-page";
import type { LpRenderInput } from "@/lib/sale-dm-letter/lp-render-input";
import { buildInquiryNotifyMail } from "@/lib/sale-dm-letter/inquiry-notify-mail";
import { nextLpReviewData } from "@/lib/sale-dm-letter/lp-review-mark";

// 2026-12-14 発注者「LP の問い合わせフォームに営業よけを足す」(HP の査定フォーム 1.0.5 と同じ扱い)

const SITE_KEY = "6LcTESTSITEKEY0123456789abcdefABCDEF_-xy";
const SECRET = "test-recaptcha-secret-local";
const rec = recordPublicInquiry as unknown as ReturnType<typeof vi.fn>;
const notify = startInquiryNotify as unknown as ReturnType<typeof vi.fn>;
const autoReply = startInquiryAutoReply as unknown as ReturnType<typeof vi.fn>;
const audit = writeAuditLog as unknown as ReturnType<typeof vi.fn>;
const findFirst = (prisma as unknown as { dmScenario: { findFirst: ReturnType<typeof vi.fn> } }).dmScenario.findFirst;
const loadCfg = loadSaleDmPublicPageConfig as unknown as ReturnType<typeof vi.fn>;

const CFG = {
  senderName: "株式会社リガーレ", senderContact: "TEL 03-1234-5678", trackingBaseUrl: "https://app.example.com",
  lpPublicEnabled: true, privacyText: null, google: null,
};
const SCENARIO = { id: "s1", name: "売却", autoKey: null, lpHeadline: "見出し", lpLead: null, lpBodyText: "■A\n本文", lpFaqJson: null, media: [] };
const VALID = { name: "山田太郎", phone: "090-1234-5678", consent: "yes", lp_js: "1" };
const TOKEN = "tok_ABCdef-123_xyz";

let seq = 0;
function ip() {
  seq += 1;
  return `10.77.${Math.floor(seq / 250)}.${seq % 250}`;
}
function post(fields: Record<string, string>, slug = "souzoku", json = true) {
  const req = new Request(`http://localhost:3000/lp/${slug}/inquiry`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      host: "app.ligarejapan.com",
      origin: "https://app.ligarejapan.com",
      "x-forwarded-for": ip(),
      ...(json ? { accept: "application/json" } : {}),
    },
    body: new URLSearchParams(fields).toString(),
  });
  return POST(req as never, { params: Promise.resolve({ slug }) });
}
function get(slug: string) {
  const req = new Request(`http://localhost:3000/lp/${slug}`, { headers: { host: "app.ligarejapan.com", "x-forwarded-for": ip() } });
  return GET(req as never, { params: Promise.resolve({ slug }) });
}
/** Google の返事を返す偽の fetch(呼ばれた中身を残す)。 */
function googleReplies(body: unknown, opts: { ok?: boolean; throws?: boolean } = {}) {
  const fn = vi.fn(async (_url: string, _init: { body: string; signal: AbortSignal }) => {
    if (opts.throws) throw new Error("network down");
    return { ok: opts.ok ?? true, json: async () => body };
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
const reviewArg = () => (rec.mock.calls[0] as unknown[])[5] as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("RECAPTCHA_SITE_KEY", SITE_KEY);
  vi.stubEnv("RECAPTCHA_SECRET_KEY", SECRET);
  loadCfg.mockResolvedValue({ ...CFG });
  findFirst.mockImplementation(async ({ where }: { where: { publicSlug: string } }) =>
    (where.publicSlug === "souzoku" || where.publicSlug in LP_DESIGN_BY_SLUG ? { ...SCENARIO } : null));
  rec.mockResolvedValue({ kind: "recorded", inquiryId: "inq1" });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Google の返事の判定(純関数)", () => {
  const ok = (score: unknown, action: unknown = "lp_inquiry") => judgeLpRecaptchaResponse({ success: true, action, score });
  it("0.5 未満は low・0.5 ちょうどと以上は ok", () => {
    expect(ok(0.1)).toEqual({ state: "low", score: 0.1 });
    expect(ok(0.49)).toEqual({ state: "low", score: 0.49 });
    expect(ok(0.5)).toEqual({ state: "ok", score: 0.5 });
    expect(ok(0.9)).toEqual({ state: "ok", score: 0.9 });
  });
  it("success でない・用途が違う・点数なし/範囲外は「未確認」(理由は決まった値)", () => {
    expect(judgeLpRecaptchaResponse({ success: false, "error-codes": ["invalid-input-response"] })).toEqual({ state: "unverified", reason: "google_error" });
    expect(judgeLpRecaptchaResponse(null)).toEqual({ state: "unverified", reason: "google_error" });
    expect(ok(0.9, "homepage")).toEqual({ state: "unverified", reason: "wrong_action" });
    expect(ok(undefined)).toEqual({ state: "unverified", reason: "no_score" });
    expect(ok("0.9")).toEqual({ state: "unverified", reason: "no_score" });
    expect(ok(1.5)).toEqual({ state: "unverified", reason: "no_score" });
  });
  it("保存する値: low=要確認(理由 recaptcha_low・点数)・ok=通常(点数)・未確認=通常(印と理由・点数なし)", () => {
    expect(lpInquiryReviewOf({ state: "low", score: 0.1 })).toEqual({ spamSuspect: true, spamReason: "recaptcha_low", recaptchaScore: 0.1, recaptchaUnverified: null });
    expect(lpInquiryReviewOf({ state: "ok", score: 0.5 })).toEqual({ spamSuspect: false, spamReason: null, recaptchaScore: 0.5, recaptchaUnverified: null });
    expect(lpInquiryReviewOf({ state: "unverified", reason: "network" })).toEqual({ spamSuspect: false, spamReason: null, recaptchaScore: null, recaptchaUnverified: "network" });
  });
  it("表示の文: HP と同じ「reCAPTCHAの点数が低い（0.x）」・未確認の理由・知らない値は生の文字を出さない", () => {
    expect(lpSpamReasonLabel("recaptcha_low", 0.1)).toBe("reCAPTCHAの点数が低い（0.1）");
    expect(lpSpamReasonLabel("recaptcha_low", 0.35)).toBe("reCAPTCHAの点数が低い（0.35）");
    expect(lpSpamReasonLabel("manual", null)).toBe("手で要確認にした");
    expect(lpSpamReasonLabel("<b>x</b>", null)).toBe("理由不明");
    expect(formatLpRecaptchaScore(0.5)).toBe("0.5");
    expect(formatLpRecaptchaScore(1)).toBe("1");
    expect(lpRecaptchaUnverifiedLabel("network")).toBe("通信エラー");
    expect(lpRecaptchaUnverifiedLabel("no_token")).toBe("券なし");
    expect(lpRecaptchaUnverifiedLabel("no_key")).toBe("キーが設定されていない");
    expect(lpRecaptchaUnverifiedLabel("evil")).toBe("理由不明");
  });
});

describe("キーと Google への問い合わせ", () => {
  it("キーは両方そろって形が合うときだけ使う", () => {
    expect(readLpRecaptchaKeys({ RECAPTCHA_SITE_KEY: SITE_KEY, RECAPTCHA_SECRET_KEY: SECRET })).toEqual({ siteKey: SITE_KEY, secret: SECRET });
    expect(readLpRecaptchaKeys({ RECAPTCHA_SITE_KEY: SITE_KEY })).toBeNull();
    expect(readLpRecaptchaKeys({ RECAPTCHA_SECRET_KEY: SECRET })).toBeNull();
    expect(readLpRecaptchaKeys({ RECAPTCHA_SITE_KEY: `${SITE_KEY}"><script>`, RECAPTCHA_SECRET_KEY: SECRET })).toBeNull();
    expect(readLpRecaptchaKeys({ RECAPTCHA_SITE_KEY: "  ", RECAPTCHA_SECRET_KEY: " " })).toBeNull();
  });
  it("secret と response だけを送る(IP は送らない)・5秒で打ち切る印(signal)を付ける", async () => {
    const f = googleReplies({ success: true, action: "lp_inquiry", score: 0.9 });
    const r = await verifyLpRecaptcha({ token: TOKEN, keys: { siteKey: SITE_KEY, secret: SECRET } });
    expect(r).toEqual({ state: "ok", score: 0.9 });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(LP_RECAPTCHA_VERIFY_URL);
    expect([...new URLSearchParams(init.body).keys()].sort()).toEqual(["response", "secret"]);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it("キーなし・券なし・券の形が違う=Google に問い合わせない", async () => {
    const f = googleReplies({});
    expect(await verifyLpRecaptcha({ token: TOKEN, keys: null })).toEqual({ state: "unverified", reason: "no_key" });
    expect(await verifyLpRecaptcha({ token: "  ", keys: { siteKey: SITE_KEY, secret: SECRET } })).toEqual({ state: "unverified", reason: "no_token" });
    expect(await verifyLpRecaptcha({ token: "a b<c>", keys: { siteKey: SITE_KEY, secret: SECRET } })).toEqual({ state: "unverified", reason: "bad_token" });
    expect(await verifyLpRecaptcha({ token: "a".repeat(4001), keys: { siteKey: SITE_KEY, secret: SECRET } })).toEqual({ state: "unverified", reason: "bad_token" });
    expect(f).not.toHaveBeenCalled();
  });
  it("通信エラー・HTTP エラー・返事が JSON でない=通信エラー(投げない)", async () => {
    const keys = { siteKey: SITE_KEY, secret: SECRET };
    googleReplies({}, { throws: true });
    expect(await verifyLpRecaptcha({ token: TOKEN, keys })).toEqual({ state: "unverified", reason: "network" });
    googleReplies({}, { ok: false });
    expect(await verifyLpRecaptcha({ token: TOKEN, keys })).toEqual({ state: "unverified", reason: "network" });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => { throw new SyntaxError("bad"); } })));
    expect(await verifyLpRecaptcha({ token: TOKEN, keys })).toEqual({ state: "unverified", reason: "network" });
  });
  it("時間切れ(5秒)は通信エラー", async () => {
    vi.stubGlobal("fetch", vi.fn((_u: string, init: { signal: AbortSignal }) => new Promise((_res, rej) => {
      init.signal.addEventListener("abort", () => rej(new DOMException("timeout", "TimeoutError")));
    })));
    const r = await verifyLpRecaptcha({ token: TOKEN, keys: { siteKey: SITE_KEY, secret: SECRET }, timeoutMs: 20 });
    expect(r).toEqual({ state: "unverified", reason: "network" });
  });
});

describe("受け口(/lp/<公開名>/inquiry)の判定", () => {
  it("普通の送信(0.9): 通常で記録・通知と受付メールを起動・完了の合図あり(silent なし)", async () => {
    googleReplies({ success: true, action: "lp_inquiry", score: 0.9 });
    const res = await post({ ...VALID, lp_rc: TOKEN });
    expect(await res.json()).toEqual({ result: "done" });
    expect(reviewArg()).toEqual({ spamSuspect: false, spamReason: null, recaptchaScore: 0.9, recaptchaUnverified: null });
    expect(notify).toHaveBeenCalledWith("inq1");
    expect(autoReply).toHaveBeenCalledWith("inq1");
  });
  it("点数 0.1: 要確認で記録(理由・点数)・通知は出す・受付メールは送らない・完了の合図なし(silent=成果に数えない)", async () => {
    googleReplies({ success: true, action: "lp_inquiry", score: 0.1 });
    const res = await post({ ...VALID, lp_rc: TOKEN });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: "done", silent: true });
    expect(reviewArg()).toEqual({ spamSuspect: true, spamReason: "recaptcha_low", recaptchaScore: 0.1, recaptchaUnverified: null });
    expect(notify).toHaveBeenCalledWith("inq1");
    expect(autoReply).not.toHaveBeenCalled();
    const submit = audit.mock.calls.map((c) => c[0]).find((a) => a.action === "lp_public_inquiry_submit");
    expect(submit.detail).toEqual({ slug: "souzoku", at: expect.any(String), recaptcha: "low", adChannel: expect.any(String) });
  });
  it("点数 0.5 ちょうど: 今までどおり(通常・受付メールあり・合図あり)", async () => {
    googleReplies({ success: true, action: "lp_inquiry", score: 0.5 });
    expect(await (await post({ ...VALID, lp_rc: TOKEN })).json()).toEqual({ result: "done" });
    expect(reviewArg()).toMatchObject({ spamSuspect: false, recaptchaScore: 0.5 });
    expect(autoReply).toHaveBeenCalled();
  });
  it("JS なしの普通の送信(画面の完了ページ)でも、要確認は同じ完了ページ(タグなし=成果に数えない)", async () => {
    googleReplies({ success: true, action: "lp_inquiry", score: 0.1 });
    const res = await post({ ...VALID, lp_rc: TOKEN }, "souzoku", false);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain("お申し込みを受け付けました");
    expect(html).not.toContain("gtag");
  });
  it.each([
    ["通信エラー", () => googleReplies({}, { throws: true }), { ...VALID, lp_rc: TOKEN }, "network"],
    ["券なし", () => googleReplies({ success: true, action: "lp_inquiry", score: 0.9 }), { ...VALID }, "no_token"],
    ["Google の判定エラー", () => googleReplies({ success: false }), { ...VALID, lp_rc: TOKEN }, "google_error"],
  ] as const)("確認できない(%s): 通常の扱い+未確認の印と理由", async (_n, setup, fields, reason) => {
    setup();
    expect(await (await post(fields)).json()).toEqual({ result: "done" });
    expect(reviewArg()).toEqual({ spamSuspect: false, spamReason: null, recaptchaScore: null, recaptchaUnverified: reason });
    expect(autoReply).toHaveBeenCalled();
  });
  it("キーなし: Google に問い合わせず、通常の扱い+「キーなし」の印(今までどおり受け付ける)", async () => {
    vi.stubEnv("RECAPTCHA_SITE_KEY", "");
    vi.stubEnv("RECAPTCHA_SECRET_KEY", "");
    const f = googleReplies({});
    expect(await (await post({ ...VALID, lp_rc: TOKEN })).json()).toEqual({ result: "done" });
    expect(f).not.toHaveBeenCalled();
    expect(reviewArg()).toMatchObject({ spamSuspect: false, recaptchaUnverified: "no_key" });
    expect(autoReply).toHaveBeenCalled();
  });
  it("隠し欄に入力: 今までどおり記録しない・silent(Google にも問い合わせない)", async () => {
    const f = googleReplies({ success: true, action: "lp_inquiry", score: 0.9 });
    expect(await (await post({ ...VALID, [HONEYPOT_FIELD]: "buy now", lp_rc: TOKEN })).json()).toEqual({ result: "done", silent: true });
    expect(rec).not.toHaveBeenCalled();
    expect(f).not.toHaveBeenCalled();
  });
  it("入力の不備(422)は Google に問い合わせない(無料枠を使わない)", async () => {
    const f = googleReplies({ success: true, action: "lp_inquiry", score: 0.9 });
    const res = await post({ name: "", phone: "", lp_rc: TOKEN });
    expect(res.status).toBe(422);
    expect(f).not.toHaveBeenCalled();
  });
  it("券・秘密キー・点数・Google の返事は監査に書かない", async () => {
    googleReplies({ success: true, action: "lp_inquiry", score: 0.1, hostname: "app.ligarejapan.com" });
    await post({ ...VALID, lp_rc: TOKEN });
    const all = JSON.stringify(audit.mock.calls);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(SECRET);
    // 時刻(例 "…:10.123Z")に "0.1" がたまたま入ると落ちていたので、時刻を除いてから点数を探す。
    const withoutTimes = all.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>");
    expect(withoutTimes).not.toContain("0.1");
    expect(all).not.toContain("hostname");
  });
});

// ── 画面(公開ページ) ──
const NO_AD = { utmSource: null, utmMedium: null, utmCampaign: null, utmTerm: null, utmContent: null, gclid: null };
const input = (mode: "public" | "live" | "preview", siteKey: string | null): LpRenderInput => ({
  mode, headline: "見出し", lead: null, intro: [], sections: [], faq: [], hero: null,
  company: { name: "株式会社リガーレジャパン", contact: "TEL 03-6823-2760", phone: "0368232760" },
  unsubscribeUrl: null, phoneTapToken: null,
  form: { action: "/lp/baikyaku/inquiry", privacyText: "個人情報の扱い", disabled: false },
  public: mode === "public" ? { adParams: NO_AD, safeQuery: "", google: null, og: { url: "https://app.example.com/lp/baikyaku", imageUrl: null }, recaptchaSiteKey: siteKey } : null,
  tagline: "",
} as LpRenderInput);
const PAGES: Array<[string, (i: LpRenderInput) => string]> = [
  ["今までの見た目", (i) => renderLpPage(i)],
  ...LP_DESIGN_KEYS.map((d) => [`デザイン案 ${d}`, (i: LpRenderInput) => renderLpDesignPage(d, i)] as [string, (i: LpRenderInput) => string]),
  ...(["apartment", "mansion", "kubun"] as const).map((v) => [`compare 買取の版 ${v}`, (i: LpRenderInput) => renderLpDesignPage("compare", i, v)] as [string, (i: LpRenderInput) => string]),
];
const count = (h: string, s: string) => h.split(s).length - 1;
const CREDIT = "このサイトはreCAPTCHAで保護されており、Googleの";

describe.each(PAGES)("画面: %s", (_name, render) => {
  it("キーあり: お断り文が全部の送信ボタンの直前・全フォームに券を取る印・読み込み1回・マークを隠す・規約の一文1回", () => {
    const h = render(input("public", SITE_KEY));
    const buttons = h.match(/<button[^>]*type="submit"[^>]*>|<button class="cta" type="submit"[^>]*>/g) ?? [];
    expect(buttons.length).toBeGreaterThan(0);
    // 送信ボタンの直前(間にほかの要素を挟まない)にお断り文
    const before = h.match(/お断りしております。<\/p>(<button[^>]*type="submit")/g) ?? [];
    expect(before.length).toBe(buttons.length);
    expect(count(h, LP_SALES_NOTICE_TEXT)).toBe(buttons.length);
    expect(count(h, `data-rc-sitekey="${SITE_KEY}"`)).toBe(count(h, 'data-inquiry="1"'));
    expect(count(h, `https://www.google.com/recaptcha/api.js?render=${SITE_KEY}`)).toBe(1);
    expect(h).toContain(".grecaptcha-badge{visibility:hidden!important}");
    expect(count(h, CREDIT)).toBe(1);
    expect(h).toContain('<a href="https://policies.google.com/privacy" target="_blank" rel="noopener"');
    expect(h).toContain('<a href="https://policies.google.com/terms" target="_blank" rel="noopener"');
    expect(h).not.toContain(SECRET);
  });
  it("キーなし: お断り文だけ出る(読み込み・印・マークの CSS・規約の一文は出さない)", () => {
    const h = render(input("public", null));
    expect(count(h, LP_SALES_NOTICE_TEXT)).toBeGreaterThan(0);
    // 送信スクリプトの中には属性の名前が書いてある=値つきの属性が無いことを見る
    expect(h).not.toContain('data-rc-sitekey="');
    expect(h).not.toContain("recaptcha/api.js");
    expect(h).not.toContain("grecaptcha-badge");
    expect(h).not.toContain(CREDIT);
  });
});

describe("画面の置き場所", () => {
  it("今までの見た目: 規約の一文は会社情報の枠のすぐ下(枠の外)", () => {
    const h = renderLpPage(input("public", SITE_KEY));
    expect(h).toMatch(/<\/section><p class="lp-rc-credit"[^>]*>このサイトはreCAPTCHA/);
    const companyEnd = h.indexOf("</section>", h.indexOf('<section class="company"'));
    expect(h.indexOf(CREDIT)).toBeGreaterThan(companyEnd);
  });
  it("デザイン案: 規約の一文は暗い帯の中、住所・免許番号のすぐ下(案ア)", () => {
    for (const d of LP_DESIGN_KEYS) {
      const h = renderLpDesignPage(d, input("public", SITE_KEY));
      expect(h).toMatch(/<footer class="foot dark"><div class="wrap">[\s\S]*?<br>宅地建物取引業[^<]*<p class="lp-rc-credit"[\s\S]*?<\/p><\/div><\/footer>/);
    }
  });
  it("手紙の QR の案内ページ(live)・社内プレビューには、お断り文も reCAPTCHA も出さない", () => {
    for (const mode of ["live", "preview"] as const) {
      const h = renderLpPage(input(mode, SITE_KEY));
      expect(h).not.toContain(LP_SALES_NOTICE_TEXT);
      expect(h).not.toContain('data-rc-sitekey="');
      expect(h).not.toContain("recaptcha/api.js");
      expect(h).not.toContain(CREDIT);
    }
  });
});

describe("ページの応答(CSP)", () => {
  it("キーあり: reCAPTCHA の通信先だけ足す・キーなし: 今までどおり", async () => {
    const withKey = await get("baikyaku-compare");
    const csp = withKey.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toMatch(/script-src [^;]*https:\/\/www\.google\.com\/recaptcha\/ https:\/\/www\.gstatic\.com\/recaptcha\//);
    expect(csp).toMatch(/frame-src [^;]*https:\/\/www\.google\.com\/recaptcha\//);
    expect(csp).toContain("form-action 'self'");
    expect(await withKey.text()).toContain(`data-rc-sitekey="${SITE_KEY}"`);
    vi.stubEnv("RECAPTCHA_SECRET_KEY", "");
    const noKey = await get("baikyaku-compare");
    expect(noKey.headers.get("Content-Security-Policy")).not.toContain("recaptcha");
    const html = await noKey.text();
    expect(html).not.toContain('data-rc-sitekey="');
    expect(html).not.toContain("recaptcha/api.js");
    expect(html).toContain(LP_SALES_NOTICE_TEXT);
  });
});

describe("通知メール", () => {
  const facts = {
    inquiryId: "inq1", submittedAt: new Date("2026-12-14T01:00:00Z"), campaignName: "広告ページ(売却)", dmVariantLabel: null, lpVariantLabel: null,
    location: null, propertyTypeLabel: null, name: "山田", phone: "09012345678", email: null, contactPref: null, contactTime: null, message: null,
    source: "public" as const, propertyAddress: null, ad: null,
  };
  it("要確認: 件名の頭に【要確認】・本文に理由(受付メールは送っていない)", () => {
    const m = buildInquiryNotifyMail({ ...facts, review: { spamSuspect: true, spamReason: "recaptcha_low", recaptchaScore: 0.1 } }, { detail: "full", appBaseUrl: null });
    expect(m.subject.startsWith("【要確認】【査定申込】")).toBe(true);
    expect(m.text).toContain("※要確認：迷惑送信の疑いがあります（reCAPTCHAの点数が低い（0.1））。申込者への受付メールは送っていません。");
  });
  it("通常(未確認を含む): 件名・本文は今までどおり", () => {
    const base = buildInquiryNotifyMail(facts, { detail: "full", appBaseUrl: null });
    const normal = buildInquiryNotifyMail({ ...facts, review: { spamSuspect: false, spamReason: null, recaptchaScore: null } }, { detail: "full", appBaseUrl: null });
    expect(normal).toEqual(base);
    expect(base.subject.startsWith("【査定申込】")).toBe(true);
  });
});

describe("通常に戻す/要確認にする(純関数)", () => {
  it("通常に戻す: 印だけ外し、理由は残す", () => {
    expect(nextLpReviewData({ spamSuspect: true, spamReason: "recaptcha_low" }, "normal")).toEqual({ changed: true, data: { spamSuspect: false, spamReason: "recaptcha_low" } });
    expect(nextLpReviewData({ spamSuspect: false, spamReason: null }, "normal")).toEqual({ changed: false, data: { spamSuspect: false, spamReason: null } });
  });
  it("要確認にする: 理由が無ければ manual・あれば元の理由", () => {
    expect(nextLpReviewData({ spamSuspect: false, spamReason: null }, "suspect")).toEqual({ changed: true, data: { spamSuspect: true, spamReason: "manual" } });
    expect(nextLpReviewData({ spamSuspect: false, spamReason: "recaptcha_low" }, "suspect")).toEqual({ changed: true, data: { spamSuspect: true, spamReason: "recaptcha_low" } });
    expect(nextLpReviewData({ spamSuspect: true, spamReason: "manual" }, "suspect").changed).toBe(false);
  });
});

// ── 送信スクリプト(画面の JS)を小さな偽のページで動かす ──
function runSubmitScript(opts: { siteKey: string | null; grecaptcha?: "ready" | "never" | "hang" | "reject" }) {
  let clock = 1_000_000;
  const timers: Array<{ at: number; fn: () => void }> = [];
  const fetchCalls: Array<{ url: string; body: string }> = [];
  const executeCalls: Array<{ key: string; action: string }> = [];
  let submitHandler: ((e: { preventDefault: () => void }) => void) | null = null;
  const el = (value = "") => ({ value, checked: true, disabled: false, hidden: true, classList: { add() {}, remove() {} }, setAttribute() {}, removeAttribute() {}, textContent: "", focus() {}, scrollIntoView() {} });
  const fields: Record<string, ReturnType<typeof el>> = { name: el("山田太郎"), phone: el("09012345678"), email: el(""), consent: el("yes") };
  const btn = el();
  const form = {
    action: "/lp/baikyaku/inquiry",
    noValidate: false,
    firstChild: null,
    getAttribute: (k: string) => (k === "data-rc-sitekey" ? opts.siteKey : null),
    addEventListener: (t: string, fn: (e: { preventDefault: () => void }) => void) => { if (t === "submit") submitHandler = fn; },
    querySelector: (sel: string) => {
      if (sel === "button[type=submit]") return btn;
      const m = /^\[name="([^"]+)"\]$/.exec(sel);
      return m ? (fields[m[1]] ?? null) : null;
    },
    querySelectorAll: () => [],
    appendChild() {},
    removeChild() {},
  };
  const g = {
    ready: (cb: () => void) => cb(),
    execute: (key: string, o: { action: string }) => {
      executeCalls.push({ key, action: o.action });
      if (opts.grecaptcha === "hang") return new Promise(() => {});
      if (opts.grecaptcha === "reject") return Promise.reject(new Error("x"));
      return Promise.resolve("TOKEN_abc-1");
    },
  };
  const ctx: Record<string, unknown> = {
    document: {
      querySelectorAll: () => [form],
      createElement: () => el(),
      dispatchEvent() {},
    },
    FormData: class { forEach(cb: (v: string, k: string) => void) { cb("山田太郎", "name"); cb("09012345678", "phone"); cb("yes", "consent"); } },
    URLSearchParams,
    CustomEvent: class {},
    Date: { now: () => clock },
    setTimeout: (fn: () => void, ms: number) => { timers.push({ at: clock + (ms || 0), fn }); return timers.length; },
    fetch: (url: string, init: { body: string }) => {
      fetchCalls.push({ url, body: init.body });
      return Promise.resolve({ json: () => Promise.resolve({ result: "done" }) });
    },
    addEventListener() {},
  };
  if (opts.grecaptcha && opts.grecaptcha !== "never") ctx.grecaptcha = g;
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(INQUIRY_SUBMIT_ALL_FORMS_SCRIPT, ctx);
  const flush = () => new Promise((r) => setImmediate(r));
  const advance = async (ms: number) => {
    const end = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift();
      clock = next.at;
      next.fn();
      await flush();
    }
    clock = end;
    await flush();
  };
  return {
    submit: async () => { submitHandler!({ preventDefault() {} }); await flush(); },
    advance,
    fetchCalls,
    executeCalls,
  };
}
const tokenOf = (body: string) => new URLSearchParams(body).get("lp_rc");

describe("送信スクリプト(券の取り方)", () => {
  it("キーあり・reCAPTCHA が使える: 用途 lp_inquiry で券を取り、lp_rc に入れて1回だけ送る", async () => {
    const p = runSubmitScript({ siteKey: SITE_KEY, grecaptcha: "ready" });
    await p.submit();
    await p.advance(5_000);
    expect(p.executeCalls).toEqual([{ key: SITE_KEY, action: "lp_inquiry" }]);
    expect(p.fetchCalls).toHaveLength(1);
    expect(tokenOf(p.fetchCalls[0].body)).toBe("TOKEN_abc-1");
    expect(new URLSearchParams(p.fetchCalls[0].body).get("name")).toBe("山田太郎");
  });
  it("読み込めない(grecaptcha が無い): 3秒待って券なしで送る(1回だけ)", async () => {
    const p = runSubmitScript({ siteKey: SITE_KEY, grecaptcha: "never" });
    await p.submit();
    await p.advance(2_900);
    expect(p.fetchCalls).toHaveLength(0);
    await p.advance(2_000);
    expect(p.fetchCalls).toHaveLength(1);
    expect(tokenOf(p.fetchCalls[0].body)).toBeNull();
  });
  it("券が返らない: 4秒で券なしで送る(あとで返っても二重に送らない)", async () => {
    const p = runSubmitScript({ siteKey: SITE_KEY, grecaptcha: "hang" });
    await p.submit();
    await p.advance(3_900);
    expect(p.fetchCalls).toHaveLength(0);
    await p.advance(200);
    expect(p.fetchCalls).toHaveLength(1);
    expect(tokenOf(p.fetchCalls[0].body)).toBeNull();
    await p.advance(10_000);
    expect(p.fetchCalls).toHaveLength(1);
  });
  it("券の発行が失敗: すぐ券なしで送る", async () => {
    const p = runSubmitScript({ siteKey: SITE_KEY, grecaptcha: "reject" });
    await p.submit();
    expect(p.fetchCalls).toHaveLength(1);
    expect(tokenOf(p.fetchCalls[0].body)).toBeNull();
  });
  it("キーなし: reCAPTCHA に触れず、すぐ今までどおり送る", async () => {
    const p = runSubmitScript({ siteKey: null, grecaptcha: "ready" });
    await p.submit();
    expect(p.executeCalls).toHaveLength(0);
    expect(p.fetchCalls).toHaveLength(1);
    expect(tokenOf(p.fetchCalls[0].body)).toBeNull();
  });
});
