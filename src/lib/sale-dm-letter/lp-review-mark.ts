/**
 * 公開ページの申込の「通常に戻す」「要確認にする」の中身(純関数・営業よけ 2026-12-14)。
 * - 通常に戻す: 要確認の印だけ外す。理由(spam_reason)は残す=一覧で「通常に戻し済み(元の理由)」と分かる。
 * - 要確認にする: 印を付ける。理由が無ければ manual(手で要確認にした)。元の理由があればそのまま。
 */
import type { LpSpamReason } from "./lp-recaptcha-shared";

export interface LpReviewState {
  spamSuspect: boolean;
  spamReason: string | null;
}

export function nextLpReviewData(
  current: LpReviewState,
  to: "normal" | "suspect",
): { changed: boolean; data: { spamSuspect: boolean; spamReason: string | null } } {
  if (to === "normal") {
    return { changed: current.spamSuspect, data: { spamSuspect: false, spamReason: current.spamReason } };
  }
  const reason: string = current.spamReason ?? ("manual" satisfies LpSpamReason);
  return { changed: !current.spamSuspect || current.spamReason === null, data: { spamSuspect: true, spamReason: reason } };
}
