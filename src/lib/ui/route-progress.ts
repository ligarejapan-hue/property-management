/**
 * 画面の動きの改善 P1a(M14): 画面を移るときに上の細い線を出すかの判断。
 *
 * 線を出すのは「この画面の中の、別の場所へのリンクを、ふつうに押したとき」だけ。
 * - 新しいタブ・窓で開く(target が _self 以外・Ctrl/⌘/Shift/Alt・中ボタン)・ダウンロード → 出さない
 * - 別のサイト・mailto: など → 出さない
 * - 同じ場所(# だけ違う・まったく同じ)→ 出さない(移らないので線が消えない)
 * 判断はここだけ。描くのは src/components/layout/route-progress.tsx。
 */
export interface LinkClick {
  /** a 要素の href を絶対 URL にしたもの(a.href)。 */
  href: string;
  target: string | null;
  download: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

export interface CurrentLocation {
  /** location.href */
  href: string;
}

export function shouldStartProgress(click: LinkClick, current: CurrentLocation): boolean {
  if (click.defaultPrevented) return false;
  if (click.button !== 0) return false;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (click.download) return false;
  if (click.target && click.target !== "" && click.target !== "_self") return false;
  let next: URL;
  let now: URL;
  try {
    next = new URL(click.href);
    now = new URL(current.href);
  } catch {
    return false;
  }
  if (next.protocol !== "http:" && next.protocol !== "https:") return false;
  if (next.origin !== now.origin) return false;
  // # より前が同じなら、画面は移らない。
  return next.pathname + next.search !== now.pathname + now.search;
}

/** 移った先の場所の印(パスと ? 以降)。これが変わったら線を伸ばしきって消す。 */
export function locationKey(pathname: string | null, search: string): string {
  return `${pathname ?? ""}${search}`;
}
