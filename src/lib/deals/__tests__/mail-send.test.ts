import { describe, it, expect } from "vitest";
import { canOpenReferralDocument } from "@/lib/uploads-authorization";
import type { ScopeDeal } from "@/lib/attachments/deal-scope";
import {
  DEFAULT_DEAL_MAIL_BODY,
  DEFAULT_DEAL_MAIL_SUBJECT,
  belongsToDeal,
  checkDealMailSelection,
  dealAttachmentCandidates,
  dealSendSummary,
  fillDealMailTemplate,
  normalizeRecipients,
  selfCopyMail,
  senderHeaders,
  type DealMailAttachmentRow,
  type DealMailDocRow,
} from "../mail-send";
import { DEAL_MAIL_LIMITS, DEAL_MAIL_MAX_RECIPIENTS } from "../mail-send-limits";
import { addRecipient, afterDealSendError, dealMailFormState, failedRecipients } from "../mail-send-form";

const DEAL = "11111111-1111-4111-8111-111111111111";
const OTHER_DEAL = "99999999-9999-4999-8999-999999999999";
const PID = "22222222-2222-4222-8222-222222222222";
const OTHER_PID = "33333333-3333-4333-8333-333333333333";
const g = (resource: string, action: string) => ({ resource, action, granted: true });
const BASE = [g("deal", "read"), g("property", "read")];
const REGISTRY = [...BASE, g("registry_pdf", "preview"), g("registry_pdf", "download")];
const OWNER_FIELDS = ["owner_name", "owner_name_kana", "owner_phone", "owner_zip", "owner_address", "owner_note", "owner_email", "owner_corporate_number"];
const IDENTITY_OK = [...BASE, g("owner", "read"), ...OWNER_FIELDS.map((f) => g(f, "full"))];

const att = (o: Partial<DealMailAttachmentRow> = {}): DealMailAttachmentRow => ({
  id: "a1", targetType: "property", targetId: PID, type: "general", isDeleted: false, fileName: "図面.pdf", fileSize: 1000,
  fileUrl: "/uploads/attachments/a.pdf", mimeType: "application/pdf", createdAt: new Date("2026-12-01T00:00:00Z"), docKind: null,
  dealId: null, dealCommon: false, docStage: null, ...o,
});
const doc = (o: Partial<DealMailDocRow> = {}): DealMailDocRow => ({
  id: "d1", dealId: DEAL, docType: "funding_plan", variant: "", version: 1, pdfKey: `deals/${DEAL}/f.pdf`, fileBaseName: "2099-0001_資金計画表_20261201", ...o,
});
const deal = { id: DEAL, propertyId: PID };
// 仕入と売却に分かれる物件(買取再販)。
const SPLIT: ScopeDeal[] = [
  { id: OTHER_DEAL, dealNo: "2099-0002", status: "considering", side: "sale", businessType: "resale", settlementAt: null, createdAt: "2026-12-10T00:00:00Z" },
  { id: DEAL, dealNo: "2099-0001", status: "considering", side: "purchase", businessType: "resale", settlementAt: "2026-12-05T00:00:00Z", createdAt: "2026-11-01T00:00:00Z" },
];

