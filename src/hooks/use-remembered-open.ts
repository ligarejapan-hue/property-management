"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  readRememberedOpen,
  subscribeRememberedOpen,
  writeRememberedOpen,
} from "@/lib/ui/remembered-open";

const serverSnapshot = () => null;

/**
 * 画面の動きの改善 P1b(M18): 開閉を覚える欄の状態。
 * 覚えた値が無いときは fallback(「いまいる画面の欄なら開く」など、呼び出し側の決まり)。
 * サーバーでの描画とその直後は覚えた値を読まない(fallback の形)=描き終えてから覚えた形にそろう。
 */
export function useRememberedOpen(key: string, fallback: boolean): [boolean, (open: boolean) => void] {
  const remembered = useSyncExternalStore(
    subscribeRememberedOpen,
    () => readRememberedOpen(key),
    serverSnapshot,
  );
  const setOpen = useCallback((open: boolean) => writeRememberedOpen(key, open), [key]);
  return [remembered ?? fallback, setOpen];
}
