/**
 * 画面の動きの改善 P4-1(M28): 写真を押すと、その場所から大きくなる。閉じると元の位置へ戻る決まり。
 *
 * 大きく出した枠(to)を、押した写真(from)の位置・大きさに見えるように動かす transform を作る。
 * 縦横の比は変えない(小さい方の比で縮める)。大きさが分からないときは null=動かさずに出す。
 */
export interface RectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

const round = (n: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

export function zoomFromTransform(from: RectLike, to: RectLike): string | null {
  if (!(from.width > 0 && from.height > 0 && to.width > 0 && to.height > 0)) return null;
  const scale = Math.min(from.width / to.width, from.height / to.height);
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  if (![scale, dx, dy].every(Number.isFinite)) return null;
  return `translate(${round(dx, 1)}px, ${round(dy, 1)}px) scale(${round(scale, 3)})`;
}
