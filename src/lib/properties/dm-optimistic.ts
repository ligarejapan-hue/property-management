/**
 * 画面の動きの改善 P7 M13(2026-12-24 発注者 OK): 物件の画面の「DM判断」3つのボタンだけ、
 * 押したらサーバーの返事を待たずに選んだ状態を見せ、保存できなかったら元に戻す。
 *
 * ⚠対象はこの3つだけ。段取りのチェック・取引の状態は保存するとほかも連動して変わる
 *   (決済・引渡しの完了→取引の状態・物件の案件ステータス)ので先に見せない。謄本の取得には絶対に使わない。
 * ⚠操作の記録(AuditLog)は今までどおりサーバーが保存できたときだけ残す=元に戻した操作は残らない。
 */

/** 先に見せてよい操作 → そのときの DM判断の値。ここに無い操作は今までどおり結果を待つ。 */
export const DM_OPTIMISTIC_VALUE: Readonly<Record<string, "send" | "no_send" | "hold">> = {
  set_dm_send: "send",
  set_dm_no_send: "no_send",
  set_dm_hold: "hold",
};

export function optimisticDmValue(actionKey: string): "send" | "no_send" | "hold" | null {
  return Object.prototype.hasOwnProperty.call(DM_OPTIMISTIC_VALUE, actionKey)
    ? DM_OPTIMISTIC_VALUE[actionKey]
    : null;
}

/** 画面に出す DM判断: 返事を待っている間は先に見せた値、それ以外はサーバーの値。 */
export function shownDmStatus(server: string, optimistic: string | null): string {
  return optimistic ?? server;
}

/** ほかの人が先に更新した(版の食い違い 409)か。そのときは最新の内容も読み直す。 */
export function isConflictError(err: unknown): boolean {
  return err instanceof Error && (err as Error & { status?: unknown }).status === 409;
}

/** 元に戻したことを知らせるトーストの文(⚠住所・所有者名などは入れない)。 */
export const DM_ROLLBACK_TITLE = "DM判断を変えられませんでした";

export interface DmOptimisticDeps {
  /** 保存の窓口を呼ぶ(今の「物件の操作」の窓口)。 */
  execute: () => Promise<{ message: string }>;
  /** 「読み込み中」にしない読み直し(取り直せたら true)。 */
  refreshQuietly: () => Promise<boolean>;
  /** 本筋の読み直し(静かに取り直せなかったとき)。 */
  refreshFully: () => void;
  setOptimistic: (value: string | null) => void;
  setMessage: (message: string) => void;
  /** 元に戻したことを知らせる(トースト)。 */
  notifyRollback: (reason: string) => void;
}

/**
 * DM判断を先に見せて保存する。
 * - 押したらすぐ value を見せる。
 * - 保存できたら静かに読み直し(できなければ本筋の読み直し)、それから先に見せた値を外す=サーバーの値に置き換わる。
 * - 保存できなかったら必ず元に戻し(先に見せた値を外す)、理由を知らせる。ほかの人が先に更新していたら最新を読み直す。
 */
export async function runDmOptimistic(value: string, deps: DmOptimisticDeps): Promise<void> {
  deps.setOptimistic(value);
  try {
    let json: { message: string };
    try {
      json = await deps.execute();
    } catch (err) {
      // 保存できなかった=元に戻す(finally で先に見せた値を外す)。
      deps.notifyRollback(err instanceof Error ? err.message : "アクションに失敗しました");
      if (isConflictError(err)) await deps.refreshQuietly().catch(() => false);
      return;
    }
    // ⚠保存はできている。ここから先(読み直し)の失敗を「変えられませんでした」と知らせない。
    deps.setMessage(json.message);
    const refreshed = await deps.refreshQuietly().catch(() => false);
    if (!refreshed) deps.refreshFully();
  } finally {
    deps.setOptimistic(null);
  }
}
