/**
 * 画面の動きの改善 P3-2(M52): Shift を押しながら選ぶと、間の行をまとめて選ぶ決まり。
 *
 * - 起点(anchor)は前に押した行。Shift を押していない・起点が無い・起点が今の並びに無い・起点と同じ行
 *   のときは、その1行だけを切り替える(今までと同じ)。
 * - Shift のときは、押した行の「切り替えたあとの状態」(選ぶ/外す)に、起点から押した行までをそろえる。
 * - 並び(orderedIds)は今画面に出ている行だけ=見えていない物件は選ばない
 *   (絞り込み・ページを変えたら選択を消す今の決まりはそのまま)。
 * - 次の起点は押した行。
 */
export interface RangeSelectResult {
  next: Set<string>;
  anchor: string;
}

export function rangeSelect(
  prev: ReadonlySet<string>,
  orderedIds: readonly string[],
  anchorId: string | null,
  targetId: string,
  shift: boolean,
): RangeSelectResult {
  const next = new Set(prev);
  const select = !prev.has(targetId);
  const from = shift && anchorId !== null && anchorId !== targetId ? orderedIds.indexOf(anchorId) : -1;
  const to = orderedIds.indexOf(targetId);
  if (from < 0 || to < 0) {
    if (select) next.add(targetId);
    else next.delete(targetId);
    return { next, anchor: targetId };
  }
  const [lo, hi] = from < to ? [from, to] : [to, from];
  for (let i = lo; i <= hi; i++) {
    if (select) next.add(orderedIds[i]);
    else next.delete(orderedIds[i]);
  }
  return { next, anchor: targetId };
}

/**
 * チェックの箱の変更で Shift が押されていたか。React の onChange は箱では「押した」の出来事から作られるので、
 * 元の出来事に shiftKey がある(キーボードの Space で出来事に shiftKey が無いときは false)。
 */
export function changeHadShift(e: { nativeEvent: unknown }): boolean {
  const n = e.nativeEvent as { shiftKey?: unknown } | null;
  return n !== null && typeof n === "object" && n.shiftKey === true;
}

/**
 * Shift を押しながら箱を押すと、ブラウザは前に押した所からの文字を範囲選択してしまう。押し下げの瞬間だけ止める
 * (箱の切り替えは止まらない)。Shift なしは何もしない。
 */
export function preventShiftTextSelect(e: { shiftKey: boolean; preventDefault: () => void }): void {
  if (e.shiftKey) e.preventDefault();
}
