/**
 * 個人ごとの API トークンの値(純関数・2026-12-25 発注者=iPhone のショートカットから間取り図を送る)。
 *
 * - 値は `pmt_` + 32バイトの乱数(base64url・43文字)。推測できない長さにする。
 * - DB には SHA-256 の値だけを置く(元の値は作ったときに1回見せるだけ=二度と出せない)。
 *   乱数が十分長いので、パスワードのような遅いハッシュは要らない(探すときに一意の値で引ける)。
 * - 一覧で見分けるために、頭の8文字(`pmt_` + 4文字)だけを別に置く。これだけでは使えない。
 */
import { createHash, randomBytes } from "node:crypto";
import { API_TOKEN_NAME_MAX } from "./limits";

export const API_TOKEN_PREFIX = "pmt_";
const TOKEN_BODY_BYTES = 32;
/** base64url の 32 バイト = 43 文字。 */
const TOKEN_PATTERN = /^pmt_[A-Za-z0-9_-]{43}$/;
/** 一覧に出す頭の文字数(`pmt_` を含む)。 */
const DISPLAY_PREFIX_LENGTH = 8;

export { API_TOKEN_NAME_MAX, MAX_ACTIVE_API_TOKENS_PER_USER } from "./limits";

/** 新しいトークンの値を作る。 */
export function generateApiToken(): string {
  return API_TOKEN_PREFIX + randomBytes(TOKEN_BODY_BYTES).toString("base64url");
}

/** DB に置く値(SHA-256 の16進)。 */
export function hashApiToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** 一覧で見分けるための頭の文字(例: `pmt_AbCd`)。 */
export function apiTokenDisplayPrefix(token: string): string {
  return token.slice(0, DISPLAY_PREFIX_LENGTH);
}

/** 形だけを確かめる(DB を引く前に、でたらめな値を落とす)。 */
export function isWellFormedApiToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

/**
 * `Authorization` の見出しからトークンを取り出す。`Bearer <値>` 以外・形が違う値は null。
 * ⚠大文字小文字は `Bearer` の語だけ区別しない(ショートカットの入力ゆれ)。値そのものは区別する。
 */
export function parseBearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^\s*bearer\s+(\S+)\s*$/i.exec(header);
  if (!m) return null;
  const value = m[1];
  return isWellFormedApiToken(value) ? value : null;
}

/**
 * 名前を整える(前後の空白を落とす)。空・長すぎ・制御文字入りは null。
 */
export function normalizeApiTokenName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (name.length === 0 || name.length > API_TOKEN_NAME_MAX) return null;
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}
