"use client";

/**
 * 画面の動きの改善 P2(M11): 自動計算で変わった数字を一瞬色付けし、「変わりました」の印を出す。
 *
 * - 前に出していた値と比べて変わったときだけ(初めて出したとき・計算できない→できないは光らない)。
 * - 色は data-pm-changed(globals.css)。視差効果を減らす人には色の動きを出さず、印の文字だけを残す(知らせは残す)。
 * - 印は MOTION_MS.flash のあとに消える。計算の式・値はここでは扱わない(出すだけ)。
 */
import { useEffect, useState, type ReactNode } from "react";
import { MOTION_MS } from "@/lib/ui/motion";

export function ChangedValue({ value, children }: { value: number | null; children: ReactNode }) {
  const [seen, setSeen] = useState(value);
  const [tick, setTick] = useState(0);
  const [cleared, setCleared] = useState(0);
  if (value !== seen) {
    setSeen(value);
    if (seen !== null && value !== null) setTick(tick + 1);
  }
  useEffect(() => {
    if (tick === 0) return;
    const t = setTimeout(() => setCleared(tick), MOTION_MS.flash);
    return () => clearTimeout(t);
  }, [tick]);
  const active = tick !== cleared;
  return (
    <span key={tick} data-pm-changed={active ? "" : undefined} className="rounded px-0.5">
      {children}
      {active && (
        <span className="ml-1 rounded bg-amber-100 px-1 align-middle text-[10px] font-normal text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
          変わりました
        </span>
      )}
    </span>
  );
}
