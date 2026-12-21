"use client";

/**
 * 画面の動きの改善 P4-2(M21): まとめて送るときの、ファイルごとの進み具合を持つ。決まりは src/lib/ui/upload-queue.ts。
 * - start(件数): 送り始め(1件だけなら行を出さない)
 * - mark(何件目(0 から), 状態)
 * - finish(): 送り終わり。全部済んだら少しして消す。失敗・取りやめがあれば次に送るまで残す
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MOTION_MS } from "@/lib/ui/motion";
import { setUploadStatus, skipWaiting, startUploadQueue, type UploadItemStatus } from "@/lib/ui/upload-queue";

export function useUploadQueue() {
  const [queue, setQueue] = useState<UploadItemStatus[] | null>(null);
  const seqRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const start = useCallback((total: number) => {
    seqRef.current += 1;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setQueue(startUploadQueue(total));
  }, []);

  const mark = useCallback((index: number, status: UploadItemStatus) => {
    setQueue((q) => setUploadStatus(q, index, status));
  }, []);

  const finish = useCallback(() => {
    const seq = seqRef.current;
    setQueue((q) => skipWaiting(q));
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (seqRef.current !== seq) return;
      setQueue((q) => (q !== null && q.every((s) => s === "done") ? null : q));
    }, MOTION_MS.flash);
  }, []);

  return { queue, start, mark, finish };
}
