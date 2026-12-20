/**
 * 画面の動きの改善 P2(M10・M12): 保存したら直した欄だけを一瞬色付けする/保存していない変更を見つける。
 *
 * 画面の部品(取引のタブ・物件の基本情報など)は保存のあと作り直されることが多く、欄そのものは残らない。
 * そこで「まとまり(scope)の中で何番目の欄か」で覚え、作り直したあとも欄の数が同じときだけ同じ番目を光らせる。
 * 数が違う(行を足した・消した・別の欄が出た)ときは光らせない=違う欄を光らせることはない(光らないだけ)。
 *
 * ⚠欄の中身(氏名・住所など)は比べるためにだけ読み、どこにも書き出さない(画面・ログ・保存に出さない)。
 */
import { MOTION_MS } from "./motion";

/** 値を持たない入力(隠し・ファイル・ボタン)。比べない。 */
const SKIPPED_INPUT_TYPES = ["hidden", "file", "button", "submit", "reset"];

/**
 * 比べる欄。入力欄・スイッチ(`role="switch"` のボタン=宅配ボックス・集合ポストの有無など)と、
 * 表示だけの欄(`data-pm-watch` を付けた要素)。
 */
export const WATCHED_FIELD_SELECTOR = `input${SKIPPED_INPUT_TYPES.map((t) => `:not([type="${t}"])`).join("")}, select, textarea, [role="switch"], [data-pm-watch]`;

/** これを付けた要素の中は見ない(検索の欄など、保存しない入力)。 */
export const NO_WATCH_ATTR = "data-pm-nowatch";

/** 色付けの印(globals.css)。 */
export const SAVED_ATTR = "data-pm-saved";

/** まとまりの中の、比べる欄(画面の並び順)。 */
export function watchedFields(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(WATCHED_FIELD_SELECTOR)).filter(
    (el) => !el.closest(`[${NO_WATCH_ATTR}]`),
  );
}

function isCheckLike(el: Element): boolean {
  if (el.tagName !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  return type === "checkbox" || type === "radio";
}

/** 欄の今の値(比べるためだけ)。 */
export function fieldValue(el: Element): string {
  if (el.getAttribute("role") === "switch") return el.getAttribute("aria-checked") === "true" ? "1" : "0";
  if (el.tagName === "INPUT") {
    const input = el as HTMLInputElement;
    return isCheckLike(el) ? (input.checked ? "1" : "0") : input.value;
  }
  if (el.tagName === "SELECT" || el.tagName === "TEXTAREA") return (el as HTMLSelectElement | HTMLTextAreaElement).value;
  return el.textContent ?? "";
}

/** 比べる欄か(検索の欄などを除く)。 */
export function isWatchedField(el: EventTarget | null): el is HTMLElement {
  const node = el as HTMLElement | null;
  return (
    typeof node?.matches === "function" && node.matches(WATCHED_FIELD_SELECTOR) && !node.closest(`[${NO_WATCH_ATTR}]`)
  );
}

/**
 * 最初に触ったときの値(覚えていない欄は undefined)と今の値が違う番目。純関数。
 * 覚えていない欄(触っていない・あとから出た欄)は直していないとみなす。
 */
export function editedIndexes<T>(
  fields: readonly T[],
  initialOf: (field: T) => string | undefined,
  valueOf: (field: T) => string,
): number[] {
  const out: number[] = [];
  fields.forEach((field, i) => {
    const before = initialOf(field);
    if (before !== undefined && before !== valueOf(field)) out.push(i);
  });
  return out;
}

/**
 * まとまりに保存していない変更があるか。純関数。
 * 値を変えた欄がある、または初めて触ったときより欄が減った(保存してある行を消した)とき。
 * 増えただけ(行を足した・編集の欄を開いた)は、足した欄に打つまで変更とみなさない。
 */
export function scopeIsDirty(input: { editedField: boolean; baseCount: number | undefined; nowCount: number }): boolean {
  return input.editedField || (input.baseCount !== undefined && input.nowCount < input.baseCount);
}

/** 前と後で値が違う番目(数が違えば比べない=空)。純関数。 */
export function changedIndexes(before: readonly string[], after: readonly string[]): number[] {
  if (before.length !== after.length) return [];
  const out: number[] = [];
  for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) out.push(i);
  return out;
}

/** 光らせる要素。チェックの箱は小さいので、包んでいる label ごと光らせる。 */
function flashTargetOf(el: HTMLElement): HTMLElement {
  return isCheckLike(el) ? (el.closest<HTMLElement>("label") ?? el) : el;
}

/** 1つの欄を MOTION_MS.flash の間だけ色付けする(続けて保存しても最初から光り直す)。 */
export function flashSavedField(el: HTMLElement): void {
  const target = flashTargetOf(el);
  target.removeAttribute(SAVED_ATTR);
  void target.offsetWidth; // 動きを最初からやり直す
  target.setAttribute(SAVED_ATTR, "");
  setTimeout(() => target.removeAttribute(SAVED_ATTR), MOTION_MS.flash);
}

/**
 * 番目を指定して光らせる。今の欄の数が `expectedCount` と違えば何もしない(違う欄を光らせない)。
 * 光らせた数を返す。
 */
export function flashFieldsAt(root: ParentNode, indexes: readonly number[], expectedCount: number): number {
  if (indexes.length === 0) return 0;
  const fields = watchedFields(root);
  if (fields.length !== expectedCount) return 0;
  let n = 0;
  for (const i of indexes) {
    const el = fields[i];
    if (!el) continue;
    flashSavedField(el);
    n++;
  }
  return n;
}
