import nodemailer from "nodemailer";
import type { MailSendConfig } from "./mail-config";
import { isSingleAddress } from "@/lib/agent-inquiry/material-send-limits";

export interface PlainMail {
  to: string;
  subject: string;
  text: string;
  /**
   * 配信停止の URL(追客メール)。付けると List-Unsubscribe と One-Click(RFC 8058)のヘッダーが付き、
   * Gmail などの「配信停止」ボタンから止められる。https で改行・空白・山かっこを含まないものだけ(それ以外は付けない)。
   */
  listUnsubscribeUrl?: string;
  /**
   * 差出人の表示名(取引の書類を送る=「山田（会社名）」)。アドレスは必ずメール設定の From のまま(なりすましにしない)。
   * 送る前に改行・二重引用符・山かっこを除く(ヘッダ注入の多層防御)。空になれば付けない。
   */
  fromName?: string;
  /** 返信先(1件の正しい形のアドレスだけ。それ以外は付けない)。 */
  replyTo?: string;
}
export interface MailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}
export interface AttachmentMail extends PlainMail {
  attachments: MailAttachment[];
}
export type SendResult = { ok: true } | { ok: false; code: string | null };

type Sender = (config: MailSendConfig, mail: PlainMail | AttachmentMail) => Promise<void>;
let senderOverride: Sender | null = null;

// テスト専用の差し替え口(本番コードから呼ばない)。
export function setMailSenderForTest(fn: Sender | null): void {
  senderOverride = fn;
}

const CODE_RE = /^[A-Z][A-Z0-9_]{1,40}$/;
export function safeErrorCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && CODE_RE.test(code) ? code : null;
}

const realSender: Sender = async (config, mail) => {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // STARTTLS(secure=false)は「機会的アップグレード」任せにしない。
    // サーバーが STARTTLS を広告しない(または攻撃者に剥がされた)場合は
    // 平文のまま送らず、必ず失敗させる(fail closed)。
    requireTLS: !config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  await transporter.sendMail({
    from: mail.fromName ? { name: mail.fromName, address: config.from } : config.from,
    ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    ...("attachments" in mail ? { attachments: mail.attachments } : {}),
    ...listUnsubscribeHeaders(mail.listUnsubscribeUrl),
  });
};

/** 配信停止のヘッダー(付けられる URL のときだけ)。nodemailer の list.unsubscribe が `<URL>` の形にする。 */
export function listUnsubscribeHeaders(url: string | undefined): Record<string, unknown> {
  if (!url || !/^https:\/\/[^\s<>]+$/.test(url)) return {};
  return {
    list: { unsubscribe: { url, comment: "Unsubscribe" } },
    headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
}

// 1通送る。throw しない。件名の改行は除く(ヘッダ注入の多層防御)。
// ⚠失敗の message は SMTP 応答・宛先を含み得るので出さない(name/code の許可リストだけ)。
export async function sendPlainMail(config: MailSendConfig, mail: PlainMail): Promise<SendResult> {
  return sendSafely(config, {
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    ...(mail.listUnsubscribeUrl ? { listUnsubscribeUrl: mail.listUnsubscribeUrl } : {}),
    ...(mail.fromName ? { fromName: mail.fromName } : {}),
    ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
  });
}

/** 添付つきで1通送る(資料送付)。守りは sendPlainMail と同じ。 */
export async function sendMailWithAttachments(config: MailSendConfig, mail: AttachmentMail): Promise<SendResult> {
  return sendSafely(config, mail);
}

/** 差出人の表示名から、ヘッダを壊しうる文字(改行・二重引用符・山かっこ・制御文字)を除く。空なら undefined。 */
export function safeFromName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const v = name.replace(/[\r\n"<>\u0000-\u001f\u007f]+/g, "").trim().slice(0, 120);
  return v === "" ? undefined : v;
}

async function sendSafely(config: MailSendConfig, mail: PlainMail | AttachmentMail): Promise<SendResult> {
  const { fromName, replyTo, ...rest } = mail;
  const name = safeFromName(fromName);
  const reply = replyTo !== undefined && isSingleAddress(replyTo) ? replyTo : undefined;
  const safe = {
    ...rest,
    subject: mail.subject.replace(/[\r\n]+/g, ""),
    ...(name ? { fromName: name } : {}),
    ...(reply ? { replyTo: reply } : {}),
  };
  try {
    await (senderOverride ?? realSender)(config, safe);
    return { ok: true };
  } catch (err) {
    const code = safeErrorCode(err);
    console.error("[mail] send failed", { name: err instanceof Error ? err.name : "Unknown", code });
    return { ok: false, code };
  }
}
