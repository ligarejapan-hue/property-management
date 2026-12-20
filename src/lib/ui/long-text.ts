/**
 * 画面の動きの改善 P2-3(M38・M54・docs/ui-motion/plan.md): 長い文の欄と、長い文の表示の決まり。
 * 画面の部品(src/components/ui/grow-textarea.tsx・expandable-text.tsx)はここだけを使う。
 */

/**
 * 文字数の数え方。前後の空白は数えない(コメントは前後の空白を除いて送る・物件の欄は
 * 「前後の空白は数えません」の決まり)。数え方は保存のときのサーバー(zod の max=文字列の長さ)と同じ。
 */
export function countChars(text: string): number {
  return text.trim().length;
}

/** 上限の9割から「もうすぐ上限」(見本4-11 の 180 / 200 と同じ割合)。 */
export const NEAR_LIMIT_RATIO = 0.9;

export type CounterTone = "plain" | "near" | "over";

/**
 * 欄の右下に出す文字数。上限があれば「n / 上限」、無ければ「n文字」。
 * 色だけで知らせないよう、上限を超えたら文でも出す。
 */
export function counterView(count: number, max?: number): { label: string; tone: CounterTone } {
  if (max == null) return { label: `${count}文字`, tone: "plain" };
  if (count > max) return { label: `${count} / ${max}・上限を超えています`, tone: "over" };
  if (count >= Math.ceil(max * NEAR_LIMIT_RATIO)) return { label: `${count} / ${max}`, tone: "near" };
  return { label: `${count} / ${max}`, tone: "plain" };
}

/**
 * 欄の高さ。中身の高さに合わせて伸ばし、上限の高さを超えたら上限で止めて中で動かす。
 * contentPx = 枠線も含めた中身の高さ。
 */
export function growHeight(contentPx: number, maxPx: number): { height: number; scroll: boolean } {
  if (contentPx > maxPx) return { height: maxPx, scroll: true };
  return { height: Math.ceil(contentPx), scroll: false };
}

/** 切った行数より中身が長いか(「続きを読む」を出すか)。1px までの差は丸めの揺れとして見ない。 */
export function hasMoreText(contentPx: number, clipPx: number): boolean {
  return contentPx - clipPx > 1;
}

/**
 * 「続きを読む／閉じる」を押したときに、表示枠の max-height へ順に入れる値。
 * - 開く: 中身の高さ(px)へ伸ばす → 伸びきったら(transitionend)"none"(あとで幅が変わっても切れない)。
 *   視差効果を減らす人には動かさない=すぐ "none"。
 * - 閉じる: いったん今の高さ(px)に止めてから ""(=CSS の「N 行ぶん」)へ縮める。
 *   "none" から縮めると動かないため。視差効果を減らす人にはすぐ ""。
 */
export function clampSteps(opening: boolean, contentPx: number, reduced: boolean): string[] {
  if (opening) return reduced ? ["none"] : [`${Math.ceil(contentPx)}px`];
  return reduced ? [""] : [`${Math.ceil(contentPx)}px`, ""];
}
