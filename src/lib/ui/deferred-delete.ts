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
 * - ⚠消す直前に「押した人のままか」を確かめる(後片付けの合図=ログアウト・ログインで書き換わる値が、
 *   押したときと同じか)。違えば消さない(閉じた・タブを閉じた、のどちらの道でも)。
 * ⚠この関数は React に依存しない(テストで合図の順番を総当たりにする)。
 */
import { readSwitchMark } from "@/lib/notifications/notice-store";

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
  /** 押したときの人のままか(既定=後片付けの合図が押したときと同じか)。テストでは差し替える。 */
  stillSameUser?: () => boolean;
  /** 画面の外で持つ印(例 "photo:<id>")。付けると isPendingDelete で読み直しから外せる。 */
  key?: string;
  /** 押した画面の印(知らせを受けた画面が、自分の押したものか見分ける)。 */
  origin?: unknown;
}

function defaultStillSameUser(): () => boolean {
  const mark = readSwitchMark();
  return () => readSwitchMark() === mark;
}

export type DeferredDeleteState = "pending" | "deleting" | "undone";

// ---- 消すのを待っている物の印(画面の外で持つ・@codex #902 P2) ----
// 写真・次回対応のタブは開き直すと作り直されるので、印をタブの中に持つと、5秒の間にほかのタブへ移って
// 戻ったとき、消したはずの行がまた出る。印はここで持ち、決まったら(戻した・消せなかった)今の画面に知らせる。
export type PendingDeleteOutcome = "undone" | "failed" | "done";
const pendingKeys = new Set<string>();
const outcomeListeners = new Set<(key: string, outcome: PendingDeleteOutcome, origin: unknown) => void>();

/** 消すのを待っている・消した物か(一覧を読み直しても出さない)。 */
export function isPendingDelete(key: string): boolean {
  return pendingKeys.has(key);
}

/** 決まったときの知らせを受ける。origin=押した画面(同じ画面なら自分で戻している)。 */
export function subscribePendingDeletes(
  fn: (key: string, outcome: PendingDeleteOutcome, origin: unknown) => void,
): () => void {
  outcomeListeners.add(fn);
  return () => {
    outcomeListeners.delete(fn);
  };
}

/**
 * すでに消えた物(添付=ゴミ箱)を「元に戻す」で戻したと、今の画面に知らせる(@codex #902 P2)。
 * タブを移って戻ったあとに押されても、今開いている一覧が読み直せるように。
 */
export function announceRestored(key: string, origin: unknown): void {
  settle(key, "undone", origin);
}

function settle(key: string | undefined, outcome: PendingDeleteOutcome, origin: unknown) {
  if (key === undefined) return;
  // 消えた物の印は残す(消す前に始まった読み直しが、古い一覧で戻さないように)。
  if (outcome !== "done") pendingKeys.delete(key);
  for (const fn of [...outcomeListeners]) fn(key, outcome, origin);
}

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

  if (o.key !== undefined) pendingKeys.add(o.key);
  const undo = () => {
    if (state !== "pending") return;
    state = "undone";
    detach();
    o.onUndo();
    settle(o.key, "undone", o.origin);
  };
  const sameUser = o.stillSameUser ?? defaultStillSameUser();
  const commit = (keepalive: boolean) => {
    if (state !== "pending") return;
    // 別の人に替わっていたら送らない(前の人の操作を次の人のログインで送らない)。
    if (!sameUser()) {
      undo();
      return;
    }
    state = "deleting";
    detach();
    const done = () => {
      o.onDone?.();
      settle(o.key, "done", o.origin);
    };
    o.run({ keepalive }).then(done, (err) => {
      if (isNotFoundError(err)) return done();
      o.onFailed(err);
      settle(o.key, "failed", o.origin);
    });
  };

  detach = (o.onPageHide ?? defaultPageHide)(() => commit(true));
  const shown = o.show({
    onUndo: undo,
    onClose: (reason) => (reason === "abandoned" ? undo() : commit(false)),
  });
  if (!shown) commit(false);
  return { state: () => state };
}
