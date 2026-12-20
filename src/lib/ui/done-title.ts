/**
 * 画面の動きの改善 P1b(M45): 時間のかかる処理が終わったら、タブの題名の頭に「（完了）」を付ける。
 *
 * ⚠付けるのは決まった印だけ。住所・所有者名・件数などは題名に入れない
 *   (タブの題名は画面共有・ブラウザの履歴・タスクバーに残る)。
 */
export const DONE_TITLE_PREFIX = "（完了）";

/** 頭に「（完了）」を付ける(付いていれば何もしない)。 */
export function withDonePrefix(title: string): string {
  return title.startsWith(DONE_TITLE_PREFIX) ? title : `${DONE_TITLE_PREFIX}${title}`;
}

/** 頭の「（完了）」を外す。 */
export function withoutDonePrefix(title: string): string {
  return title.startsWith(DONE_TITLE_PREFIX) ? title.slice(DONE_TITLE_PREFIX.length) : title;
}
