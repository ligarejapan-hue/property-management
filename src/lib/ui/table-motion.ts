/**
 * 画面の動きの改善 P3-1(M53 十字の色・M23 見出しで並び替え・docs/ui-motion/plan.md)の決まり。
 * 画面の部品(src/hooks/use-table-crosshair.ts・use-row-slide.ts)と物件一覧はここだけを使う。
 */

/** 十字の色の印。行=マウスのある行・列=マウスのある列・x=交わる所(少し濃く)。 */
export type CrossKind = "row" | "col" | "x";

export function crossKind(inRow: boolean, inCol: boolean): CrossKind | null {
  if (inRow && inCol) return "x";
  if (inRow) return "row";
  if (inCol) return "col";
  return null;
}

/**
 * 見出しで選べる並び順。**今の「並び替え」の選択肢にある値だけ**(新しい並び順は足さない)。
 * 並べ方は「<sortBy>:<sortOrder>」(物件一覧の sort と同じ形)。2つあれば押すたびに入れ替える。
 */
export const HEADER_SORTS = {
  address: ["address:asc"],
  caseStatus: ["caseStatus:asc"],
  createdAt: ["createdAt:desc", "createdAt:asc"],
} as const satisfies Record<string, readonly string[]>;

export type HeaderSortColumn = keyof typeof HEADER_SORTS;

/** 見出しを押したあとの並び順。その列で並べていなければ最初の順、並べていれば次の順(1つだけなら同じまま)。 */
export function nextHeaderSort(current: string, column: HeaderSortColumn): string {
  const orders: readonly string[] = HEADER_SORTS[column];
  const at = orders.indexOf(current);
  if (at < 0) return orders[0];
  return orders[(at + 1) % orders.length];
}

/** 見出しの aria-sort。その列で並べていなければ付けない。 */
export function ariaSortOf(current: string, column: HeaderSortColumn): "ascending" | "descending" | undefined {
  const orders: readonly string[] = HEADER_SORTS[column];
  if (!orders.includes(current)) return undefined;
  return current.endsWith(":desc") ? "descending" : "ascending";
}

/**
 * 行を滑らせる量。並び替えの前と後で、**今のページに残った行だけ**(id が両方にある行)を、
 * 前の位置から新しい位置へ動かす(サーバーから読み直すので、新しく入った行は滑らせない)。
 * 1px 未満の差は動かさない。
 */
export function slideDeltas(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, top] of after) {
    const was = before.get(id);
    if (was === undefined) continue;
    const d = was - top;
    if (Math.abs(d) >= 1) out.set(id, d);
  }
  return out;
}