describe("取引の添付の候補", () => {
  it("前提: 本人確認書類を開ける権限の組み合わせ", () => {
    expect(canOpenReferralDocument(IDENTITY_OK)).toBe(true);
    expect(canOpenReferralDocument(BASE)).toBe(false);
  });

  it("ふつうの添付は出る・別の物件・削除済みは出ない", () => {
    const rows = [att(), att({ id: "x", targetId: OTHER_PID }), att({ id: "y", isDeleted: true }), att({ id: "z", targetType: "owner" })];
    expect(dealAttachmentCandidates(rows, deal, [], BASE).map((a) => a.id)).toEqual(["a1"]);
  });

  it("物件の無い取引は添付なし", () => {
    expect(dealAttachmentCandidates([att()], { id: DEAL, propertyId: null }, [], BASE)).toEqual([]);
  });

  it("取引で分ける物件: この取引・共通・推定でこの取引は出る/ほかの取引は出ない", () => {
    const rows = [
      att({ id: "mine", dealId: DEAL }),
      att({ id: "common", dealCommon: true }),
      att({ id: "other", dealId: OTHER_DEAL }),
      att({ id: "est-mine", createdAt: new Date("2026-12-02T00:00:00Z") }),
      att({ id: "est-other", createdAt: new Date("2026-12-20T00:00:00Z") }),
      att({ id: "registry-common", type: "registry", createdAt: new Date("2026-12-20T00:00:00Z") }),
    ];
    expect(dealAttachmentCandidates(rows, deal, SPLIT, REGISTRY).map((a) => a.id)).toEqual(["mine", "common", "est-mine", "registry-common"]);
    expect(belongsToDeal(att({ dealId: OTHER_DEAL }), DEAL, [])).toBe(false);
  });

  it("謄本は registry_pdf の preview と download がある人だけ", () => {
    const r = att({ type: "registry" });
    expect(dealAttachmentCandidates([r], deal, [], BASE)).toEqual([]);
    expect(dealAttachmentCandidates([r], deal, [], [...BASE, g("registry_pdf", "preview")])).toEqual([]);
    expect(dealAttachmentCandidates([r], deal, [], REGISTRY)).toHaveLength(1);
  });

  it("本人確認書類は開ける人だけ(開けない人には出さない)", () => {
    const r = att({ docKind: "identity_document" });
    expect(dealAttachmentCandidates([r], deal, [], BASE)).toEqual([]);
    expect(dealAttachmentCandidates([r], deal, [], IDENTITY_OK)).toHaveLength(1);
  });

  it("反響資料・査定報告書は誰にも出さない", () => {
    for (const type of ["referral", "report"]) {
      expect(dealAttachmentCandidates([att({ type })], deal, [], IDENTITY_OK)).toEqual([]);
      expect(dealAttachmentCandidates([att({ type, docKind: "identity_document" })], deal, [], IDENTITY_OK)).toEqual([]);
    }
  });
});

describe("送る直前の選び直し", () => {
  const base = { docs: [doc()], atts: [att()], deal, deals: [] as ScopeDeal[], perms: BASE };
  it("何も選んでいない=NO_FILES・21個=TOO_MANY", () => {
    expect(checkDealMailSelection({ ...base, documentIds: [], attachmentIds: [] })).toEqual({ ok: false, code: "NO_FILES" });
    const ids = Array.from({ length: DEAL_MAIL_LIMITS.maxFiles + 1 }, (_, i) => `x${i}`);
    expect(checkDealMailSelection({ ...base, documentIds: ids, attachmentIds: [] })).toEqual({ ok: false, code: "TOO_MANY" });
  });
  it("書類と添付を選べる", () => {
    const r = checkDealMailSelection({ ...base, documentIds: ["d1"], attachmentIds: ["a1"] });
    expect(r.ok && r.docs.length === 1 && r.atts.length === 1 && r.totalSize === 1000).toBe(true);
  });
  it("別の取引の書類・PDF の無い書類・無い書類は NOT_SELECTABLE", () => {
    expect(checkDealMailSelection({ ...base, docs: [doc({ dealId: OTHER_DEAL })], documentIds: ["d1"], attachmentIds: [] }))
      .toEqual({ ok: false, code: "NOT_SELECTABLE" });
    expect(checkDealMailSelection({ ...base, docs: [doc({ pdfKey: null })], documentIds: ["d1"], attachmentIds: [] }))
      .toEqual({ ok: false, code: "NOT_SELECTABLE" });
    expect(checkDealMailSelection({ ...base, documentIds: ["nope"], attachmentIds: [] })).toEqual({ ok: false, code: "NOT_SELECTABLE" });
  });
  it("別の物件の添付・本人確認書類(開けない人)は NOT_SELECTABLE", () => {
    expect(checkDealMailSelection({ ...base, atts: [att({ targetId: OTHER_PID })], documentIds: [], attachmentIds: ["a1"] }))
      .toEqual({ ok: false, code: "NOT_SELECTABLE" });
    expect(checkDealMailSelection({ ...base, atts: [att({ docKind: "identity_document" })], documentIds: [], attachmentIds: ["a1"] }))
      .toEqual({ ok: false, code: "NOT_SELECTABLE" });
    expect(
      checkDealMailSelection({ ...base, perms: IDENTITY_OK, atts: [att({ docKind: "identity_document" })], documentIds: [], attachmentIds: ["a1"] }).ok,
    ).toBe(true);
  });
  it("20MB ちょうどは送れる・1バイト超えは TOO_LARGE", () => {
    const max = DEAL_MAIL_LIMITS.maxTotalBytes;
    expect(max).toBe(20 * 1024 * 1024);
    const two = (a: number, b: number) => [att({ id: "a1", fileSize: a }), att({ id: "a2", fileSize: b })];
    expect(checkDealMailSelection({ ...base, atts: two(max - 1, 1), documentIds: [], attachmentIds: ["a1", "a2"] }).ok).toBe(true);
    expect(checkDealMailSelection({ ...base, atts: two(max, 1), documentIds: [], attachmentIds: ["a1", "a2"] }))
      .toEqual({ ok: false, code: "TOO_LARGE" });
  });
});

