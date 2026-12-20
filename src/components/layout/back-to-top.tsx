"use client";

/**
 * 画面の動きの改善 P1b(M42): 長い画面で下へ動かしたら、右下に「上へ戻る」ボタンを出す。
 *
 * - 縦に動くのは画面の枠の <main> の中(dashboard-layout)。その動きを聞く。
 * - 置き場所は「困ったらここ」(右下)のすぐ上。重ならないよう、あちらの置き場所の決まりに合わせる。
 *   「困ったらここ」の窓を開いたときは、あちらが上に重なる(z-30 < z-40)。
 * - 出入りは --pm-dur-totop。視差効果を減らす人には動かさず、戻るときも一気に上へ。
 * - キーボード: 戻ったら、画面の中身の先頭へフォーカスを移す(ボタンだけ下に取り残さない)。
 */
import { useEffect, useState, type RefObject } from "react";
import { ArrowUp } from "lucide-react";
import { prefersReducedMotion } from "@/lib/ui/motion";
import { quickJumpPlacement } from "./quick-jump";

/** これより下へ動かしたら出す(px)。 */
export const BACK_TO_TOP_AFTER_PX = 400;

const PLACEMENT_CLASSES = {
  normal: "bottom-16",
  raised: "bottom-32",
  hidden: "bottom-4",
} as const;

export function shouldShowBackToTop(scrollTop: number): boolean {
  return scrollTop > BACK_TO_TOP_AFTER_PX;
}

export default function BackToTop({
  targetRef,
  currentPath,
}: {
  targetRef: RefObject<HTMLElement | null>;
  currentPath: string;
}) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const el = targetRef.current;
    if (!el) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      setShown(shouldShowBackToTop(el.scrollTop));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [targetRef]);

  const goTop = () => {
    const el = targetRef.current;
    if (!el) return;
    el.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    // 中身の先頭へフォーカス(<main> はふだんフォーカスを受けないので、このときだけ受けられるようにする)。
    if (!el.hasAttribute("tabindex")) {
      el.setAttribute("tabindex", "-1");
      el.addEventListener("blur", () => el.removeAttribute("tabindex"), { once: true });
    }
    el.focus({ preventScroll: true });
  };

  return (
    // data-ui=raw: 右下に浮かぶ丸いアイコンだけのボタン(共通ボタンの形ではない)
    <button
      data-ui="raw"
      type="button"
      onClick={goTop}
      aria-label="画面の上へ戻る"
      title="画面の上へ戻る"
      // 隠れている間は押せない・Tab で止まらない・読み上げない
      inert={!shown}
      className={`fixed right-4 z-30 grid h-9 w-9 place-items-center rounded-full bg-gray-800 text-white shadow-lg transition-[opacity,translate] duration-(--pm-dur-totop) ease-out-soft hover:bg-gray-700 motion-reduce:transition-none dark:bg-gray-200 dark:text-gray-900 dark:hover:bg-gray-300 ${
        PLACEMENT_CLASSES[quickJumpPlacement(currentPath)]
      } ${shown ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0"}`}
    >
      <ArrowUp className="h-4 w-4" />
    </button>
  );
}
