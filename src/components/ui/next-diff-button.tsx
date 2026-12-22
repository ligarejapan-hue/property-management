"use client";

/**
 * 画面の動きの改善 P5-3(M40): 「次の違い」を押すと、違いのある行へ移って光らせ、「2 / 3件目」と出す。
 *
 * - 光らせるのは flashTarget(data-pm-flash)。動きを減らす人には動く光を出さず、枠だけ(知らせは残す)。
 * - フォーカスはボタンに残す(キーボードで続けて押せる)。読み上げは「N / M件目」だけ(行の中身は読ませない)。
 * - 並びが変わったら(読み直し)、番号は初めから。見た目だけ=何を違いとするかは呼ぶ側の今の決まりのまま。
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { flashTarget } from "@/lib/ui/flash-target";
import { diffNavLabel, nextDiffIndex } from "@/lib/ui/diff-nav";

export function NextDiffButton({ ids, className }: { ids: string[]; className?: string }) {
  const key = ids.join("\n");
  const [state, setState] = useState<{ key: string; index: number | null }>({ key, index: null });
  // 並びが変わったら番号を外す(描画中に直す=useFreshIds と同じやり方)。
  if (state.key !== key) setState({ key, index: null });
  const index = state.key === key ? state.index : null;
  if (ids.length === 0) return null;

  const go = () => {
    const next = nextDiffIndex(index, ids.length);
    if (next === null) return;
    flashTarget(ids[next], { focus: false });
    setState({ key, index: next });
  };

  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ""}`}>
      <Button type="button" variant="secondary" size="sm" onClick={go}>
        次の違い
      </Button>
      <span role="status" className="text-xs tabular-nums text-gray-600 dark:text-gray-400">
        {index === null ? `違い ${ids.length}件` : diffNavLabel(index, ids.length)}
      </span>
    </span>
  );
}
