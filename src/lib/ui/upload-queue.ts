/**
 * 画面の動きの改善 P4-2(M21): まとめて送るときの、ファイルごとの進み具合の決まり。
 *
 * - 送り方は今のまま(1件ずつ順に送る・失敗の扱いも各画面の今のまま)。ここは見せ方だけ。
 * - ⚠ファイル名は持たない(PDF は謄本かもしれず、名前に所有者名が入り得る)。行は「何件目」と状態だけ。
 * - 今の送り方(fetch)は送った量が分からないので、割合は出さない。
 */
export type UploadItemStatus = "waiting" | "sending" | "done" | "failed" | "skipped";

export const UPLOAD_STATUS_LABEL: Record<UploadItemStatus, string> = {
  waiting: "待ち",
  sending: "送っています",
  done: "済み",
  failed: "失敗",
  skipped: "取りやめ",
};

/** 1件だけのときは行を出さない(今の「アップロード中」の文言で足りる)。 */
export function startUploadQueue(total: number): UploadItemStatus[] | null {
  if (!Number.isInteger(total) || total <= 1) return null;
  return Array.from({ length: total }, () => "waiting" as const);
}

/** i 件目(0 から)の状態を変えた新しい並び。範囲の外・null はそのまま返す。 */
export function setUploadStatus(
  queue: readonly UploadItemStatus[] | null,
  index: number,
  status: UploadItemStatus,
): UploadItemStatus[] | null {
  if (queue === null || index < 0 || index >= queue.length) return queue === null ? null : [...queue];
  const next = [...queue];
  next[index] = status;
  return next;
}

/** まだ送っていない分(待ち)を「取りやめ」にする。途中で止まった画面で使う。 */
export function skipWaiting(queue: readonly UploadItemStatus[] | null): UploadItemStatus[] | null {
  if (queue === null) return null;
  return queue.map((s) => (s === "waiting" || s === "sending" ? "skipped" : s));
}

/** 画面の読み上げ用の1行。例「3件中2件済み・1件失敗」。 */
export function uploadQueueSummary(queue: readonly UploadItemStatus[]): string {
  const count = (s: UploadItemStatus) => queue.filter((x) => x === s).length;
  const parts = [`${queue.length}件中${count("done")}件済み`];
  if (count("failed") > 0) parts.push(`${count("failed")}件失敗`);
  if (count("skipped") > 0) parts.push(`${count("skipped")}件取りやめ`);
  return parts.join("・");
}
