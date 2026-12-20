"use client";

/**
 * 画面の動きの改善 P3-1(M23・見本3-05): 並び替えたあと、今のページに残った行を新しい位置へ滑らせる。
 *
 * 使い方: 並び替えを押す直前に capture(表の本体)、**行の中身が変わったとき**(useLayoutEffect の依存=行の配列と play)
 * に play(表の本体)。行には data-pm-row="<id>" を付ける。時間は --pm-dur-reorder。視差効果を減らす人には動かさない。
 * 滑らせる量の決まりは src/lib/ui/table-motion.ts の slideDeltas。
 *
 * ⚠返す capture / play は画面を作り直しても同じもの(@codex #871 P2)。毎回新しいものを返すと、押した直後の
 *   作り直し(新しい並びが届く前)で play が走って控えを使い切り、届いたときに滑らなくなる。
 */
import { useState } from "react";
import { slideDeltas } from "@/lib/ui/table-motion";

const ROW = "data-pm-row";

/** 動かす相手の最小の形(本物は HTMLElement)。テストで偽物を渡せるように型を絞る。 */
export interface SlideRow {
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { top: number };
  style: { transition: string; transform: string };
  addEventListener(type: "transitionend", fn: () => void, opts: { once: boolean }): void;
}
export interface SlideRoot {
  querySelectorAll(selector: string): ArrayLike<SlideRow>;
  readonly offsetHeight: number;
}

function tops(root: SlideRoot): Map<string, number> {
  const out = new Map<string, number>();
  for (const el of Array.from(root.querySelectorAll(`[${ROW}]`))) {
    out.set(el.getAttribute(ROW) ?? "", el.getBoundingClientRect().top);
  }
  return out;
}

/** 控え(押す直前の行の位置)を1回だけ使って滑らせる仕組み。 */
export function createRowSlide(reducedMotion: () => boolean) {
  let before: Map<string, number> | null = null;
  return {
    capture(root: SlideRoot | null) {
      before = root ? tops(root) : null;
    },
    /** 控えがあれば1回だけ滑らせる(無ければ何もしない=ふだんの読み直しでは動かない)。滑らせた行の数を返す。 */
    play(root: SlideRoot | null): number {
      const was = before;
      before = null;
      if (!was || !root) return 0;
      if (reducedMotion()) return 0;
      const deltas = slideDeltas(was, tops(root));
      const rows = Array.from(root.querySelectorAll(`[${ROW}]`));
      for (const el of rows) {
        const d = deltas.get(el.getAttribute(ROW) ?? "");
        if (d === undefined) continue;
        el.style.transition = "none";
        el.style.transform = `translateY(${d}px)`;
      }
      void root.offsetHeight;
      for (const el of rows) {
        if (!deltas.has(el.getAttribute(ROW) ?? "")) continue;
        el.style.transition = "transform var(--pm-dur-reorder) var(--ease-out-soft)";
        el.style.transform = "";
        el.addEventListener("transitionend", () => { el.style.transition = ""; }, { once: true });
      }
      return deltas.size;
    },
  };
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** 画面を作り直しても同じ capture / play を返す(最初の1回だけ作る)。 */
export function useRowSlide() {
  const [slide] = useState(() => createRowSlide(reducedMotion));
  return slide;
}
