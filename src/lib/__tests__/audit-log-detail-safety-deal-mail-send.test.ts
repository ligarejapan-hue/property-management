/**
 * audit-log-detail-safety: 取引の書類をメールで送付の監査(2026-12-20)。
 * route が書くキー(操作・ID・件数)が監査ログの画面で読めること。宛先・ファイル名・件名は書かない(書いても消える)。
 */
import { describe, it, expect } from "vitest";
import { sanitizeAuditDetail, REDACTED } from "@/lib/audit-log-detail-safety";

describe("取引の書類のメール送付の監査の中身が監査ログ画面で読める", () => {
  it("deal_mail_send: 送付・件数・控え・差出人の見え方", () => {
    const detail = {
      sendId: "s1", recipients: 3, sent: 2, failed: 1, unknown: 0, selfCopy: "sent", sender: "self",
      documents: 1, attachments: 2, files: 3, totalSize: 12345,
    };
    expect(sanitizeAuditDetail("deal_mail_send", detail)).toEqual(detail);
  });
  it("registry_pdf_mail_send: どの取引のどの送信か(反響の分も今までどおり)", () => {
    expect(sanitizeAuditDetail("registry_pdf_mail_send", { dealId: "d1", sendId: "s1", selectedAttachmentId: "a1" })).toEqual({
      dealId: "d1", sendId: "s1", selectedAttachmentId: "a1",
    });
    expect(sanitizeAuditDetail("registry_pdf_mail_send", { inquiryId: "i1", sendId: "s1" })).toEqual({ inquiryId: "i1", sendId: "s1" });
  });
  it("identity_document_mail_send: どの取引のどの送信か", () => {
    expect(sanitizeAuditDetail("identity_document_mail_send", { dealId: "d1", sendId: "s1" })).toEqual({ dealId: "d1", sendId: "s1" });
  });
  it("宛先・ファイル名・件名は書かれても消える", () => {
    expect(
      sanitizeAuditDetail("deal_mail_send", { to: ["a@example.com"], toAddress: "a@example.com", fileName: "謄本.pdf", subject: "件名" }),
    ).toEqual({ to: REDACTED, toAddress: REDACTED, fileName: REDACTED, subject: REDACTED });
  });
});
