/**
 * HP(WordPress)の査定フォームから届く申込の本文の検査(2026-12-23 発注者)。純関数(env/DB 非依存)。
 *
 * 本文は JSON(プラグイン ligare-satei-form-103 1.0.7 が作る):
 *   { v: 1, id: "<投稿ID>", submittedAt: "<ISO 8601>",
 *     name, phone, email, contactPref: "phone"|"email"|"either"|null, contactTime, message, propertyAddress,
 *     sourcePage: "<送信元ページの題名>",
 *     ad: { utm_source, utm_medium, utm_campaign, utm_term, utm_content, gclid, gbraid, wbraid, yclid, oppref },
 *     review: { suspect: boolean, reasons: ["honeypot"|"too_fast"|"no_js"|"recaptcha_low"...],
 *               recaptchaScore: number|null, recaptchaUnverified: "no_key"|"no_token"|...|null },
 *     autoReplySent: boolean }
 *
 * - 入力の項目は LP の申込と同じ検査(inquiry-input.ts の parseInquiryForm・同じ上限)。同意は HP 側で必須(確かめ済み)。
 * - 広告の印は LP と同じ読み方(readAdParams)=クリックIDは許可リストに合うものだけ・utm は制御文字を落として200字まで。
 * - 決まった形でない値(数字でない番号・知らない理由など)は落とすか、申込ごと受けない(invalid)。
 * - 戻り値の invalid には理由を持たせない(受け口は外へ「受け付けられません」だけを返す・監査にも中身は書かない)。
 */
import { createHash } from "node:crypto";
import { parseInquiryForm, type InquiryInput } from "@/lib/sale-dm-letter/inquiry-input";
import { readAdParams, AD_PARAM_KEYS, type AdParams } from "@/lib/sale-dm-letter/lp-public";
import { isLpRecaptchaUnverifiedReason, type LpSpamReason } from "@/lib/sale-dm-letter/lp-recaptcha-shared";
import type { LpInquiryReview } from "@/lib/sale-dm-letter/lp-recaptcha";

/** 本文の上限(LP の申込と同じ 32KB)。 */
export const HP_INQUIRY_MAX_BODY_BYTES = 32 * 1024;
export const HP_SOURCE_PAGE_MAX = 200;

/**
 * 送信元ページの題名を、連絡先が紛れていない形のときだけ返す(@codex #888 P1)。HP のフォームの隠し欄は
 * ブラウザが書き換えられる=署名があっても中身は信用できない文字。「@」を含む・区切り(空白 - . _ ( ) /)を除いて
 * 数字が10桁以上続く(電話番号の形)ものは null(保存しない)。HP 側も 1.0.7 で本物のページの題名を送る。
 */
export function safeHpSourcePage(v: string): string | null {
  if (v === "" || v.includes("@")) return null;
  if (/[0-9]{10,}/.test(v.replace(/[\s\-._()/]/g, ""))) return null;
  return v;
}
/** 投稿ID(数字だけ・20桁まで)。 */
const EXTERNAL_ID_RE = /^[1-9][0-9]{0,19}$/;
/** 受け付ける申込の時刻: 今から7日前まで(HP は24時間で送り直しを諦める)・10分先まで(時計のずれ)。 */
export const HP_SUBMITTED_AT_MAX_AGE_MS = 7 * 24 * 3_600_000;
export const HP_SUBMITTED_AT_MAX_AHEAD_MS = 10 * 60_000;

/** HP が送る疑いの理由 → DB の spam_reason(優先の高い順に1つだけ入れる)。 */
const HP_REASON_TO_SPAM: ReadonlyArray<readonly [string, LpSpamReason]> = [
  ["honeypot", "hp_honeypot"],
  ["too_fast", "hp_too_fast"],
  ["no_js", "hp_no_js"],
  ["recaptcha_low", "recaptcha_low"],
];
const HP_REASONS: ReadonlySet<string> = new Set(HP_REASON_TO_SPAM.map(([k]) => k));

export interface HpInquiryValue {
  externalId: string;
  submittedAt: Date;
  input: InquiryInput;
  ad: AdParams;
  sourcePage: string | null;
  review: LpInquiryReview;
  /** HP が申込者へ自動返信を送ったか(要確認でないときだけ true になり得る)。 */
  autoReplySent: boolean;
  /** 中身の指紋(同じ番号で中身の違う要求を見分ける)。 */
  fingerprint: string;
}

export type HpInquiryParse = { kind: "ok"; value: HpInquiryValue } | { kind: "invalid"; externalId: string | null };

const CONTROL_ALL = /[\u0000-\u001f\u007f]/g;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 文字列か null(無い)だけを受ける。それ以外の型は undefined=形が違う。 */
function strOrNull(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return typeof v === "string" ? v : undefined;
}