describe("宛先", () => {
  it("前後の空白を除き・正しい形だけ", () => {
    expect(normalizeRecipients([" a@example.com ", "b@example.jp"], null)).toEqual({ ok: true, to: ["a@example.com", "b@example.jp"], selfCopy: false });
    for (const bad of ["a@example.com, b@example.com", "名前 <a@example.com>", "x\r\nBcc: z@example.com", "abc"]) {
      expect(normalizeRecipients([bad], null)).toEqual({ ok: false, code: "INVALID_ADDRESS" });
    }
  });
  it("空・多すぎ・同じ宛先(大文字小文字を区別しない)は断る", () => {
    expect(normalizeRecipients([" "], null)).toEqual({ ok: false, code: "NO_RECIPIENTS" });
    const many = Array.from({ length: DEAL_MAIL_MAX_RECIPIENTS + 1 }, (_, i) => `u${i}@example.com`);
    expect(normalizeRecipients(many, null)).toEqual({ ok: false, code: "TOO_MANY_RECIPIENTS" });
    expect(normalizeRecipients(many.slice(0, DEAL_MAIL_MAX_RECIPIENTS), null).ok).toBe(true);
    expect(normalizeRecipients(["A@example.com", "a@example.com"], null)).toEqual({ ok: false, code: "DUPLICATE_RECIPIENT" });
  });
  it("控え: 自分のアドレスが使えて・宛先に入っていないときだけ", () => {
    expect(normalizeRecipients(["a@example.com"], "me@example.jp")).toMatchObject({ selfCopy: true });
    expect(normalizeRecipients(["ME@example.jp"], "me@example.jp")).toMatchObject({ selfCopy: false });
    expect(normalizeRecipients(["a@example.com"], "not-an-address")).toMatchObject({ selfCopy: false });
    expect(normalizeRecipients(["a@example.com"], null)).toMatchObject({ selfCopy: false });
  });
  it("最大の人数は 5(中継の待ち時間 60 秒)", () => {
    expect(DEAL_MAIL_MAX_RECIPIENTS).toBe(5);
  });
});

describe("差出人の見え方", () => {
  it("self=「名前（会社名）」と返信先=自分", () => {
    expect(senderHeaders("self", { name: "山田", email: "yamada@example.jp" }, "サンプル不動産")).toEqual({
      fromName: "山田（サンプル不動産）", replyTo: "yamada@example.jp",
    });
  });
  it("self でも自分のアドレスが使えなければ返信先は付けない", () => {
    expect(senderHeaders("self", { name: "山田", email: null }, "サンプル不動産")).toEqual({ fromName: "山田（サンプル不動産）" });
  });
  it("info は何も足さない", () => {
    expect(senderHeaders("info", { name: "山田", email: "yamada@example.jp" }, "サンプル不動産")).toEqual({});
  });
});

