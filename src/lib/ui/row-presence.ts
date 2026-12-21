/**
 * 画面の動きの改善 P3-3(M19): 行を足したら色付きで入れ、消したら縮めて消す決まり。
 *
 * - 新しく入った行 = 前に出していた並びに無かった ID。初めて読み込んだときは、まだ何も出していないので光らせない。
 * - 消す動きは、サーバーで消えたのを確かめてから始める(先に縮めない)。縮め終わるまで待ってから一覧を読み直す。
 *   視差効果を減らす人には縮めない=待たない。
 */
import { MOTION_MS, prefersReducedMotion } from "./motion";

/** 前の並び(まだ何も出していなければ null)に無かった ID を、今の並びの順で返す。 */
export function newIds(prev: ReadonlySet<string> | null, next: readonly string[]): string[] {
  if (prev === null) return [];
  return next.filter((id) => !prev.has(id));
}

/** 縮める動きが終わるまで待つ(視差効果を減らす人はすぐ)。 */
export function afterCollapse(reduced: boolean = prefersReducedMotion()): Promise<void> {
  if (reduced) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, MOTION_MS.collapse));
}
