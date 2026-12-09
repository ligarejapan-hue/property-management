/**
 * 物件の写真のまとめてダウンロードと共有リンク — 画面とサーバーの両方で使う定数と純関数(2026-12-09 発注者)。
 * ⚠サーバー専用の部品を import しない(写真タブからも読む)。
 */
import { docLinkExpiresAt, docLinkExpiresOn } from "@/lib/deals/doc-links/constants";

/** 1回のダウンロード・1本のリンクに入れられる写真の数(12-09 発注者 OK)。 */
export const PHOTO_BATCH_MAX_COUNT = 100;
/** ダウンロードの ?ids=a,b,c を読む(空白・空を除き、重複は1つに)。 */
export function parseIdsParam(raw: string | null): string[] {
  return [...new Set((raw ?? "").split(",").map((s) => s.trim()).filter(Boolean))];
}

/** 1回のダウンロード・1本のリンクの写真の合計の大きさ(12-09 発注者 OK)。ZIP64 を使わずに済む 4GB よりずっと小さい。 */
export const PHOTO_BATCH_MAX_BYTES = 300 * 1024 * 1024;

/** 選べる有効な日数。初めは7日・最長30日(12-09 発注者 OK)。 */
export const PHOTO_SHARE_DAY_CHOICES = [3, 7, 14, 30] as const;
export const PHOTO_SHARE_DEFAULT_DAYS = 7;
export const PHOTO_SHARE_MAX_DAYS = 30;
/** 相手に見せる題名の長さ。 */
export const PHOTO_SHARE_TITLE_MAX = 30;
/** 社内用メモの長さ。 */
export const PHOTO_SHARE_MEMO_MAX = 200;

/** 今日(日本時間)から days 日後の日の終わりまで使える(お客様の書類提出と同じ数え方)。 */
export const photoShareExpiresAt = (now: Date, days: number): Date => docLinkExpiresAt(now, days);
/** 画面と案内文に出す期限の日(日本時間の YYYY-MM-DD)。 */
export const photoShareExpiresOn = (expiresAt: Date): string => docLinkExpiresOn(expiresAt);

export type PhotoShareState = "active" | "expired" | "revoked";
export const PHOTO_SHARE_STATE_LABELS: Record<PhotoShareState, string> = {
  active: "使えます", expired: "期限切れ", revoked: "無効にしました",
};

/** リンクの今の状態。期限ちょうどは切れた扱い。 */
export function photoShareStateOf(share: { revokedAt: Date | null; expiresAt: Date }, now: Date): PhotoShareState {
  if (share.revokedAt) return "revoked";
  return share.expiresAt.getTime() <= now.getTime() ? "expired" : "active";
}

/** 相手に見せる題名の検査。前後の空白を落とし、空は null。改行などの制御文字は不可。 */
export function normalizeShareTitle(raw: unknown): { ok: true; value: string | null } | { ok: false; message: string } {
  if (raw == null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, message: "題名の形が正しくありません" };
  const v = raw.trim();
  if (v === "") return { ok: true, value: null };
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v)) return { ok: false, message: "題名に改行などは入れられません" };
  if ([...v].length > PHOTO_SHARE_TITLE_MAX) return { ok: false, message: `題名は${PHOTO_SHARE_TITLE_MAX}文字までにしてください` };
  return { ok: true, value: v };
}

/** 社内用メモの検査。改行は入れてよい。 */
export function normalizeShareMemo(raw: unknown): { ok: true; value: string | null } | { ok: false; message: string } {
  if (raw == null) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, message: "メモの形が正しくありません" };
  const v = raw.trim();
  if (v === "") return { ok: true, value: null };
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) return { ok: false, message: "メモに使えない文字があります" };
  if ([...v].length > PHOTO_SHARE_MEMO_MAX) return { ok: false, message: `メモは${PHOTO_SHARE_MEMO_MAX}文字までにしてください` };
  return { ok: true, value: v };
}

/** 有効な日数の検査(1〜30 の整数)。 */
export function isValidShareDays(days: unknown): days is number {
  return typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= PHOTO_SHARE_MAX_DAYS;
}

/** 写真の種類 → 拡張子(写真の入口が受け付ける3つ)。それ以外は null=配らない。 */
export function photoExtensionOf(mimeType: string): "jpg" | "png" | "webp" | null {
  const m = mimeType.toLowerCase();
  if (m === "image/jpeg") return "jpg";
  if (m === "image/png") return "png";
  if (m === "image/webp") return "webp";
  return null;
}

/** 連番(2桁・100枚なら3桁)。 */
export const photoSerial = (index: number, total: number): string =>
  String(index + 1).padStart(total >= 100 ? 3 : 2, "0");

/** 1枚・まとめての大きさの上限を確かめる。超えていれば画面に出す文。 */
export function batchLimitError(count: number, totalBytes: number): string | null {
  if (count < 1) return "写真を選んでください";
  if (count > PHOTO_BATCH_MAX_COUNT) return `一度に扱えるのは${PHOTO_BATCH_MAX_COUNT}枚までです(${count}枚を選んでいます)`;
  if (totalBytes > PHOTO_BATCH_MAX_BYTES) return `一度に扱えるのは合計${PHOTO_BATCH_MAX_BYTES / 1024 / 1024}MBまでです。枚数を減らしてください`;
  return null;
}

/** LINE・メールに貼る案内文。会社名・期限・URL だけ(物件の住所・お名前は入れない)。 */
export function photoShareMessage(input: { companyName: string; url: string; expiresOn: string }): string {
  const [, m, d] = input.expiresOn.split("-").map(Number);
  return [
    `お世話になっております。${input.companyName}です。`,
    `写真をお送りします。下のリンクから見て保存できます(${m}月${d}日まで)。`,
    input.url,
  ].join("\n");
}
