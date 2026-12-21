"use client";

/**
 * 画面の動きの改善 P3-4(M43): 詳細から一覧に戻ったら、元の位置に戻して、見ていた行を光らせる。
 *
 * - 一覧の行には data-pm-row={行の ID} を付ける。行(またはリンク)を押して詳細へ移るときに、その ID と
 *   <main> の縦の位置を覚える(remember を一覧の外枠の onClickCapture に渡す)。
 * - 一覧に戻って行が読み込めたら(ready)、1回だけ縦の位置を戻し、その行を一瞬色付けする(data-pm-row-in・
 *   新しく入った行と同じ色)。その行が今の一覧に無ければ何もしない(絞り込み・ページが違う)。
 * - 覚えるのは ID と位置だけ(src/lib/ui/return-spot.ts)。視差効果を減らす人には色を動かさずに付けて時間で消す(CSS)。
 */
import { useCallback, useEffect, useRef, type MouseEvent } from "react";
import { MOTION_MS } from "@/lib/ui/motion";
import { rowIdToRemember, saveReturnSpot, takeReturnSpot, type ReturnSpot, type ReturnSpotList } from "@/lib/ui/return-spot";

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function scrollRoot(): HTMLElement | null {
  return typeof document === "undefined" ? null : document.querySelector("main");
}

export function useReturnSpot(
  list: ReturnSpotList,
  { ready, rowIds, requireLink = false }: { ready: boolean; rowIds: readonly string[]; requireLink?: boolean },
): (e: MouseEvent<HTMLElement>) => void {
  // undefined = まだ読んでいない / null = 読んだ(無い・使った)。
  const spotRef = useRef<ReturnSpot | null | undefined>(undefined);
  useEffect(() => {
    if (spotRef.current !== undefined) return;
    spotRef.current = takeReturnSpot(sessionStore(), list, Date.now());
  }, [list]);

  const idsKey = rowIds.join("\n");
  useEffect(() => {
    if (!ready) return;
    const spot = spotRef.current;
    if (!spot) return;
    spotRef.current = null;
    if (!idsKey.split("\n").includes(spot.id)) return;
    const root = scrollRoot();
    if (root) root.scrollTop = spot.top;
    const rows = Array.from(document.querySelectorAll(`[data-pm-row="${CSS.escape(spot.id)}"]`));
    rows.find((r) => r.getClientRects().length > 0)?.scrollIntoView({ block: "nearest" });
    for (const r of rows) r.setAttribute("data-pm-row-in", "");
    const t = setTimeout(() => {
      for (const r of rows) r.removeAttribute("data-pm-row-in");
    }, MOTION_MS.flash);
    return () => {
      clearTimeout(t);
      for (const r of rows) r.removeAttribute("data-pm-row-in");
    };
  }, [ready, idsKey]);

  return useCallback(
    (e: MouseEvent<HTMLElement>) => {
      const target = e.target instanceof Element ? e.target : null;
      const id = rowIdToRemember(target, e, requireLink);
      if (!id) return;
      saveReturnSpot(sessionStore(), list, id, scrollRoot()?.scrollTop ?? 0, Date.now());
    },
    [list, requireLink],
  );
}
