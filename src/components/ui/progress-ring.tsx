/**
 * 画面の動きの改善 P1b(M05): 時間のかかる処理の進み具合を、件数付きの円で出す(見本1-05)。
 *
 * - 円は終わった件数の割合だけ伸びる(--pm-dur-ring で滑らかに)。視差効果を減らす人には動かさない。
 * - 読み上げ: role=progressbar に件数(「12 / 50件」)を持たせる。
 * - 表示だけの部品。処理の進め方(1件ずつ・止まる条件など)は呼び出し側のまま。
 */
import type { ReactNode } from "react";

const SIZE = 72;
const R = 30;
const STROKE = 7;
const CIRC = 2 * Math.PI * R;

export type ProgressRingTone = "indigo" | "emerald";

const TONE: Record<ProgressRingTone, string> = {
  indigo: "text-indigo-500 dark:text-indigo-400",
  emerald: "text-emerald-500 dark:text-emerald-400",
};

/** 円の伸びた割合(0〜1)。件数がおかしいとき(全体が0・終わりが全体より多い)も円からはみ出さない。 */
export function ringRatio(value: number, max: number): number {
  if (!(max > 0) || !(value > 0)) return 0;
  return Math.min(1, value / max);
}

export interface ProgressRingProps {
  value: number;
  max: number;
  /** 何の進み具合か(読み上げの名前)。例:「謄本の取得」 */
  label: string;
  /** 件数の単位(既定「件」)。 */
  unit?: string;
  tone?: ProgressRingTone;
  /** 件数の下に出す一言(「取得しています」など)。 */
  caption?: ReactNode;
}

export function ProgressRing({ value, max, label, unit = "件", tone = "indigo", caption }: ProgressRingProps) {
  const ratio = ringRatio(value, max);
  const safeValue = Math.max(0, Math.min(value, max));
  const text = `${safeValue.toLocaleString()} / ${max.toLocaleString()}${unit}`;
  return (
    <div className="flex items-center gap-3.5">
      <svg
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={safeValue}
        aria-valuetext={text}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="h-[72px] w-[72px] shrink-0 -rotate-90"
      >
        <circle
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={R}
          fill="none"
          strokeWidth={STROKE}
          stroke="currentColor"
          className="text-gray-200 dark:text-gray-700"
        />
        <circle
          data-ring-fill
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={R}
          fill="none"
          strokeWidth={STROKE}
          stroke="currentColor"
          strokeLinecap="round"
          strokeDasharray={CIRC}
          strokeDashoffset={CIRC * (1 - ratio)}
          className={`transition-[stroke-dashoffset] duration-(--pm-dur-ring) ease-linear motion-reduce:transition-none ${TONE[tone]}`}
        />
      </svg>
      <div>
        <div className="text-lg font-semibold tabular-nums text-gray-900 dark:text-gray-100">{text}</div>
        {caption && <div className="text-xs text-gray-500 dark:text-gray-400">{caption}</div>}
      </div>
    </div>
  );
}
