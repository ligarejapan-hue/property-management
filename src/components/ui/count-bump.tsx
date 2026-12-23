"use client";

import { useState, useSyncExternalStore } from "react";
import { nextCountBump, type CountBumpState } from "@/lib/ui/count-bump";

const noopSubscribe = () => () => {};

/**
 * 件数が増えたときだけ数が変わる印(画面の動きの改善 M06)。減ったとき・同じときは変わらない。
 * 印を丸の key に使うと、増えた回だけ丸が作り直されて弾む動き(.pm-badge-pop)が一度だけ走る。
 * - 画面を開いた直後(サーバーの値 → この端末の値に切り替わるとき)と、最初に数が届いたとき(null → 数)は弾ませない。
 * ⚠描くときに前の値と比べる(effect の中で setState しない・React の「描画中に state を合わせる」形)。
 */
export function useCountBump(count: number | null): number {
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const [state, setState] = useState<CountBumpState>({ value: count, ready: hydrated, bump: 0 });
  if (state.value !== count || state.ready !== hydrated) {
    const next = nextCountBump(state, count, hydrated);
    setState(next);
    return next.bump;
  }
  return state.bump;
}
