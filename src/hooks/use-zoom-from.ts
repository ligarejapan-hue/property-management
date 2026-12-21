"use client";

/**
 * 画面の動きの改善 P4-1(M28): 写真を押すと、その場所から大きくなる。閉じると元の位置へ戻り、押した写真へ
 * フォーカスを戻す。決まりは src/lib/ui/zoom-from.ts。
 *
 * - open(押した写真の要素): 開く前に呼ぶ(覚えるのは要素だけ)。
 * - panelRef: 大きく出す枠に付ける。付いたときに、押した写真の位置から今の位置へ動かす。
 * - close(): 元の位置へ戻し終わってから onClosed を呼ぶ。押した写真が無くなっていたら・視差効果を減らす人は、すぐ閉じる。
 * - Esc で閉じる(開いている間だけ聞く)。
 */
import { useCallback, useEffect, useRef } from "react";
import { MOTION_MS, prefersReducedMotion } from "@/lib/ui/motion";
import { zoomFromTransform } from "@/lib/ui/zoom-from";

const MOVE = "transform var(--pm-dur-panel) var(--ease-out-soft), opacity var(--pm-dur-panel) var(--ease-out-soft)";

export function useZoomFrom(isOpen: boolean, onClosed: () => void) {
  const originRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const closingRef = useRef(false);
  const onClosedRef = useRef(onClosed);
  useEffect(() => {
    onClosedRef.current = onClosed;
  }, [onClosed]);

  const open = useCallback((origin: HTMLElement | null) => {
    originRef.current = origin;
    closingRef.current = false;
  }, []);

  const attachPanel = useCallback((panel: HTMLElement | null) => {
    panelRef.current = panel;
    const origin = originRef.current;
    if (!panel || !origin || !origin.isConnected || prefersReducedMotion()) return;
    const t = zoomFromTransform(origin.getBoundingClientRect(), panel.getBoundingClientRect());
    if (!t) return;
    panel.style.transition = "none";
    panel.style.transform = t;
    panel.style.opacity = "0.6";
    void panel.offsetWidth;
    panel.style.transition = MOVE;
    panel.style.transform = "";
    panel.style.opacity = "";
  }, []);

  const close = useCallback(() => {
    if (closingRef.current) return;
    const panel = panelRef.current;
    const origin = originRef.current;
    const finish = () => {
      closingRef.current = false;
      onClosedRef.current();
      if (origin?.isConnected) origin.focus({ preventScroll: true });
    };
    const t = panel && origin?.isConnected && !prefersReducedMotion()
      ? zoomFromTransform(origin.getBoundingClientRect(), panel.getBoundingClientRect())
      : null;
    if (!panel || !t) {
      finish();
      return;
    }
    closingRef.current = true;
    panel.style.transition = MOVE;
    panel.style.transform = t;
    panel.style.opacity = "0";
    setTimeout(finish, MOTION_MS.panel);
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, close]);

  return { open, attachPanel, close };
}
