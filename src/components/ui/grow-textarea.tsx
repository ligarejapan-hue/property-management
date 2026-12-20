"use client";

/**
 * 画面の動きの改善 P2-3(M38・見本4-11): 文章に合わせて伸びる長い文の欄と、右下の文字数。
 *
 * - 高さは中身に合わせて伸ばす(rows が最小)。maxHeight を超えたら止めて、中で動かす。
 * - 文字数は src/lib/ui/long-text.ts の決まり(前後の空白は数えない)。上限(max)は保存のときの
 *   サーバーと同じ値を呼び出し側が渡す。上限が無い欄は「n文字」だけ。
 * - ⚠`maxLength` は付けない(生の文字数で打ち切らない=物件の欄の決まり)。上限を超えても打てる・保存は止めない。
 * - 文字数は打つたびに読み上げない(うるさいため aria-live にしない)。欄の aria-describedby で結ぶ。
 */
import { useId, useLayoutEffect, useRef, type ComponentProps, type Ref } from "react";
import { counterView, countChars, growHeight } from "@/lib/ui/long-text";

export interface GrowTextareaProps extends Omit<ComponentProps<"textarea">, "value" | "maxLength"> {
  value: string;
  /** 保存のときのサーバーの上限(文字数)。無い欄は渡さない。 */
  max?: number;
  /** 伸ばす高さの上限(px)。 */
  maxHeight?: number;
  /** 欄と文字数を包む枠のクラス(横並びの中で幅を取るときなど)。 */
  wrapperClassName?: string;
  ref?: Ref<HTMLTextAreaElement>;
}

const TONE_CLASS = {
  plain: "text-gray-500 dark:text-gray-400",
  near: "text-amber-600 dark:text-amber-400",
  over: "text-red-600 dark:text-red-400",
} as const;

export function GrowTextarea({ value, max, maxHeight = 320, wrapperClassName, ref, ...rest }: GrowTextareaProps) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  const counterId = useId();
  const view = counterView(countChars(value), max);
  const describedBy = [rest["aria-describedby"], counterId].filter(Boolean).join(" ");

  useLayoutEffect(() => {
    const el = own.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      const g = growHeight(el.scrollHeight + (el.offsetHeight - el.clientHeight), maxHeight);
      el.style.height = `${g.height}px`;
      el.style.overflowY = g.scroll ? "auto" : "hidden";
    };
    fit();
    // 幅が変わると折り返しが変わる=高さを測り直す(高さだけの変化=自分で変えた分は見ない)。
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [value, maxHeight]);

  const setRef = (el: HTMLTextAreaElement | null) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };

  return (
    <span className={`block ${wrapperClassName ?? ""}`}>
      <textarea {...rest} ref={setRef} value={value} aria-describedby={describedBy} data-pm-grow="" />
      <span id={counterId} data-pm-counter={view.tone} className={`mt-0.5 block text-right text-xs tabular-nums ${TONE_CLASS[view.tone]}`}>
        {view.label}
      </span>
    </span>
  );
}
