import { describe, it, expect, afterEach, vi } from "vitest";

const h = vi.hoisted(() => ({ sendMail: vi.fn(async () => ({})) }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: h.sendMail }) } }));

import { safeFromName, sendMailWithAttachments, sendPlainMail, setMailSenderForTest } from "@/lib/mail/transport";

const config = { host: "h", port: 465, secure: true, user: "u", pass: "p", from: "info@example.jp", appBaseUrl: null, inquiryMailDetail: "minimal" as const };
afterEach(() => {
  setMailSenderForTest(null);
  h.sendMail.mockClear();
});

describe("差出人の表示名と返信先(取引の書類をメールで送る)", () => {
  it("表示名の改行・二重引用符・山かっこを除く", () => {
    expect(safeFromName('山田"\r\n<x@evil.example>（会社）')).toBe("山田x@evil.example（会社）");
    expect(safeFromName("  \r\n ")).toBeUndefined();
    expect(safeFromName(undefined)).toBeUndefined();
  });

  it("表示名があればアドレスはメール設定の From のまま・名前だけ付く/返信先を渡す", async () => {
    await sendMailWithAttachments(config, {
      to: "a@example.com", subject: "s", text: "t", attachments: [],
      fromName: "山田（サンプル不動産）", replyTo: "yamada@example.jp",
    });
    const arg = (h.sendMail.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(arg.from).toEqual({ name: "山田（サンプル不動産）", address: "info@example.jp" });
    expect(arg.replyTo).toBe("yamada@example.jp");
    expect(arg).not.toHaveProperty("cc");
    expect(arg).not.toHaveProperty("bcc");
  });

  it("返信先が1件の正しいアドレスでなければ付けない", async () => {
    for (const bad of ["a@example.jp, b@example.jp", "x\r\nBcc: z@example.jp", "名前 <a@example.jp>", "not-an-address"]) {
      h.sendMail.mockClear();
      await sendMailWithAttachments(config, { to: "a@example.com", subject: "s", text: "t", attachments: [], replyTo: bad });
      const arg = (h.sendMail.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
      expect(arg).not.toHaveProperty("replyTo");
    }
  });

  it("表示名なし(info から送る・今までの送信)は From を素のアドレスのまま", async () => {
    await sendPlainMail(config, { to: "a@example.com", subject: "s", text: "t" });
    const arg = (h.sendMail.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(arg.from).toBe("info@example.jp");
    expect(arg).not.toHaveProperty("replyTo");
  });

  it("差し替えた送り口にも、除いた後の値が渡る", async () => {
    const seen = vi.fn(async () => {});
    setMailSenderForTest(seen);
    await sendMailWithAttachments(config, {
      to: "a@example.com", subject: "s", text: "t", attachments: [], fromName: "山田\r\n\"", replyTo: "bad, x@example.jp",
    });
    const mail = (seen.mock.calls[0] as unknown[])[1] as Record<string, unknown>;
    expect(mail.fromName).toBe("山田");
    expect(mail).not.toHaveProperty("replyTo");
  });
});
