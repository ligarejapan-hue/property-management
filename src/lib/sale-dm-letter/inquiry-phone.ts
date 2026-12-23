/**
 * 電話で受けた申込を手で登録するときの「受けた日時」の決まり(2026-12-24)。
 * - 先の日時は不可(時計のずれを見て5分まで)・1年より前も不可(打ち間違いを防ぐ)。
 * ⚠このファイルは何も import しない(画面とサーバーの両方から読む)。
 */
export const PHONE_RECEIVED_AT_MAX_PAST_MS = 366 * 24 * 60 * 60 * 1000;
export const PHONE_RECEIVED_AT_MAX_FUTURE_MS = 5 * 60 * 1000;

export type PhoneReceivedAtError = "invalid" | "future" | "too_old";

export const PHONE_RECEIVED_AT_ERROR_MESSAGES: Readonly<Record<PhoneReceivedAtError, string>> = {
  invalid: "受けた日時をご確認ください。",
  future: "受けた日時に、これから先の日時は入れられません。",
  too_old: "受けた日時は、1年以内の日時を入れてください。",
};

export function checkPhoneReceivedAt(at: Date, now: Date): { ok: true } | { ok: false; reason: PhoneReceivedAtError } {
  const t = at.getTime();
  if (!Number.isFinite(t)) return { ok: false, reason: "invalid" };
  if (t > now.getTime() + PHONE_RECEIVED_AT_MAX_FUTURE_MS) return { ok: false, reason: "future" };
  if (t < now.getTime() - PHONE_RECEIVED_AT_MAX_PAST_MS) return { ok: false, reason: "too_old" };
  return { ok: true };
}
