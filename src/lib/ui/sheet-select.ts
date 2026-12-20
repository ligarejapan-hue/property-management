/**
 * 画面の動きの改善 P2-4(M09・docs/ui-motion/plan.md): スマホで選択肢を下から出す部品
 * (src/components/ui/sheet-select.tsx)の決まり。
 */

export interface SheetOption {
  value: string;
  label: string;
}

/**
 * ボタンに出す今の値の名前。選択肢に無い値(担当者が無効になったなど)は、空欄のように見せず
 * 「(使えない値)」と出す(取引の SelectBox と同じ決まり)。
 */
export function currentOptionLabel(options: SheetOption[], value: string): string {
  const hit = options.find((o) => o.value === value);
  if (hit) return hit.label;
  return value === "" ? "" : "(使えない値)";
}

/** 選んだら: 今と同じ値なら知らせない(保存の前の「直した」印を付けない)。 */
export function pickedValue(current: string, picked: string): string | null {
  return picked === current ? null : picked;
}
