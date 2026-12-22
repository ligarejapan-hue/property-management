/**
 * 画面の動きの改善 P5-3(M40・docs/ui-motion/plan.md): 「次の違い」で、違いのある行を順に回る決まり。
 *
 * - 違いが無いときは null(ボタンを出さない)。
 * - まだ押していない(null)ときは1件目、最後の次は1件目へ戻る。
 * - 違いの数が減って今の番号が範囲の外になったときも1件目から。
 */
export function nextDiffIndex(current: number | null, count: number): number | null {
  if (!Number.isInteger(count) || count <= 0) return null;
  if (current === null || !Number.isInteger(current) || current < 0 || current >= count - 1) return 0;
  return current + 1;
}

/** 「2 / 3件目」(番号は1から)。 */
export function diffNavLabel(index: number, count: number): string {
  return `${index + 1} / ${count}件目`;
}
