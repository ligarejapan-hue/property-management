/**
 * 申込のその後の段階(広告の成約データを送り返す準備 Phase 1・2026-12-20 発注者)。純関数だけ(画面・API の両方から読む)。
 *  - 段階は3つ: 査定実施・媒介契約・成約。段階ごとに日時を残す(先へ進んでも前の日時は消さない=Google 広告へは
 *    段階ごとに1件ずつ送るため)。
 *  - 登録ミスは画面から直す(日時を入れ直す)・消す(null)ができる。
 *  - Google 広告のコンバージョン名はアプリ内で固定(設定欄は作らない・発注者決定)。広告管理画面でも同じ名前で作る。
 */

export const INQUIRY_STAGES = ["appraised", "mediation", "closed"] as const;
export type InquiryStage = (typeof INQUIRY_STAGES)[number];

/** 段階 → 申込の表の列(Prisma の項目名)。 */
export const INQUIRY_STAGE_FIELD = {
  appraised: "appraisedAt",
  mediation: "mediationAt",
  closed: "closedAt",
} as const satisfies Record<InquiryStage, string>;
export type InquiryStageField = (typeof INQUIRY_STAGE_FIELD)[InquiryStage];

/** 画面の表示名 = Google 広告のコンバージョン名(固定)。 */
export const INQUIRY_STAGE_LABEL: Record<InquiryStage, string> = {
  appraised: "査定実施",
  mediation: "媒介契約",
  closed: "成約",
};

export type InquiryStageTimes = Record<InquiryStageField, Date | null>;

/** 未来すぎる日時を断る余裕(端末の時計のずれ)。 */
export const STAGE_FUTURE_SKEW_MS = 10 * 60_000;

export type StageAtCheck = { ok: true } | { ok: false; reason: "before_submitted" | "future" };

/**
 * 段階の日時として受け付けてよいか。
 *  - 申込より前は断る(広告のクリック→申込→段階の順でないと、Google 広告はその成果を取り込めない)。
 *  - 今より先(10分の余裕を超える)は断る(打ち間違いの防止)。
 */
export function checkStageAt(at: Date, submittedAt: Date, now: Date): StageAtCheck {
  if (at.getTime() < submittedAt.getTime()) return { ok: false, reason: "before_submitted" };
  if (at.getTime() > now.getTime() + STAGE_FUTURE_SKEW_MS) return { ok: false, reason: "future" };
  return { ok: true };
}

/**
 * 画面の日時は分までしか持てない(秒は 00 になる)。申込と同じ分を入れたときに、秒の差だけで
 * 「申込より前」と断らないよう、申込の日時そのものに合わせる(2027-01-02 実機確認)。
 * 申込の秒を切り捨てて比べる形にはしない(段階が申込より前の時刻で残ると、Google 広告が取り込めない)。
 * 分が違えばそのまま返す(1分でも前なら checkStageAt が断る)。
 */
export function alignStageAtToSubmitted(at: Date, submittedAt: Date): Date {
  const minute = (d: Date) => Math.floor(d.getTime() / 60_000);
  return at.getTime() < submittedAt.getTime() && minute(at) === minute(submittedAt) ? submittedAt : at;
}

export const STAGE_AT_ERROR_MESSAGES: Record<"before_submitted" | "future", string> = {
  before_submitted: "申込の日時より前にはできません",
  future: "今より先の日時にはできません",
};

/** 段階の日時を日本時間の「yyyy-MM-dd HH:mm:ss」にする(Google 広告の Conversion Time の形・タイムゾーンは別の行で Asia/Tokyo)。 */
export function formatJstSeconds(d: Date): string {
  const j = new Date(d.getTime() + 9 * 3_600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${j.getUTCFullYear()}-${p(j.getUTCMonth() + 1)}-${p(j.getUTCDate())} ${p(j.getUTCHours())}:${p(j.getUTCMinutes())}:${p(j.getUTCSeconds())}`;
}

/** 画面の日時入力(datetime-local の「yyyy-MM-ddTHH:mm」)を日本時間として読む。形が違えば null。 */
export function parseJstLocalInput(v: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, da, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || da < 1 || da > 31 || h > 23 || mi > 59) return null;
  const t = Date.UTC(y, mo - 1, da, h - 9, mi);
  const d = new Date(t);
  // 2月30日などの存在しない日付は Date が繰り上げる=元の値と合わなければ断る。
  const back = new Date(t + 9 * 3_600_000);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== da) return null;
  return d;
}

/** 日時を datetime-local の初期値(日本時間「yyyy-MM-ddTHH:mm」)にする。 */
export function toJstLocalInput(d: Date): string {
  return formatJstSeconds(d).slice(0, 16).replace(" ", "T");
}
