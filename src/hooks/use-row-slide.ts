"use client";

/**
 * 画面の動きの改善 P3-1(M23・見本3-05): 並び替えたあと、今のページに残った行を新しい位置へ滑らせる。
 *
 * 使い方: 並び替えを押す直前に capture(表の本体)、新しい行が描かれたら(useLayoutEffect で)play(表の本体)。
 * 行には data-pm-row="<id>" を付ける。時間は --pm-dur-reorder。視差効果を減らす人には動かさない。
 * 滑らせる量の決まりは src/lib/ui/table-motion.ts の slideDeltas。
 */
import { useCallback, useRef } from "react";
import { slideDeltas } from "@/lib/ui/table-motion";

const ROW = "data-pm-row";

function tops(root: HTMLElement): Map<string, number> {
  const out = new Map<string, number>();
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(`[${ROW}]`))) {
    out.set(el.getAttribute(ROW) ?? "", el.getBoundingClientRect().top);
  }
  return out;
}

export function useRowSlide() {
  const before = useRef<Map<string, number> | null>(null);

  const capture = useCallback((root: HTMLElement | null) => {
    before.current = root ? tops(root) : null;
  }, []);

  /** 控えた位置があれば1回だけ滑らせる(無ければ何もしない=ふだんの読み直しでは動かない)。 */
  const play = useCallback((root: HTMLElement | null) => {
    const was = before.current;
    before.current = null;
    if (!was || !root) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const deltas = slideDeltas(was, tops(root));
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(`[${ROW}]`))) {
      const d = deltas.get(el.getAttribute(ROW) ?? "");
      if (d === undefined) continue;
      el.style.transition = "none";
      el.style.transform = `translateY(${d}px)`;
    }
    void root.offsetHeight;
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(`[${ROW}]`))) {
      if (!deltas.has(el.getAttribute(ROW) ?? "")) continue;
      el.style.transition = "transform var(--pm-dur-reorder) var(--ease-out-soft)";
      el.style.transform = "";
      el.addEventListener("transitionend", () => { el.style.transition = ""; }, { once: true });
    }
  }, []);

  return { capture, play };
}
