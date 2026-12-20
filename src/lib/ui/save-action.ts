/**
 * 画面の動きの改善 P1a(M01): 保存・発行のボタンの「保存中→保存しました」と二度押しの守り。
 *
 * - 走っている間に呼ばれた run は、何もせずに捨てる(状態の更新を待たずに同じ瞬間の2回目も止める)。
 * - 成功したら done を doneMs だけ出してから idle に戻す。失敗したら✓を出さない(すぐ idle)。
 * - fn が false を返したら「保存しなかった」(入力の間違いで止めたなど)として✓を出さない。
 * - 判断はここだけ。React への配線は src/hooks/use-save-action.ts。
 */
export type SaveActionState = "idle" | "saving" | "done";

export interface SaveActionDeps {
  onState: (state: SaveActionState) => void;
  doneMs: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface SaveActionController {
  /** fn を1回だけ走らせる。走っている間の呼び出しは false を返して何もしない。 */
  run: (fn: () => Promise<boolean | void>) => Promise<boolean>;
  isBusy: () => boolean;
  /** 部品を外すとき(タイマーを止め、以後は状態を知らせない)。 */
  dispose: () => void;
}

export function createSaveAction(deps: SaveActionDeps): SaveActionController {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let busy = false;
  let disposed = false;
  let timer: unknown = null;
  const emit = (s: SaveActionState) => {
    if (!disposed) deps.onState(s);
  };
  const stopTimer = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };
  return {
    async run(fn) {
      if (busy || disposed) return false;
      busy = true;
      stopTimer();
      emit("saving");
      let ok = false;
      try {
        ok = (await fn()) !== false;
      } finally {
        busy = false;
        if (ok && !disposed) {
          emit("done");
          timer = setTimer(() => {
            timer = null;
            emit("idle");
          }, deps.doneMs);
        } else {
          emit("idle");
        }
      }
      return ok;
    },
    isBusy: () => busy,
    dispose() {
      disposed = true;
      stopTimer();
    },
  };
}
