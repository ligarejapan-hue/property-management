import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

vi.mock("@/lib/api-client", () => ({ markSaleDmInquiryReview: vi.fn() }));

import { InquiryReviewLine } from "@/components/sale-dm/inquiry-review-line";

// 「査定の申込」画面の営業よけの行(2026-12-14)。受付メールの一言は実際に止めた申込にだけ出す(@codex #843 P2)。
const render = (review: { spamSuspect: boolean; spamReason: string | null; recaptchaScore: number | null; recaptchaUnverified: string | null }) =>
  renderToStaticMarkup(createElement(InquiryReviewLine, { inquiryId: "inq1", review, onChanged: () => {} }));
const NOTE = "受付メールは送っていません";

describe("InquiryReviewLine", () => {
  it("点数が低くて要確認: 理由・点数・「通常に戻す」・受付メールを送っていない一言", () => {
    const h = render({ spamSuspect: true, spamReason: "recaptcha_low", recaptchaScore: 0.1, recaptchaUnverified: null });
    expect(h).toContain("要確認 ・ 迷惑送信の疑い（reCAPTCHAの点数が低い（0.1））");
    expect(h).toContain("reCAPTCHA点数 0.1");
    expect(h).toContain("通常に戻す");
    expect(h).toContain(NOTE);
  });
  it("点数が低くて要確認→通常に戻した: 「通常に戻し済み」・受付メールは送っていないまま(あとから送らない)", () => {
    const h = render({ spamSuspect: false, spamReason: "recaptcha_low", recaptchaScore: 0.1, recaptchaUnverified: null });
    expect(h).toContain("通常に戻し済み（reCAPTCHAの点数が低い（0.1））");
    expect(h).toContain("要確認にする");
    expect(h).toContain(NOTE);
  });
  it("あとから手で要確認にした: 受付メールの一言は出さない(送ったあとのことがある)", () => {
    const h = render({ spamSuspect: true, spamReason: "manual", recaptchaScore: 0.9, recaptchaUnverified: null });
    expect(h).toContain("手で要確認にした");
    expect(h).not.toContain(NOTE);
  });
  it("未確認: 印と理由(通常の扱い・受付メールの一言なし)", () => {
    const h = render({ spamSuspect: false, spamReason: null, recaptchaScore: null, recaptchaUnverified: "network" });
    expect(h).toContain("reCAPTCHA未確認（通信エラー）");
    expect(h).toContain("要確認にする");
    expect(h).not.toContain("reCAPTCHA点数");
    expect(h).not.toContain(NOTE);
  });
});
