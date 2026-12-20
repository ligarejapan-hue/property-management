"use client";

/**
 * 画面の動きの改善 P2-3(M54・見本5-08): 長い文を N 行で切って見せ、「続きを読む」でその場で全文を開く。
 *
 * - 切る高さは CSS([data-pm-clamp]・globals.css)の「N 行ぶん」。中身がそれより長いときだけボタンを出す
 *   (測るまではボタンを出さない=画面を作った直後は短い文と同じ)。
 * - 伸び縮みの時間は P1a の開閉と同じ(--pm-dur-collapse)。視差効果を減らす人には動かさない(すぐ開く・閉じる)。
 * - 押す順の決まりは src/lib/ui/long-text.ts の clampSteps。開いたあとは高さの上限を外す(幅が変わっても切れない)。
 * - 切った所より下のリンクへ Tab で入ったら開く(見えない所で操作させない)。
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { clampSteps, hasMoreText } from "@/lib/ui/long-text";

export interface ExpandableTextProps {
  children: ReactNode;
  /** 閉じているときに見せる行数。 */
  lines?: number;
  /** 文の見た目(文字の大きさ・行の高さ・折り返し)。切る高さはこの行の高さで測る。 */
  className?: string;
}

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

export function ExpandableText({ children, lines = 2, className }: ExpandableTextProps) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const id = useId();

  useEffect(() => {
    const el = box.current;
    const body = inner.current;
    if (!el || !body || open) return;
    // observe した直後にも1回呼ばれる=最初の測りもここで。
    const ro = new ResizeObserver(() => setMore(hasMoreText(body.offsetHeight, el.clientHeight)));
    ro.observe(el);
    ro.observe(body);
    return () => ro.disconnect();
  }, [open]);

  const apply = (opening: boolean) => {
    const el = box.current;
    const body = inner.current;
    if (!el || !body) return setOpen(opening);
    const steps = clampSteps(opening, body.offsetHeight, reducedMotion());
    if (!opening) {
      // いったん今の高さに止める → 閉じた印を先に付ける → CSS の「N 行ぶん」へ縮める。
      el.style.maxHeight = steps[0];
      if (steps.length > 1) {
        void el.offsetHeight;
        el.dataset.open = "false";
        el.style.maxHeight = steps[1];
      }
    } else {
      el.style.maxHeight = steps[0];
    }
    setOpen(opening);
  };

  return (
    <div>
      <div
        ref={box}
        id={id}
        data-pm-clamp=""
        data-open={open ? "true" : "false"}
        style={{ "--pm-lines": lines } as React.CSSProperties}
        className={className}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && e.propertyName === "max-height" && open) e.currentTarget.style.maxHeight = "none";
        }}
        onFocus={(e) => {
          if (!open && more && e.target !== e.currentTarget) apply(true);
        }}
      >
        <div ref={inner}>{children}</div>
      </div>
      {(more || open) && (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => apply(!open)}
          className="mt-0.5 text-indigo-600 hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-300"
        >
          {open ? "閉じる" : "続きを読む"}
        </Button>
      )}
    </div>
  );
}
