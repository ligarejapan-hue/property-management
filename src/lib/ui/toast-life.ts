/**
 * 画面の動きの改善 P1a(M02・docs/ui-motion/plan.md §5): トーストが自動で消えるまでの時間。
 *
 * - 「取り消す」付き = 5秒(押す間をとる)。
 * - 成功(緑)= 4秒。
 * - 警告・失敗・お知らせ(編集中の鍵が外れた・件数の見回りなど)= 自動では消さない(×で閉じるまで残す)。
 *   見落とすと困る知らせに使っているため(toast-stack.tsx の頭の説明・承認済みの見た目)。
 * - 「開く」などのリンク(action)付きも自動では消さない(謄本の取得が終わった知らせなど。押す前に消えない)。
 */
import { MOTION_MS } from "./motion";

/** ⚠src/lib から @/components を読まない(判断層と部品の境界)ので、色は文字で受ける。 */
export function toastLifeMs(item: { tone: string; undo?: unknown; action?: unknown }): number | null {
  if (item.action) return null;
  if (item.undo) return MOTION_MS.undoLife;
  if (item.tone === "green") return MOTION_MS.toastLife;
  return null;
}

/**
 * トーストを止めている理由(マウス・選択)を足し引きする(@codex #861 P2)。
 * 両方が離れたときだけ数え直す。戻り値は「まだ止めておくか」。
 */
export function updateToastHold(holds: Set<string>, reason: string, hold: boolean): boolean {
  if (hold) holds.add(reason);
  else holds.delete(reason);
  return holds.size > 0;
}
