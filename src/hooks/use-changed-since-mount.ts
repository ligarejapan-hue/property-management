"use client";

/**
 * 画面の動きの改善 P2(M12): 部品を作ったとき(または最後に保存したとき)の中身から変わったか。
 *
 * - 取引のタブは保存のあと作り直されることが多いが、保存した値が前と同じだと作り直されない。
 *   そのため保存できたら markClean() を呼び、そのときの中身を新しい基準にする。
 * - 金額の欄は打つたびにカンマが付く(「30000000」→「30,000,000」)。数字とカンマだけの文字は
 *   全角・半角とカンマ・空白をそろえて比べる(元の金額に戻したら変更なしに戻る)。
 * - ⚠中身はどこにも書き出さない(比べるだけ)。
 */
import { useState } from "react";

/** 比べるための形(純関数)。数字とカンマだけの文字はカンマ・空白を外し、全角は半角に。 */
export function comparableSnapshot(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v !== "string") return v;
    const t = v.normalize("NFKC");
    return /^[\d,\s]+$/.test(t) ? t.replace(/[,\s]/g, "") : v;
  });
}

export function useChangedSinceMount(value: unknown): { dirty: boolean; markClean: () => void } {
  const now = comparableSnapshot(value);
  const [base, setBase] = useState(now);
  return { dirty: now !== base, markClean: () => setBase(now) };
}
