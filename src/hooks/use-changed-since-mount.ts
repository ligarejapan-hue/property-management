"use client";

/**
 * 画面の動きの改善 P2(M12): 部品を作ったときの中身から変わったか(保存していない変更があるか)。
 *
 * 取引のタブは保存のあと作り直される(key が変わる)ので、「作ったとき」=「最後に保存した、または読んだとき」。
 * 中身は JSON で比べる(保存する値の形のまま渡す)。⚠中身はどこにも書き出さない。
 */
import { useState } from "react";

export function useChangedSinceMount(value: unknown): boolean {
  const [first] = useState(() => JSON.stringify(value));
  return JSON.stringify(value) !== first;
}
