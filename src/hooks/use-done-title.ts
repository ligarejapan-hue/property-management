"use client";

import { useEffect, useRef } from "react";
import { withDonePrefix, withoutDonePrefix } from "@/lib/ui/done-title";

/**
 * 画面の動きの改善 P1b(M45): 処理が終わったら、タブの題名を「（完了）…」にする。
 *
 * - running: 処理が動いている。done: 終わった(結果が出た)。
 * - ⚠この画面を開いている間に「動いている」を見たあとで終わったときだけ付ける
 *   (前に終わった処理を開き直しただけでは付けない)。
 * - 次の処理を始めたとき・画面を離れたときに外す(ほかの画面の題名に残さない)。
 * - 表示だけを変える。処理の進め方には触らない。
 */
export function useDoneTitle(running: boolean, done: boolean): void {
  const sawRunning = useRef(false);
  useEffect(() => {
    if (running) sawRunning.current = true;
  }, [running]);
  useEffect(() => {
    if (!done || running || !sawRunning.current) return;
    const marked = withDonePrefix(document.title);
    document.title = marked;
    return () => {
      // ほかの画面が題名を変えていたら触らない
      if (document.title === marked) document.title = withoutDonePrefix(marked);
    };
  }, [done, running]);
}
