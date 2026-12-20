"use client";

/**
 * 画面の動きの改善 P2(M27): 縦に長い画面で、見出し(題名と右端の操作)を上に残す。下へ動かしたら薄い影。
 *
 * - 縦に動くのは dashboard-layout の <main> の中なので、その <main> の動きを見る。
 * - 狭い画面(スマホ)では上に残さない(見出しが画面の多くを覆うため)。
 * - 余白は <main> だけが持つ決まり(page-header-no-padding-scan)を崩さないよう、上下の余白は
 *   同じだけの負の余白で打ち消す(題名の位置は今のまま)。
 * - 影の動きは視差効果を減らさない人だけ(globals.css の [data-pm-sticky])。
 * - 見出しの高さを <main> の `--pm-sticky-top` に書く。ほかに上に残る部品(取引の横の物件の欄)は
 *   その下に残す(見出しの下に隠れない)。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

/** 上に残した見出しの高さ(<main> に書く)。 */
export const STICKY_TOP_VAR = "--pm-sticky-top";

export function StickyTop({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = ref.current;
    const scroller = el?.closest("main");
    if (!el || !scroller) return;
    const update = () => {
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      setStuck(scroller.scrollTop > 0 && top <= 1);
    };
    scroller.addEventListener("scroll", update, { passive: true });
    // 上に残しているのは広い画面だけ(md:sticky)。狭い画面では 0 にする。
    const wide = window.matchMedia("(min-width: 48rem)");
    const writeHeight = () => {
      scroller.style.setProperty(STICKY_TOP_VAR, wide.matches ? `${el.offsetHeight}px` : "0px");
    };
    writeHeight();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(writeHeight) : null;
    resize?.observe(el);
    wide.addEventListener("change", writeHeight);
    return () => {
      scroller.removeEventListener("scroll", update);
      resize?.disconnect();
      wide.removeEventListener("change", writeHeight);
      scroller.style.removeProperty(STICKY_TOP_VAR);
    };
  }, []);
  return (
    <div
      ref={ref}
      data-pm-sticky=""
      data-stuck={stuck ? "" : undefined}
      className={`bg-page md:sticky md:top-0 md:z-20${className ? ` ${className}` : ""}`}
    >
      {children}
    </div>
  );
}
