import { describe, it, expect } from "vitest";
import { parseHpInquiryPayload, safeHpSourcePage, HP_SUBMITTED_AT_MAX_AGE_MS } from "../payload";
import { INQUIRY_LIMITS } from "@/lib/sale-dm-letter/inquiry-input";

// 2026-12-23 発注者「HP の査定フォームの申込を社内システムへ」: 本文の検査(LP の申込と同じ上限)と要確認の受け取り。

const NOW_MS = Date.UTC(2026, 11, 23, 3, 0, 0);

function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    id: "1234",
    submittedAt: new Date(NOW_MS - 60_000).toISOString(),
    name: "見本 太郎",
    phone: "090-1234-5678",
    email: "mihon@example.com",
    contactPref: "either",
    contactTime: "平日の午後",
    message: "売却を考えています",
    propertyAddress: "〇〇区〇〇1丁目",
    sourcePage: "売却査定 ページ",
    ad: { utm_source: "chatgpt", utm_medium: "cpc", utm_campaign: "satei_4ku", gclid: "Cj0KCQ-abc_123", oppref: "op.ref-1" },
    review: { suspect: false, reasons: [], recaptchaScore: 0.9, recaptchaUnverified: null },
    autoReplySent: true,
    ...over,
  };
}

function ok(over: Record<string, unknown> = {}) {
  const r = parseHpInquiryPayload(payload(over), NOW_MS);
  if (r.kind !== "ok") throw new Error("expected ok");
  return r.value;
}

