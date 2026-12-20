"use client";

/**
 * 画面の動きの改善 P1b(M50): 押せないボタンを押したら、押せない理由を出し、直す場所を光らせる。
 *
 * - 共通 Button を包む。押せない理由(disabledReason)があるときだけ、ボタンを本当の disabled にせず
 *   aria-disabled にする(押した・Enter を受けて理由を出すため)。操作そのもの(onClick)は呼ばない。
 * - 理由はボタンの下に小さく出し(読み上げにも知らせる)、少したつと消える。title にも同じ文を置く。
 * - reasonTargetId を渡すと、その場所まで動かして光らせ、中の入力欄へフォーカスを移す。
 * - 理由が無い disabled(処理中など)は、今までどおり本当に押せない。
 * - ⚠理由の文は呼び出し側の今の文言を使う(内部の事情や個人の情報を足さない)。
 */
import { forwardRef, useEffect, useId, useRef, useState } from "react";
import { Button, type ButtonProps } from "./button";
import { flashTarget } from "@/lib/ui/flash-target";
import { MOTION_MS } from "@/lib/ui/motion";

export interface ReasonButtonProps extends ButtonProps {
  /** 押せないときの理由。押せない(disabled)のときだけ使う。 */
  disabledReason?: string | null;
  /** 直す場所の id(光らせる)。 */
  reasonTargetId?: string;
  /** 理由を出す向き。小窓の下の段のボタンは above(下に出すと小窓の外で切れる)。既定 below。 */
  reasonPlacement?: "below" | "above";
}

export const ReasonButton = forwardRef<HTMLButtonElement, ReasonButtonProps>(function ReasonButton(
  { disabledReason, reasonTargetId, reasonPlacement = "below", disabled, loading, onClick, className, title, ...rest },
  ref,
) {
  const reasonId = useId();
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const blocked = !!disabled && !!disabledReason && !loading;

  const explain = () => {
    setShown(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setShown(false), MOTION_MS.toastLife);
    if (reasonTargetId) flashTarget(reasonTargetId);
  };

  // ⚠押せる⇔押せないが変わっても包みの形は同じ(ボタンを作り直さない=フォーカスが外れない)。
  return (
    <span className="relative inline-flex">
      {blocked ? (
        <Button
          ref={ref}
          aria-disabled="true"
          aria-describedby={reasonId}
          title={disabledReason ?? undefined}
          onClick={(e) => {
            e.preventDefault();
            explain();
          }}
          className={`cursor-not-allowed opacity-60${className ? ` ${className}` : ""}`}
          {...rest}
        />
      ) : (
        <Button ref={ref} disabled={disabled} loading={loading} onClick={onClick} className={className} title={title} {...rest} />
      )}
      {blocked && (
        <span id={reasonId} className="sr-only">
          {disabledReason}
        </span>
      )}
      <span
        role="status"
        className={`absolute right-0 z-30 w-max ${reasonPlacement === "above" ? "bottom-full mb-1" : "top-full mt-1"} max-w-xs rounded-md bg-gray-900 px-2 py-1 text-xs text-white shadow-lg dark:bg-gray-100 dark:text-gray-900 ${
          blocked && shown ? "animate-pm-menu-in motion-reduce:animate-none" : "hidden"
        }`}
      >
        {blocked && shown ? disabledReason : ""}
      </span>
    </span>
  );
});
