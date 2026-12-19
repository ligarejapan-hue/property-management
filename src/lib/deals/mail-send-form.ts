import { DEAL_MAIL_LIMITS, isSingleAddress } from "./mail-send-limits";

/**
 * 取引の書類を「メールで送る」小窓の決まり(画面で読んでよい=サーバー専用のものを読まない)。
 */

/** 宛先を1つ足す(前後の空白を除く・正しい形・同じ宛先は大文字小文字を区別せずに足さない・上限まで)。 */
export function addRecipient(
  list: readonly string[],
  raw: string,
  max: number,
): { list: string[]; error: string | null } {
  const v = raw.trim().replace(/[,;、]+$/, "").trim();
  if (v === "") return { list: [...list], error: null };
  if (!isSingleAddress(v)) return { list: [...list], error: "メールアドレスの形が正しくありません" };
  if (list.some((x) => x.toLowerCase() === v.toLowerCase())) return { list: [...list], error: "同じ宛先がもう入っています" };
  if (list.length >= max) return { list: [...list], error: `一度に送れるのは ${max} 人までです` };
  return { list: [...list, v], error: null };
}

export interface DealMailFormFile {
  id: string;
  /** 書類は記録に大きさが無い=null(送るときに確かめる)。 */
  fileSize: number | null;
  warning: string | null;
}

/** 小窓の状態(選んだ数・合計・注意・送れるか)。 */
export function dealMailFormState(s: {
  documents: DealMailFormFile[];
  attachments: DealMailFormFile[];
  pickedDocs: string[];
  pickedAtts: string[];
  recipients: string[];
  subject: string;
  body: string;
  mailConfigured: boolean;
  maxTotalBytes: number;
  maxFiles: number;
  maxRecipients: number;
  busy: boolean;
}) {
  const chosen = [
    ...s.documents.filter((f) => s.pickedDocs.includes(f.id)),
    ...s.attachments.filter((f) => s.pickedAtts.includes(f.id)),
  ];
  const total = chosen.reduce((sum, f) => sum + (f.fileSize ?? 0), 0);
  const hasUnknownSize = chosen.some((f) => f.fileSize == null);
  const tooLarge = total > s.maxTotalBytes;
  const tooMany = chosen.length > s.maxFiles;
  const tooManyRecipients = s.recipients.length > s.maxRecipients;
  const warnings = [...new Set(chosen.flatMap((f) => (f.warning ? f.warning.split(" / ") : [])))];
  const subjectTooLong = s.subject.trim().length > DEAL_MAIL_LIMITS.subject;
  const bodyTooLong = s.body.length > DEAL_MAIL_LIMITS.body;
  const canSend =
    s.mailConfigured &&
    chosen.length > 0 &&
    s.recipients.length > 0 &&
    !tooManyRecipients &&
    s.recipients.every(isSingleAddress) &&
    !tooLarge &&
    !tooMany &&
    !subjectTooLong &&
    !bodyTooLong &&
    s.subject.trim() !== "" &&
    s.body.trim() !== "" &&
    !s.busy;
  return { chosenCount: chosen.length, total, hasUnknownSize, tooLarge, tooMany, tooManyRecipients, subjectTooLong, bodyTooLong, warnings, canSend };
}

/**
 * サーバーが「送っていない」とはっきり返したコード。これ以外(通信切れ・中継の時間切れ・500 など)は
 * 送れていることがある=鍵を替えずに押し直してもらう(同じ鍵なら2通目は出ない)。
 */
const DEFINITELY_NOT_SENT: ReadonlySet<string> = new Set([
  "SEND_FAILED",
  "NOT_SELECTABLE",
  "TOO_LARGE",
  "NO_FILES",
  "TOO_MANY",
  "INVALID_ADDRESS",
  "NO_RECIPIENTS",
  "TOO_MANY_RECIPIENTS",
  "DUPLICATE_RECIPIENT",
  "MAIL_NOT_CONFIGURED",
  "FILE_UNAVAILABLE",
  "VALIDATION_ERROR",
  "FORBIDDEN",
  "NOT_FOUND",
  "CLIENT_TOKEN_MISMATCH",
]);

export function afterDealSendError(code: string | null): { renewToken: boolean; unknown: boolean } {
  const definite = code != null && DEFINITELY_NOT_SENT.has(code);
  return { renewToken: definite, unknown: !definite };
}

export type DealMailResultState = "sent" | "failed" | "unknown" | "sending";
export const DEAL_MAIL_STATE_LABEL: Record<DealMailResultState, string> = {
  sent: "送信済み",
  failed: "送れなかった",
  unknown: "届いたか分かりません",
  sending: "送信中",
};

/** 送れなかった宛先(もう一度送る対象)。届いたか分からない宛先は入れない(2通目になりうる)。 */
export function failedRecipients(results: readonly { to: string; state: DealMailResultState }[]): string[] {
  return results.filter((r) => r.state === "failed").map((r) => r.to);
}
