/**
 * 画面の動きの改善 P1b(M18): 開いたり閉じたりする欄の「開いているか」を、この端末に覚える。
 *
 * - 覚える場所はこの端末(localStorage・見た目の設定と同じ)。正は無い=消えても閉じた/開いた初めの形に戻るだけ。
 * - ⚠鍵は部品が決めた決まった名前だけ(英小文字・数字・: _ -)。物件の ID・住所・名前などは入れない
 *   (端末に残るものに個人の情報を書かない)。決まりに合わない鍵は覚えない・読まない。
 * - 値は "1"(開いている)か "0"(閉じている)だけ。
 */

const PREFIX = "pm-open:";
const SAFE_KEY = /^[a-z][a-z0-9:_-]{0,63}$/;
/** 同じ画面の中の別の部品に、覚えた値が変わったことを知らせる合図。 */
export const REMEMBERED_OPEN_EVENT = "pm-remembered-open";

export function isSafeOpenKey(key: string): boolean {
  return SAFE_KEY.test(key);
}

function storageKey(key: string): string | null {
  return isSafeOpenKey(key) ? `${PREFIX}${key}` : null;
}

/** 覚えた値。覚えていない・読めない・鍵が決まりに合わないときは null。 */
export function readRememberedOpen(key: string): boolean | null {
  const k = storageKey(key);
  if (!k || typeof window === "undefined") return null;
  try {
    const v = window.localStorage.getItem(k);
    return v === "1" ? true : v === "0" ? false : null;
  } catch {
    return null;
  }
}

export function writeRememberedOpen(key: string, open: boolean): void {
  const k = storageKey(key);
  if (!k || typeof window === "undefined") return;
  try {
    window.localStorage.setItem(k, open ? "1" : "0");
  } catch {
    // 覚えられなくても、画面の開閉はその場で効いている
  }
  window.dispatchEvent(new Event(REMEMBERED_OPEN_EVENT));
}

/** useSyncExternalStore 用: この画面の中の書き込みと、別のタブでの書き込みの両方を聞く。 */
export function subscribeRememberedOpen(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(REMEMBERED_OPEN_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(REMEMBERED_OPEN_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}
