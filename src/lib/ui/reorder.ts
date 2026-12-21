/**
 * 画面の動きの改善 P4-3(M20): つかんで並び替える決まり。
 *
 * - moveToIndex: from 番目を to 番目へ動かした新しい並び(間は1つずつずれる)
 * - changedSortOrders: 新しい並びで順番(0 から)が前の sortOrder と違うものだけ。保存し直すのはこの分だけ
 *   (今ある1枚ずつの保存を使う=まとめて保存する窓口は作らない)
 */
export function moveToIndex<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

export function changedSortOrders<T extends { id: string; sortOrder: number }>(
  reordered: readonly T[],
): { id: string; sortOrder: number }[] {
  return reordered.flatMap((p, i) => (p.sortOrder === i ? [] : [{ id: p.id, sortOrder: i }]));
}
