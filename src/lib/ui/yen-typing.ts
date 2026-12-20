/**
 * 画面の動きの改善 P2(M26): 金額の欄に、打つたびに3けたのカンマを付ける。
 *
 * - 数字(全角も)とカンマ・空白だけの文字のときだけ付け直す。それ以外(「3280万」「価格応談」「1.5」など)は
 *   打ったまま残す=読み取り(parseYen / parseYenText)は今までどおりで、勝手に数字を消さない。
 * - カーソルは「左にある数字の数」が同じ所へ戻す(カンマが増えても打っている位置がずれない)。
 * - 保存する値は今までどおり。読み取りはどちらもカンマを外して読む。
 * - カンマだけを消した(Delete・Backspace)ときは、その先・手前の数字を1つ消す(付け直したカンマで止まらない・@codex)。
 */
import { formatYenJa } from "@/lib/yen-man";

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** 消したのがカンマ1つだけなら、その隣の数字も消した文字とカーソル(前へ消す=Delete は先の数字・後ろへ=Backspace は手前の数字)。 */
export function dropDigitBesideDeletedComma(
  text: string,
  caret: number | null,
  prev: string | null | undefined,
  inputType: string | null | undefined,
): { text: string; caret: number | null } {
  if (caret === null || typeof prev !== "string" || prev.length !== text.length + 1) return { text, caret };
  if (prev[caret] !== "," || prev.slice(0, caret) + prev.slice(caret + 1) !== text) return { text, caret };
  if (inputType === "deleteContentForward") {
    return /\d/.test(text[caret] ?? "") ? { text: text.slice(0, caret) + text.slice(caret + 1), caret } : { text, caret };
  }
  if (inputType === "deleteContentBackward") {
    return caret > 0 && /\d/.test(text[caret - 1] ?? "") ? { text: text.slice(0, caret - 1) + text.slice(caret), caret: caret - 1 } : { text, caret };
  }
  return { text, caret };
}

/** 付け直した文字と、カーソルの位置。付け直さない文字のときは null。prev・inputType を渡すとカンマだけの削除を扱う。 */
export function groupDigitsTyping(
  rawText: string,
  rawCaret: number | null,
  prev?: string | null,
  inputType?: string | null,
): { text: string; caret: number | null } | null {
  const { text, caret } = dropDigitBesideDeletedComma(rawText, rawCaret, prev, inputType);
  const stripped = text.normalize("NFKC").replace(/[,\s]/g, "");
  if (stripped !== "" && !/^\d+$/.test(stripped)) return null;
  const grouped = group(stripped);
  if (caret === null) return { text: grouped, caret: null };
  const digitsBefore = text.slice(0, caret).normalize("NFKC").replace(/\D/g, "").length;
  let pos = 0;
  let seen = 0;
  while (pos < grouped.length && seen < digitsBefore) {
    if (grouped[pos] !== ",") seen += 1;
    pos += 1;
  }
  return { text: grouped, caret: pos };
}

/** 円の金額の読み方(1万円以上だけ・「＝4,280万円」「＝4,280万5,000円」)。それ未満・読めないときは空。 */
export function manReading(yen: number | null): string {
  if (yen === null || !Number.isSafeInteger(yen) || yen < 10000) return "";
  return `＝${formatYenJa(yen)}`;
}

/** 入力欄にカンマを付け直す(打っている途中の日本語入力の間は触らない=呼び出し側が確かめる)。 */
export function applyGroupedDigits(el: HTMLInputElement, prev?: string | null, inputType?: string | null): void {
  const r = groupDigitsTyping(el.value, el.selectionStart, prev, inputType);
  if (!r || r.text === el.value) return;
  el.value = r.text;
  if (r.caret !== null && typeof document !== "undefined" && document.activeElement === el) {
    el.setSelectionRange(r.caret, r.caret);
  }
}
