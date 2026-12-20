/**
 * 画面の動きの改善 P2(M26): 金額の欄に、打つたびに3けたのカンマを付ける。
 *
 * - 数字(全角も)とカンマ・空白だけの文字のときだけ付け直す。それ以外(「3280万」「価格応談」「1.5」など)は
 *   打ったまま残す=読み取り(parseYen / parseYenText)は今までどおりで、勝手に数字を消さない。
 * - カーソルは「左にある数字の数」が同じ所へ戻す(カンマが増えても打っている位置がずれない)。
 * - 保存する値は今までどおり。読み取りはどちらもカンマを外して読む。
 */
import { formatYenJa } from "@/lib/yen-man";

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** 付け直した文字と、カーソルの位置。付け直さない文字のときは null。 */
export function groupDigitsTyping(text: string, caret: number | null): { text: string; caret: number | null } | null {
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
export function applyGroupedDigits(el: HTMLInputElement): void {
  const r = groupDigitsTyping(el.value, el.selectionStart);
  if (!r || r.text === el.value) return;
  el.value = r.text;
  if (r.caret !== null && typeof document !== "undefined" && document.activeElement === el) {
    el.setSelectionRange(r.caret, r.caret);
  }
}
