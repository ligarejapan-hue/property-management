/**
 * 査定の申込の出どころ(dm_inquiries.source)。
 *  - dm     = 手紙の QR から開いたご案内ページ(宛先=draft がある)
 *  - public = 広告用の公開ページ /lp/<公開名>(DMの種類=scenario がある・2026-10-20)
 *  - hp     = HP(WordPress)の査定フォーム。HP のサーバーから署名つきで受け取る(宛先も種類も無い・2026-12-23 発注者)
 *
 * public と hp は「広告から来た反響」= 段階(査定実施・媒介契約・成約)・Google 広告用の CSV・要確認の切り替えの対象。
 * ⚠このファイルは何も import しない(画面とサーバーの両方から読む)。
 */
export const INQUIRY_SOURCES = ["dm", "public", "hp"] as const;
export type InquirySource = (typeof INQUIRY_SOURCES)[number];

/** 広告から来た反響の出どころ(段階・CSV・要確認の対象)。 */
export const AD_INTAKE_SOURCES = ["public", "hp"] as const;
export type AdIntakeSource = (typeof AD_INTAKE_SOURCES)[number];

export function isAdIntakeSource(v: unknown): v is AdIntakeSource {
  return v === "public" || v === "hp";
}

/** 一覧・通知に出す出どころの札。 */
export const HP_SOURCE_LABEL = "HP 売却ページ";

/** HP の自動返信を HP が自分で送った申込の受付メールの状態(このアプリは受付メールを送らない・追客は始める)。 */
export const AUTO_REPLY_SENT_BY_HP = "sent_by_hp";
/** 受付メールが「届いた」とみなす状態(追客メールの入口・同じアドレスへの受付メールの重複確認)。 */
export const AUTO_REPLY_SENT_STATES = ["sent", AUTO_REPLY_SENT_BY_HP] as const;