describe("parseHpInquiryPayload: 受ける形", () => {
  it("入力・広告の印・送信元ページ・判定・自動返信をそのまま読む", () => {
    const v = ok();
    expect(v.externalId).toBe("1234");
    expect(v.submittedAt.getTime()).toBe(NOW_MS - 60_000);
    expect(v.input).toEqual({
      name: "見本 太郎", phone: "090-1234-5678", email: "mihon@example.com", contactPref: "either",
      contactTime: "平日の午後", message: "売却を考えています", propertyAddress: "〇〇区〇〇1丁目",
    });
    expect(v.ad).toMatchObject({ utmSource: "chatgpt", utmMedium: "cpc", utmCampaign: "satei_4ku", gclid: "Cj0KCQ-abc_123", oppref: "op.ref-1", gbraid: null });
    expect(v.sourcePage).toBe("売却査定 ページ");
    expect(v.review).toEqual({ spamSuspect: false, spamReason: null, recaptchaScore: 0.9, recaptchaUnverified: null });
    expect(v.autoReplySent).toBe(true);
    expect(v.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });
  it("任意の項目は空・null・無しでよい(広告の印・送信元ページも)", () => {
    const v = ok({ email: null, contactPref: null, contactTime: "", message: undefined, propertyAddress: null, sourcePage: "", ad: undefined, autoReplySent: false });
    expect(v.input.email).toBeNull();
    expect(v.input.message).toBeNull();
    expect(v.sourcePage).toBeNull();
    expect(Object.values(v.ad).every((x) => x === null)).toBe(true);
    expect(v.autoReplySent).toBe(false);
  });
  it("同じ中身なら指紋も同じ・1字でも違えば違う", () => {
    expect(ok().fingerprint).toBe(ok().fingerprint);
    expect(ok({ message: "売却を考えています。" }).fingerprint).not.toBe(ok().fingerprint);
    expect(ok({ review: { suspect: true, reasons: ["no_js"], recaptchaScore: null, recaptchaUnverified: null } }).fingerprint).not.toBe(ok().fingerprint);
  });
});

describe("parseHpInquiryPayload: 送信元ページ(ブラウザが書き換えられる隠し欄・@codex #888 P1)", () => {
  it.each([
    ["電話番号", "売却査定 090-1234-5678"],
    ["区切りなしの電話番号", "09012345678"],
    ["国番号つき", "+81 (90) 1234 5678"],
    ["全角の電話番号(NFKC で半角に)", "０９０－１２３４－５６７８"],
    ["メール", "mihon@example.com"],
    ["全角の@", "mihon＠example.com"],
  ])("%s は保存しない(null)・申込そのものは受ける", (_l, page) => {
    expect(ok({ sourcePage: page }).sourcePage).toBeNull();
  });
  it("数字が9桁以下の題名はそのまま", () => {
    expect(ok({ sourcePage: "2026年 4区の売却査定" }).sourcePage).toBe("2026年 4区の売却査定");
  });
});

describe("safeHpSourcePage", () => {
  it("空・@・10桁以上の数字は null", () => {
    expect(safeHpSourcePage("")).toBeNull();
    expect(safeHpSourcePage("a@b")).toBeNull();
    expect(safeHpSourcePage("03.1234.5678")).toBeNull();
    expect(safeHpSourcePage("03/1234/5678")).toBeNull();
    expect(safeHpSourcePage("売却 123456789")).toBe("売却 123456789");
  });
});

describe("parseHpInquiryPayload: 広告の印は LP と同じ検査", () => {
  it("クリックIDは許可リスト(英数字と . _ -・英字1つ以上)に合うものだけ・合わない値は捨てる", () => {
    const v = ok({ ad: { gclid: "090-1234-5678", gbraid: "a b", wbraid: "ok_1", yclid: "x@y", oppref: "<script>" } });
    expect(v.ad.gclid).toBeNull();
    expect(v.ad.gbraid).toBeNull();
    expect(v.ad.wbraid).toBe("ok_1");
    expect(v.ad.yclid).toBeNull();
    expect(v.ad.oppref).toBeNull();
  });
  it("utm は制御文字を落として200字まで・知らない鍵と文字列でない値は無視", () => {
    const v = ok({ ad: { utm_source: `a\u0000b${"x".repeat(300)}`, utm_term: 5, evil: "x" } });
    expect(v.ad.utmSource?.startsWith("ab")).toBe(true);
    expect([...(v.ad.utmSource ?? "")].length).toBe(200);
    expect(v.ad.utmTerm).toBeNull();
  });
});

describe("parseHpInquiryPayload: 要確認", () => {
  it("疑いあり=要確認・理由は優先の高い1つ(隠し欄>速すぎる>入力操作なし>点数)", () => {
    expect(ok({ review: { suspect: true, reasons: ["recaptcha_low", "no_js"], recaptchaScore: 0.1, recaptchaUnverified: null } }).review)
      .toEqual({ spamSuspect: true, spamReason: "hp_no_js", recaptchaScore: 0.1, recaptchaUnverified: null });
    expect(ok({ review: { suspect: true, reasons: ["no_js", "too_fast", "honeypot"], recaptchaScore: null, recaptchaUnverified: null } }).review.spamReason).toBe("hp_honeypot");
    expect(ok({ review: { suspect: true, reasons: ["recaptcha_low"], recaptchaScore: 0.2, recaptchaUnverified: null } }).review.spamReason).toBe("recaptcha_low");
  });
  it("理由が届かない・知らない理由だけ=hp_flagged", () => {
    expect(ok({ review: { suspect: true, reasons: ["???", 3], recaptchaScore: null, recaptchaUnverified: null } }).review.spamReason).toBe("hp_flagged");
    expect(ok({ review: { suspect: true } }).review.spamReason).toBe("hp_flagged");
  });
  it("要確認の申込は、自動返信を送ったと言ってきても送っていない扱い(追客を始めない)", () => {
    expect(ok({ autoReplySent: true, review: { suspect: true, reasons: ["no_js"] } }).autoReplySent).toBe(false);
  });
  it("メールの無い申込も自動返信なしの扱い", () => {
    expect(ok({ email: null, autoReplySent: true }).autoReplySent).toBe(false);
  });
  it("点数は 0〜1 の数だけ・未確認の理由は決まった値だけ(知らない文字は捨てる)", () => {
    expect(ok({ review: { suspect: false, recaptchaScore: 1.5, recaptchaUnverified: "network" } }).review).toMatchObject({ recaptchaScore: null, recaptchaUnverified: "network" });
    expect(ok({ review: { suspect: false, recaptchaScore: "0.9", recaptchaUnverified: "通信エラー" } }).review).toMatchObject({ recaptchaScore: null, recaptchaUnverified: null });
  });
});

describe("parseHpInquiryPayload: 受けない形(invalid)", () => {
  const cases: Array<[string, unknown]> = [
    ["配列", []],
    ["文字列", "x"],
    ["版が違う", payload({ v: 2 })],
    ["番号が数字でない", payload({ id: "12a" })],
    ["番号が数値型", payload({ id: 1234 })],
    ["番号が0始まり", payload({ id: "0123" })],
    ["番号が長すぎる", payload({ id: "1".repeat(21) })],
    ["時刻が無い", payload({ submittedAt: undefined })],
    ["時刻が壊れている", payload({ submittedAt: "yesterday" })],
    ["時刻が古すぎる", payload({ submittedAt: new Date(NOW_MS - HP_SUBMITTED_AT_MAX_AGE_MS - 1000).toISOString() })],
    ["時刻が先すぎる", payload({ submittedAt: new Date(NOW_MS + 11 * 60_000).toISOString() })],
    ["名前が無い", payload({ name: "" })],
    ["名前に数字(連絡先が紛れる)", payload({ name: "見本09012345678" })],
    ["名前が長すぎる", payload({ name: "あ".repeat(INQUIRY_LIMITS.name + 1) })],
    ["名前が文字列でない", payload({ name: 12 })],
    ["電話が短い", payload({ phone: "03-1234" })],
    ["メールの形が違う", payload({ email: "not-mail" })],
    ["連絡方法が知らない値", payload({ contactPref: "電話" })],
    ["メール希望でメールなし", payload({ contactPref: "email", email: null })],
    ["要望が長すぎる", payload({ message: "あ".repeat(INQUIRY_LIMITS.message + 1) })],
    ["所在地が長すぎる", payload({ propertyAddress: "あ".repeat(INQUIRY_LIMITS.propertyAddress + 1) })],
    ["送信元ページが長すぎる", payload({ sourcePage: "あ".repeat(201) })],
    ["広告の印が配列", payload({ ad: [] })],
    ["判定が無い", payload({ review: undefined })],
    ["判定の suspect が真偽でない", payload({ review: { suspect: "no" } })],
    ["自動返信の有無が無い", payload({ autoReplySent: undefined })],
  ];
  it.each(cases)("%s", (_label, raw) => {
    const r = parseHpInquiryPayload(raw, NOW_MS);
    expect(r.kind).toBe("invalid");
  });
  it("番号の形が合うときだけ invalid に番号を添える(監査用)・合わなければ null", () => {
    expect(parseHpInquiryPayload(payload({ name: "" }), NOW_MS)).toEqual({ kind: "invalid", externalId: "1234" });
    expect(parseHpInquiryPayload(payload({ id: "090-1234-5678" }), NOW_MS)).toEqual({ kind: "invalid", externalId: null });
  });
});
