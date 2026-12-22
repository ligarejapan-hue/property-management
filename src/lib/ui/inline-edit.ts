/**
 * 画面の動きの改善 P6(M66・docs/ui-motion/plan.md): 表の中でそのまま直すときのキーの決まり。
 *
 * - Enter=保存・Esc=取り消し。
 * - 日本語の変換中(isComposing・古いブラウザの keyCode 229)の Enter は保存にしない(変換を決めるだけ)。
 *   変換中の Esc も取り消しにしない(変換をやめるだけ)。
 */
export type InlineEditKey = "save" | "cancel" | null;

export function inlineEditKey(e: { key: string; isComposing?: boolean; keyCode?: number }): InlineEditKey {
  if (e.isComposing || e.keyCode === 229) return null;
  if (e.key === "Enter") return "save";
  if (e.key === "Escape" || e.key === "Esc") return "cancel";
  return null;
}

type KeyLike = { key: string; isComposing?: boolean; keyCode?: number; preventDefault: () => void };
type InputLike = { value: string };

/**
 * いつも入力欄の所(段取りの期限)の決まり。React を使わない=テストで確かめられる。
 * - Enter: 変わっていれば保存。続けて欄から離れても二重に送らない。
 * - Esc: 元の値に戻し、そのあと欄から離れても保存しない(次に打ち直すまで)。
 * - 離れたとき: Esc していなければ、変わっていれば保存(今の動きのまま)。
 */
export function createInlineInputController() {
  let skipBlur = false;
  const saveIfChanged = (el: InputLike, original: string, onSave: (v: string) => void) => {
    if (el.value && el.value !== original) onSave(el.value);
  };
  return {
    keyDown(e: KeyLike, el: InputLike, original: string, onSave: (v: string) => void) {
      const k = inlineEditKey(e);
      if (k === null) return;
      e.preventDefault();
      skipBlur = true;
      if (k === "cancel") el.value = original;
      else saveIfChanged(el, original, onSave);
    },
    input() {
      skipBlur = false;
    },
    blur(el: InputLike, original: string, onSave: (v: string) => void) {
      if (skipBlur) {
        skipBlur = false;
        return;
      }
      saveIfChanged(el, original, onSave);
    },
  };
}