describe("控えと文面", () => {
  it("控え: 件名に【控え】・宛先と結果・ファイル名・本文", () => {
    const m = selfCopyMail({
      subject: "件名", body: "本文です",
      results: [{ to: "a@example.com", state: "sent" }, { to: "b@example.com", state: "failed" }, { to: "c@example.com", state: "unknown" }],
      fileNames: ["図面.pdf"],
    });
    expect(m.subject).toBe("【控え】件名");
    expect(m.text).toContain("・a@example.com（送信済み）");
    expect(m.text).toContain("・b@example.com（送れなかった）");
    expect(m.text).toContain("・c@example.com（届いたか分かりません）");
    expect(m.text).toContain("・図面.pdf");
    expect(m.text.endsWith("本文です")).toBe(true);
  });
  it("ひな形: 取引名・取引番号・会社名・自分の名前を差し込む/知らない {…} は残す", () => {
    const v = { dealName: "サンプル荘 101", dealNo: "2099-0001", companyName: "サンプル不動産", senderName: "山田" };
    expect(fillDealMailTemplate(DEFAULT_DEAL_MAIL_SUBJECT, v)).toBe("【書類のご送付】サンプル荘 101（取引番号 2099-0001）");
    const body = fillDealMailTemplate(DEFAULT_DEAL_MAIL_BODY, v);
    expect(body).toContain("サンプル不動産の山田です。");
    expect(body).not.toMatch(/\{(取引名|取引番号|会社名|自分の名前)\}/);
    expect(fillDealMailTemplate("{不明}{取引名}", { ...v, dealName: " " })).toBe("{不明}お取引");
  });
  it("全体の結果", () => {
    expect(dealSendSummary(["sent", "sent"])).toMatchObject({ status: 201, partial: false });
    expect(dealSendSummary(["sent", "failed"])).toMatchObject({ status: 200, partial: true, sent: 1, failed: 1 });
    expect(dealSendSummary(["unknown"])).toMatchObject({ status: 200, partial: true, unknown: 1 });
    expect(dealSendSummary(["failed", "failed"])).toMatchObject({ status: 502 });
  });
});

describe("小窓の決まり(画面)", () => {
  it("宛先を足す: 形・同じ宛先・上限", () => {
    expect(addRecipient([], " a@example.com ", 5)).toEqual({ list: ["a@example.com"], error: null });
    expect(addRecipient(["a@example.com"], "A@example.com", 5).error).toBe("同じ宛先がもう入っています");
    expect(addRecipient([], "abc", 5).error).toBe("メールアドレスの形が正しくありません");
    expect(addRecipient(["a@example.com"], "b@example.com", 1).error).toBe("一度に送れるのは 1 人までです");
  });
  it("送れるか・注意・大きさ", () => {
    const s = {
      documents: [{ id: "d1", fileSize: null, warning: null }],
      attachments: [{ id: "a1", fileSize: 10, warning: "所有者の名前・住所が載っています。送ってよい相手か確かめてください" }],
      pickedDocs: ["d1"], pickedAtts: ["a1"], recipients: ["a@example.com"], subject: "件名", body: "本文",
      mailConfigured: true, maxTotalBytes: 100, maxFiles: 20, maxRecipients: 5, busy: false,
    };
    const st = dealMailFormState(s);
    expect(st).toMatchObject({ canSend: true, chosenCount: 2, total: 10, hasUnknownSize: true });
    expect(st.warnings).toHaveLength(1);
    expect(dealMailFormState({ ...s, recipients: [] }).canSend).toBe(false);
    expect(dealMailFormState({ ...s, pickedDocs: [], pickedAtts: [] }).canSend).toBe(false);
    expect(dealMailFormState({ ...s, attachments: [{ id: "a1", fileSize: 101, warning: null }] }).tooLarge).toBe(true);
    expect(dealMailFormState({ ...s, busy: true }).canSend).toBe(false);
  });
  it("送れなかった宛先だけ送り直す(届いたか分からない宛先は入れない)", () => {
    expect(failedRecipients([{ to: "a@example.com", state: "failed" }, { to: "b@example.com", state: "unknown" }, { to: "c@example.com", state: "sent" }]))
      .toEqual(["a@example.com"]);
  });
  it("はっきり送っていないときだけ鍵を替える", () => {
    expect(afterDealSendError("SEND_FAILED")).toEqual({ renewToken: true, unknown: false });
    expect(afterDealSendError("TOO_MANY_RECIPIENTS").renewToken).toBe(true);
    expect(afterDealSendError(null)).toEqual({ renewToken: false, unknown: true });
    expect(afterDealSendError("INTERNAL_ERROR").unknown).toBe(true);
  });
});
