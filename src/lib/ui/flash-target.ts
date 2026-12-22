/**
 * 画面の動きの改善 P1b(M50): 押せないボタンを押したとき、直す場所を見せて光らせる。
 *
 * - 光らせるのは data-pm-flash(globals.css)。MOTION_MS.flash のあとに外す。
 *   視差効果を減らす人には、動く光を出さず枠だけを出す(知らせは残す)。
 * - 見える所まで動かし、中の最初の入力欄へフォーカスを移す(キーボードでもそこから直せる)。
 *   focus: false のときはフォーカスを動かさない(P5-3「次の違い」=続けて押せるようボタンに残す)。
 */
import { MOTION_MS, prefersReducedMotion } from "./motion";

const FOCUSABLE = 'input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])';

const timers = new WeakMap<Element, ReturnType<typeof setTimeout>>();

/** 光らせた(場所が見つかった)とき true。 */
export function flashTarget(id: string, opts: { focus?: boolean } = {}): boolean {
  if (typeof document === "undefined") return false;
  const el = document.getElementById(id);
  if (!el) return false;
  el.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
  if (opts.focus !== false) {
    const field = el.matches(FOCUSABLE) ? el : el.querySelector<HTMLElement>(FOCUSABLE);
    (field as HTMLElement | null)?.focus({ preventScroll: true });
  }
  // 続けて押したときは光り直す(付け直して動きを初めから)。
  const prev = timers.get(el);
  if (prev) clearTimeout(prev);
  el.removeAttribute("data-pm-flash");
  void (el as HTMLElement).offsetWidth;
  el.setAttribute("data-pm-flash", "");
  timers.set(
    el,
    setTimeout(() => {
      el.removeAttribute("data-pm-flash");
      timers.delete(el);
    }, MOTION_MS.flash),
  );
  return true;
}
