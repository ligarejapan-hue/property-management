/**
 * 画面の動きの改善 P7(M64・2026-12-22 発注者承認): 通信が切れたら知らせ、つながったら消す。
 *
 * - 見るのはブラウザが知らせる「切れた・つながった」だけ(navigator.onLine と online/offline の合図)。
 *   サーバーを定期的に呼んで確かめることはしない(外部への新しいアクセスを足さない)。
 * - ⚠初版は知らせるだけ。切れている間に押した保存を、つながったあとで自動で送り直す処理は作らない
 *   (ほかの人の変更とぶつかる・二重に保存される)。文にも「自動で送る」とは書かない。
 * - Wi-Fi にはつながっているがインターネットに出られない、はこの仕組みでは分からない。
 */

/** online=何も出さない / offline=切れている(赤) / back=つながった直後(緑・少しして消す)。 */
export type NetPhase = "online" | "offline" | "back";

/** 今つながっているか・切れていたことがあるか(つながったあと消すまで true)から、出すものを決める。 */
export function netPhase(online: boolean, seenOffline: boolean): NetPhase {
  if (!online) return "offline";
  return seenOffline ? "back" : "online";
}

/** 帯の文(決まった文だけ・物件や人の情報は入れない)。 */
export const NET_NOTICE_TEXT: Record<Exclude<NetPhase, "online">, string> = {
  offline: "通信が切れています。いま保存しても届きません。つながってから、もう一度保存してください。",
  back: "つながりました",
};

/** ブラウザが「つながっている」と言っているか。分からないときは、つながっている扱い(帯を出さない)。 */
export function readOnline(nav: { onLine?: boolean } | undefined): boolean {
  return nav?.onLine !== false;
}

/** 「切れた・つながった」の合図を聞く。戻り値で聞くのをやめる。 */
export function subscribeOnline(target: Pick<EventTarget, "addEventListener" | "removeEventListener">, onChange: () => void): () => void {
  target.addEventListener("online", onChange);
  target.addEventListener("offline", onChange);
  return () => {
    target.removeEventListener("online", onChange);
    target.removeEventListener("offline", onChange);
  };
}
