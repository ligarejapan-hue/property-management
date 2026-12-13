/**
 * 広告用の公開ページ(/lp/<公開名>)の reCAPTCHA v3 の確認(2026-12-14 発注者依頼・承認済み)。**サーバー専用**。
 *
 * - キーは env の RECAPTCHA_SITE_KEY / RECAPTCHA_SECRET_KEY(値は発注者が app.env に入れる・HP と同じキー)。
 *   どちらかが無い・形が違う=使わない(ページに読み込みを出さない・受け口は「キーなし=未確認」で通常の扱い)。
 * - Google(siteverify)へは secret と response だけを送る(端末の IP は送らない)。5秒で打ち切る。
 * - 秘密キー・券・Google の返事の生の文字は、ログ・監査・DB・画面に出さない(結果は決まった値だけ)。
 * - 課金は設定しない方針(無料枠のみ・2026-12-14 発注者)。無料枠を超えたときなどで点数が返らなければ「未確認」=通常の扱い。
 */
import {
  isSafeRecaptchaSiteKey,
  LP_RECAPTCHA_ACTION,
  LP_RECAPTCHA_THRESHOLD,
  type LpRecaptchaUnverifiedReason,
  type LpSpamReason,
} from "./lp-recaptcha-shared";

export const LP_RECAPTCHA_VERIFY_URL = "https://www.google.com/recaptcha/api/siteverify";
export const LP_RECAPTCHA_TIMEOUT_MS = 5_000;
/** 券の長さの上限(実物は 2,000 字前後)。超える・形が違う券は Google に送らない。 */
const TOKEN_MAX = 4_000;
const TOKEN_RE = /^[A-Za-z0-9_-]+$/;

export interface LpRecaptchaKeys {
  siteKey: string;
  secret: string;
}

type Env = Record<string, string | undefined>;

/** 両方そろっていて形が合うときだけ返す。 */
export function readLpRecaptchaKeys(env: Env = process.env): LpRecaptchaKeys | null {
  const siteKey = (env.RECAPTCHA_SITE_KEY ?? "").trim();
  const secret = (env.RECAPTCHA_SECRET_KEY ?? "").trim();
  if (!isSafeRecaptchaSiteKey(siteKey) || secret.length === 0) return null;
  return { siteKey, secret };
}

/** ページに出すサイトキー(キーが使えないときは null=読み込み・マークの代わりの一文を出さない)。 */
export function lpRecaptchaSiteKey(env: Env = process.env): string | null {
  return readLpRecaptchaKeys(env)?.siteKey ?? null;
}

export type LpRecaptchaResult =
  | { state: "ok" | "low"; score: number }
  | { state: "unverified"; reason: LpRecaptchaUnverifiedReason };

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

/** 券を Google に確かめる。失敗は投げずに「未確認」で返す(受け付けは止めない)。 */
export async function verifyLpRecaptcha(input: {
  token: string | null;
  keys: LpRecaptchaKeys | null;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Promise<LpRecaptchaResult> {
  if (!input.keys) return { state: "unverified", reason: "no_key" };
  const token = (input.token ?? "").trim();
  if (token === "") return { state: "unverified", reason: "no_token" };
  if (token.length > TOKEN_MAX || !TOKEN_RE.test(token)) return { state: "unverified", reason: "bad_token" };

  const doFetch: FetchLike = input.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  let data: unknown;
  try {
    const res = await doFetch(LP_RECAPTCHA_VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ secret: input.keys.secret, response: token }).toString(),
      signal: AbortSignal.timeout(input.timeoutMs ?? LP_RECAPTCHA_TIMEOUT_MS),
    });
    if (!res.ok) return { state: "unverified", reason: "network" };
    data = await res.json();
  } catch {
    return { state: "unverified", reason: "network" };
  }
  return judgeLpRecaptchaResponse(data);
}

/** Google の返事を決まった値に直す純関数(返事の文字は持ち出さない)。 */
export function judgeLpRecaptchaResponse(data: unknown): LpRecaptchaResult {
  if (typeof data !== "object" || data === null) return { state: "unverified", reason: "google_error" };
  const d = data as { success?: unknown; action?: unknown; score?: unknown };
  if (d.success !== true) return { state: "unverified", reason: "google_error" };
  if (d.action !== LP_RECAPTCHA_ACTION) return { state: "unverified", reason: "wrong_action" };
  if (typeof d.score !== "number" || !Number.isFinite(d.score) || d.score < 0 || d.score > 1) {
    return { state: "unverified", reason: "no_score" };
  }
  return { state: d.score < LP_RECAPTCHA_THRESHOLD ? "low" : "ok", score: d.score };
}

/** 申込の行に入れる値(dm_inquiries の4列)。 */
export interface LpInquiryReview {
  spamSuspect: boolean;
  spamReason: LpSpamReason | null;
  recaptchaScore: number | null;
  recaptchaUnverified: LpRecaptchaUnverifiedReason | null;
}

export function lpInquiryReviewOf(r: LpRecaptchaResult): LpInquiryReview {
  if (r.state === "unverified") return { spamSuspect: false, spamReason: null, recaptchaScore: null, recaptchaUnverified: r.reason };
  return {
    spamSuspect: r.state === "low",
    spamReason: r.state === "low" ? "recaptcha_low" : null,
    recaptchaScore: r.score,
    recaptchaUnverified: null,
  };
}
