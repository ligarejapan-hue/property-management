/**
 * 画面の動きの改善 P5-2(M31): 週の予定を切り替えたら、進んだ向きへ横に滑らせる決まり。
 * 週の始まり(YYYY-MM-DD)を比べる。先の週へ=右から入る("next")・前の週へ=左から入る("prev")。
 * 初めて出したとき・同じ週(読み直し・自分/全員の切り替え)は滑らせない(null)。
 */
export type WeekSlide = "next" | "prev" | null;

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function weekSlideDirection(prev: string | null, next: string): WeekSlide {
  if (prev === null || prev === next || !YMD.test(prev) || !YMD.test(next)) return null;
  return next > prev ? "next" : "prev";
}
