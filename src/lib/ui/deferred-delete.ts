/**
 * 消したあと5秒は取り消せる(画面の動きの改善 M36・2026-12-24)。
 * 押した時点では画面から隠すだけにして、「元に戻す」の小窓が閉じたときに本当に消す窓口を呼ぶ。
 * - 小窓の「元に戻す」を押した → 何も消さない(onUndo)。
 * - 小窓が閉じた(5秒たった・× で閉じた・ほかの小窓に押し出された) → 消す(run)。
 * - タブを閉じる・再読み込み(pagehide) → その場で keepalive つきで消す(消したつもりの物が戻ってこない)。
 * - 小窓を出せなかった(仕組みが無い画面) → すぐ消す(今までと同じ)。
 * - このタブで別の人がログインした(abandoned) → 消さない(⚠前の人の操作を次の人のログインで送らない)。
 * - 消す窓口が「見つからない」(ほかの人が先に消した) → 消えたものとして扱う(onDone)。ほかの失敗 → onFailed。
 * 一度決まったら(消した・戻した)、あとから来た合図は何もしない。
 * ⚠この関数は React に依存しない(テストで合図の順番を総当たりにする)。
 */

/** closed=5秒たった・× で閉じた・押し出された / abandoned=このタブで別の人がログインした(前の人の操作は送らない)。 */
export type ToastCloseReason = "closed" | "abandoned";

export interface DeferredDeleteHandlers {
  onUndo: () => void;
  onClose: (reason: ToastCloseReason) => void;
}

export interface DeferredDeleteOptions {
  /** 本当に消す。keepalive=タブを閉じるときに送る。 */
  run: (opts: { keepalive: boolean }) => Promise<unknown>;
  /** 小窓を出す。出せたら true。 */
  show: (handlers: DeferredDeleteHandlers) => boolean;
  /** 「元に戻す」を押した=画面に戻す。 */
  onUndo: () => void;
  /** 消えた(見つからないも含む)。 */
  onDone?: () => void;
  /** 消せなかった=画面に戻して知らせる。 */
  onFailed: (err: unknown) => void;
  /** タブを閉じるときの合図を受ける(テストでは差し替える)。戻り値は外す関数。 */
  onPageHide?: (fn: () => void) => () => void;
}

export type DeferredDeleteState = "pending" | "deleting" | "undone";

function defaultPageHide(fn: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}

export function isNotFoundError(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { status?: unknown }).status === 404;
}

export function deferDelete(o: DeferredDeleteOptions): { state: () => DeferredDeleteState } {
  let state: DeferredDeleteState = "pending";
  let detach: () => void = () => {};

  const commit = (keepalive: boolean) => {
    if (state !== "pending") return;
    state = "deleting";
    detach();
    o.run({ keepalive }).then(
      () => o.onDone?.(),
      (err) => (isNotFoundError(err) ? o.onDone?.() : o.onFailed(err)),
    );
  };
  const undo = () => {
    if (state !== "pending") return;
    state = "undone";
    detach();
    o.onUndo();
  };

  detach = (o.onPageHide ?? defaultPageHide)(() => commit(true));
  const shown = o.show({
    onUndo: undo,
    onClose: (reason) => (reason === "abandoned" ? undo() : commit(false)),
  });
  if (!shown) commit(false);
  return { state: () => state };
}
