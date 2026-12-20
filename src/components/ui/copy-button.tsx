"use client";

/**
 * 画面の動きの改善 P1b(M17): コピーのボタン。押すと 1.2 秒だけ「コピーしました」(✓)に変わる。
 *
 * - 時間は MOTION_MS.copiedLife(--pm-copied-life)。ボタンの幅は変わらない(共通 Button の done)。
 * - 読み上げにも「コピーしました」を知らせる。視差効果を減らす人には✓の動きを出さない(Button が受け持つ)。
 * - コピーできなかったときは onError で呼び出し側が知らせる(✓を出さない)。
 * - ⚠コピーする中身は画面に出さない(提出ページの URL などの秘密のリンクも、今までどおり画面に全部を出さない)。
 */
import { useEffect, useRef, useState } from "react";
import { Button, type ButtonProps } from "./button";
import { MOTION_MS } from "@/lib/ui/motion";

export interface CopyButtonProps extends Omit<ButtonProps, "onClick" | "done" | "doneLabel"> {
  /** コピーする文字(押したときに読む)。 */
  getText: () => string;
  copiedLabel?: string;
  onCopied?: () => void;
  onError?: () => void;
}

export function CopyButton({ getText, copiedLabel = "コピーしました", onCopied, onError, children, ...rest }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = () => {
    const done = () => {
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), MOTION_MS.copiedLife);
      onCopied?.();
    };
    try {
      navigator.clipboard.writeText(getText()).then(done, () => onError?.());
    } catch {
      onError?.();
    }
  };

  return (
    <>
      <Button {...rest} done={copied} doneLabel={copiedLabel} onClick={copy}>
        {children}
      </Button>
      <span role="status" className="sr-only">
        {copied ? copiedLabel : ""}
      </span>
    </>
  );
}
