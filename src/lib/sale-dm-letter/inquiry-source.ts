/**
 * 査定の申込の出どころ(dm_inquiries.source)。
 *  - dm     = 手紙の QR から開いたご案内ページ(宛先=draft がある)
 *  - public = 広告用の公開ページ /lp/<公開名>(DMの種類=scenario がある・2026-10-20)
 *  - hp     = HP(WordPress)の査定フォーム。HP のサーバーから署名つきで受け取る(宛先も種類も無い・2026-12-23 発注者)
 *  - phone  = 電話で受けた申込を、社内の人が「査定の申込」の画面で手で登録したもの(2026-12-24 発注者)。
 *             社内向けの通知メール・受付メール・追客メールは送らない(受けた本人が登録する)。
 *
 * public・hp・phone は「広告から来た反響」= 段階(査定実施・媒介契約・成約)・どの広告から来たか・Google 広告用の CSV
 * (gclid がある申込だけ=電話の申込は出ない)の対象。要確認(営業よけ)の切り替えは public・hp だけ(isSpamReviewSource)。
 * ⚠このファイルは何も import しない(画面とサーバーの両方から読む)。
 */
export const INQUIRY_SOURCES = ["dm", "public", "hp", "phone"] as const;
export type InquirySource = (typeof INQUIRY_SOURCES)[number];

/** 広告から来た反響の出どころ(段階・CSV・要確認の対象)。 */
export const AD_INTAKE_SOURCES = ["public", "hp", "phone"] as const;
export type AdIntakeSource = (typeof AD_INTAKE_SOURCES)[number];

export function isAdIntakeSource(v: unknown): v is AdIntakeSource {
  return v === "public" || v === "hp" || v === "phone";
}

/** 要確認(営業よけ・reCAPTCHA)の対象=外から届く申込だけ(電話で受けて手で登録した申込は対象外)。 */
export function isSpamReviewSource(v: unknown): v is "public" | "hp" {
  return v === "public" || v === "hp";
}

/** 電話で受けて手で登録した申込の札。 */
export const PHONE_SOURCE_LABEL = "電話";

/** 手で登録した申込の通知メールの状態(送らない=やり直しの対象 pending / failed にも入らない)。 */
export const NOTIFY_NOT_NEEDED = "not_needed";

/** 一覧・通知に出す出どころの札。 */
export const HP_SOURCE_LABEL = "HP 売却ページ";

/** HP の自動返信を HP が自分で送った申込の受付メールの状態(このアプリは受付メールを送らない・追客は始める)。 */
export const AUTO_REPLY_SENT_BY_HP = "sent_by_hp";
/** 受付メールが「届いた」とみなす状態(追客メールの入口・同じアドレスへの受付メールの重複確認)。 */
export const AUTO_REPLY_SENT_STATES = ["sent", AUTO_REPLY_SENT_BY_HP] as const;
