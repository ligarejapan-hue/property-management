/**
 * 取引の書類をメールで送るときの上限と、画面でもサーバーでも使う確かめ(画面で読んでよい)。
 * ⚠ここに認可・DB・保存先の import を足さない(画面に入って本番の build が落ちる)。
 * 上限(合計 20MB・20 ファイル・件名・本文の長さ)は資料送付と同じ値を使う(20MB は下げない=発注者決定)。
 */
export { MATERIAL_SEND_LIMITS as DEAL_MAIL_LIMITS, MATERIAL_SEND_LIMIT_LABEL as DEAL_MAIL_LIMIT_LABEL, isSingleAddress } from "@/lib/agent-inquiry/material-send-limits";

/**
 * 一度に送れる宛先の数(1人ずつ別のメール=宛先の数だけ順に送る+自分への控え1通)。
 * ⚠中継(nginx の例 deploy/nginx/property-management.conf.example)の待ち時間は、ふつうの道で 60 秒。
 *   20MB の添付を1通ずつ送ると1通に数秒〜十数秒かかる=60 秒に収まるよう 5 人まで(300 秒以上なら 10 人にできる)。
 */
export const DEAL_MAIL_MAX_RECIPIENTS = 5;
