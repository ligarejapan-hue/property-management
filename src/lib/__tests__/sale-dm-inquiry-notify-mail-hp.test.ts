import { describe, it, expect } from "vitest";
import { buildInquiryNotifyMail, type InquiryNotifyFacts } from "@/lib/sale-dm-letter/inquiry-notify-mail";
import { lpSpamReasonLabel } from "@/lib/sale-dm-letter/lp-recaptcha-shared";

/** HP の査定フォームからの申込(2026-12-23 発注者「社内向けの通知メールも送る」): 宛先・物件・DM型・LP型が無い。 */
const F: InquiryNotifyFacts = {
  inquiryId: "22222222-2222-4222-8222-222222222222",
  submittedAt: new Date("2026-12-23T05:05:00Z"),
  campaignName: "HP 売却ページ(売却査定)",
  dmVariantLabel: null,
  lpVariantLabel: null,
  location: null,
  propertyTypeLabel: null,
  name: "見本 太郎",
  phone: "090-1234-5678",
  email: "mihon@example.com",
  contactPref: "either",
  contactTime: "平日の午後",
  message: "相談したい",
  source: "hp",
  propertyAddress: "〇〇区〇〇1丁目",
  ad: { utmSource: "chatgpt", utmMedium: "cpc", utmCampaign: "satei_4ku" },
  review: { spamSuspect: false, spamReason: null, recaptchaScore: 0.9 },
};

describe("buildInquiryNotifyMail(HP の査定フォームからの申込)", () => {
  it("件名=【査定申込】HP 売却ページ(送信元ページ)・本文の頭で HP からも届いていることを書く", () => {
    const m = buildInquiryNotifyMail(F, { detail: "minimal", appBaseUrl: null });
    expect(m.subject).toBe("【査定申込】HP 売却ページ(売却査定)");
    expect(m.text).toContain("HP の査定フォームから査定のお申込みが届きました(HP からも通知メールが届いています)。");
    expect(m.text).toContain("出どころ: HP 売却ページ(売却査定)");
    expect(m.text).not.toContain("DM型:");
  });
  it("minimal: 所在地の中身・経路・連絡先は出さない", () => {
    const { text } = buildInquiryNotifyMail(F, { detail: "minimal", appBaseUrl: null });
    expect(text).toContain("物件の所在地: 入力あり");
    for (const v of ["〇〇区〇〇1丁目", "090-1234-5678", "mihon@example.com", "chatgpt", "相談したい"]) expect(text).not.toContain(v);
  });
  it("full: 所在地・経路・連絡先を出す", () => {
    const { text } = buildInquiryNotifyMail(F, { detail: "full", appBaseUrl: "https://app.example.com" });
    expect(text).toContain("物件の所在地: 〇〇区〇〇1丁目");
    expect(text).toContain("経路: chatgpt / cpc / satei_4ku");
    expect(text).toContain("電話: 090-1234-5678");
    expect(text).toContain("/properties/sale-dm/inquiries?focus=22222222-2222-4222-8222-222222222222");
  });
  it("要確認: 件名の頭に【要確認】・本文に HP の判定の理由(決まった文)", () => {
    const m = buildInquiryNotifyMail({ ...F, review: { spamSuspect: true, spamReason: "hp_too_fast", recaptchaScore: null } }, { detail: "minimal", appBaseUrl: null });
    expect(m.subject.startsWith("【要確認】【査定申込】HP 売却ページ")).toBe(true);
    expect(m.text).toContain("HPの判定：送信が速すぎる");
  });
  it("HP の判定の理由の表示", () => {
    expect(lpSpamReasonLabel("hp_honeypot", null)).toBe("HPの判定：隠し欄に入力");
    expect(lpSpamReasonLabel("hp_no_js", null)).toBe("HPの判定：入力操作なし");
    expect(lpSpamReasonLabel("hp_flagged", null)).toBe("HPの判定：迷惑送信の疑い");
    expect(lpSpamReasonLabel("recaptcha_low", 0.2)).toBe("reCAPTCHAの点数が低い（0.2）");
  });
});
