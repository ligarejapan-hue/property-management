"use client";

/**
 * 画面の動きの改善 P1a(M03・docs/ui-motion/plan.md): 入力の間違いの欄だけを小さく揺らし、
 * 欄のすぐ下に理由を出す部品。
 *
 * 使い方(欄ごと):
 *   const err = fieldErrorFor(fieldError, "price");       // { message, nonce } | null
 *   <FieldShake error={err}>
 *     <input aria-invalid={err ? true : undefined} aria-describedby={err ? fieldErrorId("price") : undefined} />
 *   </FieldShake>
 *   <FieldErrorText id={fieldErrorId("price")} error={err} />
 *
 * - 揺らすのは nonce が変わったとき(同じ間違いのまま、もう一度保存を押しても揺らす)。
 * - 「視差効果を減らす」を選んだ人には揺らさない(motion-reduce)。枠の色と理由の文字は残す。
 * - 理由の文に、入力した中身(名前・住所など)を繰り返さない(呼び出し側の決まり)。
 * - 色だけで伝えない: 理由の文字とアイコンを出す。
 */
import { useState, type ReactNode } from "react";
import { AlertCircle } from "lucide-react";

export interface FieldErrorState {
  key: string;
  message: string;
  /** 保存を押すたびに増やす(同じ欄・同じ理由でも揺らし直す)。 */
  nonce: number;
}

export type FieldErrorView = { message: string; nonce: number } | null;

/** 画面の1つの間違い(または無し)から、その欄の分だけを取り出す。 */
export function fieldErrorFor(state: FieldErrorState | null, key: string): FieldErrorView {
  return state && state.key === key ? { message: state.message, nonce: state.nonce } : null;
}

/** 次の間違い(nonce を前より1つ進める)。 */
export function nextFieldError(prev: FieldErrorState | null, key: string, message: string): FieldErrorState {
  return { key, message, nonce: (prev?.nonce ?? 0) + 1 };
}

/** 理由の文の id(欄の aria-describedby に渡す)。 */
export function fieldErrorId(key: string): string {
  return `field-error-${key}`;
}

export function FieldShake({
  error,
  children,
  className,
}: {
  error: FieldErrorView;
  children?: ReactNode;
  className?: string;
}) {
  // nonce が変わったら揺らす(描画中に前の値と比べて1回だけ直す=effect を使わない)。
  const [seen, setSeen] = useState<number | null>(null);
  const [shaking, setShaking] = useState(false);
  const nonce = error?.nonce ?? null;
  if (nonce !== seen) {
    setSeen(nonce);
    setShaking(nonce !== null);
  }
  return (
    <div
      data-field-shake={shaking ? "on" : undefined}
      onAnimationEnd={() => setShaking(false)}
      className={
        [shaking ? "animate-pm-shake motion-reduce:animate-none" : "", error ? "rounded-md ring-2 ring-red-500/70 dark:ring-red-400/70" : "", className ?? ""]
          .filter(Boolean)
          .join(" ") || undefined
      }
    >
      {children}
    </div>
  );
}

export function FieldErrorText({ id, error }: { id: string; error: FieldErrorView }) {
  if (!error) return null;
  return (
    <p id={id} role="alert" className="mt-1 flex items-start gap-1 text-xs text-red-700 dark:text-red-300">
      <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{error.message}</span>
    </p>
  );
}
