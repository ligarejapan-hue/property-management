/**
 * 画面の動きの改善 P1b(M51): 左のメニューを細くたたむ(アイコンだけにする)。
 *
 * - 広い画面(lg 以上)で、左のメニューを選んでいる人だけに効く(見た目は globals.css の sidebar-mini)。
 * - 覚える場所はこの端末だけ(localStorage の "pm-sidebar"・値は "mini" か無し)。DB には書かない。
 * - html の data-sidebar="mini" が「今の値」の1か所。画面を描く前に boot-script が付ける(ちらつかない)。
 */
import { STORAGE_KEYS } from "@/lib/appearance/boot-script";

export const SIDEBAR_ATTR = "data-sidebar";
export const SIDEBAR_MINI = "mini";
export const SIDEBAR_CHANGE_EVENT = "pm-sidebar-change";

/** 細くたためる幅(globals.css の sidebar-mini と同じ lg=64rem 以上)。 */
export const SIDEBAR_MINI_MEDIA = "(min-width: 64rem)";

function wideEnough(): boolean {
  return typeof window.matchMedia !== "function" || window.matchMedia(SIDEBAR_MINI_MEDIA).matches;
}

/** 覚えた値(この端末で「たたむ」を選んだか)。幅は見ない。 */
export function readSidebarMiniPref(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.getAttribute(SIDEBAR_ATTR) === SIDEBAR_MINI;
}

/**
 * 今たたんだ形で出ているか(覚えた値+広い画面)。
 * ⚠狭い画面(スマホのメニュー)では、覚えた値があっても広い形で出す=ここも false
 *   (true のままだと、スマホでグループを押したときに「広げる」が走り、広い画面の設定まで消える)。
 */
export function readSidebarMini(): boolean {
  if (typeof window === "undefined") return false;
  return readSidebarMiniPref() && wideEnough();
}

export function applySidebarMini(mini: boolean): void {
  const root = document.documentElement;
  if (mini) root.setAttribute(SIDEBAR_ATTR, SIDEBAR_MINI);
  else root.removeAttribute(SIDEBAR_ATTR);
  try {
    if (mini) window.localStorage.setItem(STORAGE_KEYS.sidebar, SIDEBAR_MINI);
    else window.localStorage.removeItem(STORAGE_KEYS.sidebar);
  } catch {
    // 覚えられなくても、画面には反映済み
  }
  window.dispatchEvent(new Event(SIDEBAR_CHANGE_EVENT));
}

/** useSyncExternalStore 用。 */
export function subscribeSidebarMini(onChange: () => void): () => void {
  window.addEventListener(SIDEBAR_CHANGE_EVENT, onChange);
  const mq = typeof window.matchMedia === "function" ? window.matchMedia(SIDEBAR_MINI_MEDIA) : null;
  mq?.addEventListener("change", onChange);
  return () => {
    window.removeEventListener(SIDEBAR_CHANGE_EVENT, onChange);
    mq?.removeEventListener("change", onChange);
  };
}