export function parseHpInquiryPayload(raw: unknown, nowMs: number): HpInquiryParse {
  if (!isPlainObject(raw)) return { kind: "invalid", externalId: null };
  const externalId = typeof raw.id === "string" && EXTERNAL_ID_RE.test(raw.id) ? raw.id : null;
  if (raw.v !== 1 || externalId === null) return { kind: "invalid", externalId };
  const bad = { kind: "invalid" as const, externalId };

  // 申込の時刻(HP が保存した時刻)。形が違う・古すぎる・先すぎるは受けない。
  if (typeof raw.submittedAt !== "string" || raw.submittedAt.length > 40) return bad;
  const submittedMs = Date.parse(raw.submittedAt);
  if (!Number.isFinite(submittedMs)) return bad;
  if (submittedMs < nowMs - HP_SUBMITTED_AT_MAX_AGE_MS || submittedMs > nowMs + HP_SUBMITTED_AT_MAX_AHEAD_MS) return bad;

  // 入力の項目(LP と同じ検査)。
  const fields: Record<string, string | null> = {};
  for (const key of ["name", "phone", "email", "contactPref", "contactTime", "message", "propertyAddress"] as const) {
    const v = strOrNull(raw[key]);
    if (v === undefined) return bad;
    fields[key] = v;
  }
  // 同意は HP のフォームで必須(送られた申込は同意済み)。honeypot は HP 側の判定を review で受け取る(ここでは捨てない)。
  const parsed = parseInquiryForm((k) => (k === "consent" ? "yes" : k in fields ? fields[k] : null));
  if (parsed.kind !== "ok") return bad;

  // 送信元ページの題名(1行・200字まで・空は null)。
  const pageRaw = strOrNull(raw.sourcePage);
  if (pageRaw === undefined) return bad;
  const page = (pageRaw ?? "").normalize("NFKC").replace(CONTROL_ALL, "").replace(/\s+/g, " ").trim();
  if ([...page].length > HP_SOURCE_PAGE_MAX) return bad;

  // 広告の印(LP と同じ読み方)。無い・文字列でないものは無いものとして扱う。
  const adRaw = raw.ad === undefined || raw.ad === null ? {} : raw.ad;
  if (!isPlainObject(adRaw)) return bad;
  const adKeys: ReadonlySet<string> = new Set(AD_PARAM_KEYS.map(([q]) => q));
  const ad = readAdParams((k) => (adKeys.has(k) && typeof adRaw[k] === "string" ? (adRaw[k] as string) : null));

  // 迷惑送信の疑いの判定(HP 側)。
  if (!isPlainObject(raw.review) || typeof raw.review.suspect !== "boolean") return bad;
  const reasons = Array.isArray(raw.review.reasons) ? raw.review.reasons.filter((r): r is string => typeof r === "string" && HP_REASONS.has(r)) : [];
  const suspect = raw.review.suspect;
  const scoreRaw = raw.review.recaptchaScore;
  const recaptchaScore = typeof scoreRaw === "number" && Number.isFinite(scoreRaw) && scoreRaw >= 0 && scoreRaw <= 1 ? scoreRaw : null;
  const unverifiedRaw = raw.review.recaptchaUnverified;
  const recaptchaUnverified = isLpRecaptchaUnverifiedReason(unverifiedRaw) ? unverifiedRaw : null;
  let spamReason: LpSpamReason | null = null;
  if (suspect) {
    spamReason = HP_REASON_TO_SPAM.find(([k]) => reasons.includes(k))?.[1] ?? "hp_flagged";
  }
  const review: LpInquiryReview = { spamSuspect: suspect, spamReason, recaptchaScore, recaptchaUnverified };

  if (typeof raw.autoReplySent !== "boolean") return bad;
  // 要確認の申込には HP も自動返信を送らない(送ったと言ってきても送っていない扱い=追客を始めない)。
  const autoReplySent = raw.autoReplySent && !suspect && parsed.value.email !== null;

  const value: Omit<HpInquiryValue, "fingerprint"> = {
    externalId,
    submittedAt: new Date(submittedMs),
    input: parsed.value,
    ad,
    sourcePage: safeHpSourcePage(page),
    review,
    autoReplySent,
  };
  return { kind: "ok", value: { ...value, fingerprint: hpInquiryFingerprint(value) } };
}

/** 中身の指紋(決まった順で並べた配列の JSON の sha256)。時刻は ms にそろえる。 */
export function hpInquiryFingerprint(v: Omit<HpInquiryValue, "fingerprint">): string {
  const i = v.input;
  const canonical = [
    v.externalId,
    v.submittedAt.getTime(),
    i.name, i.phone, i.email, i.contactPref, i.contactTime, i.message, i.propertyAddress,
    v.sourcePage,
    AD_PARAM_KEYS.map(([, f]) => v.ad[f]),
    v.review.spamSuspect, v.review.spamReason, v.review.recaptchaScore, v.review.recaptchaUnverified,
    v.autoReplySent,
  ];
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex");
}
