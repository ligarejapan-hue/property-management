"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { markSaleDmInquiryReview, type SaleDmInquiryReview } from "@/lib/api-client";
import { formatLpRecaptchaScore, lpRecaptchaUnverifiedLabel, lpSpamReasonLabel } from "@/lib/sale-dm-letter/lp-recaptcha-shared";

/**
 * 広告用の公開ページの申込の営業よけの様子(2026-12-14 発注者): 要確認の理由・reCAPTCHA の点数・未確認の印と、
 * 1件ごとの「通常に戻す」「要確認にする」。権限はサーバー(review route)で確かめる=権限が無ければエラーを行に出す。
 * 戻しても受付メール・追客メールはあとから始めない(画面にもそう書く)。
 */
export function InquiryReviewLine({ inquiryId, review, onChanged }: {
  inquiryId: string;
  review: SaleDmInquiryReview;
  onChanged: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const mark = async (to: "normal" | "suspect") => {
    setBusy(true);
    setError(null);
    try {
      await markSaleDmInquiryReview(inquiryId, to);
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "切り替えられませんでした");
    } finally {
      setBusy(false);
    }
  };

  const reason = lpSpamReasonLabel(review.spamReason, review.recaptchaScore);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2" data-inquiry-review={review.spamSuspect ? "suspect" : "normal"}>
      {review.spamSuspect ? (
        <span className="inline-flex items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950/40 dark:text-red-300">
          要確認 ・ 迷惑送信の疑い（{reason}）
        </span>
      ) : review.spamReason ? (
        <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-300">
          通常に戻し済み（{reason}）
        </span>
      ) : null}
      {review.recaptchaUnverified ? (
        <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          reCAPTCHA未確認（{lpRecaptchaUnverifiedLabel(review.recaptchaUnverified)}）
        </span>
      ) : null}
      {typeof review.recaptchaScore === "number" ? (
        <span className="text-xs text-gray-500">reCAPTCHA点数 {formatLpRecaptchaScore(review.recaptchaScore)}</span>
      ) : null}
      <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void mark(review.spamSuspect ? "normal" : "suspect")}>
        {review.spamSuspect ? "通常に戻す" : "要確認にする"}
      </Button>
      {/* 受付メールを止めたのは「点数が低くて要確認で記録した」申込だけ(記録の時点で skipped・lp-public-record.ts)。
          あとから手で要確認にした申込は、受付メールを送ったあとのことがある=この一言は出さない(@codex #843 P2)。
          送ったかどうかは受付メールの札(inquiry-list.tsx)が実際の状態で出す。 */}
      {review.spamReason === "recaptcha_low" ? (
        <span className="text-xs text-gray-500">点数が低かったため受付メールは送っていません(通常に戻しても、あとから送りません)</span>
      ) : null}
      {error ? <p className="w-full text-xs text-red-600" role="alert">{error}</p> : null}
    </div>
  );
}
