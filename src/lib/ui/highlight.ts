/**
 * 画面の動きの改善 P3-4(M55): 検索した言葉を、一覧の中で色付けする決まり。
 *
 * - 色付けするのは **画面に出している文字の中で、検索した言葉(書き方の候補)がそのまま見つかった所だけ**。
 *   サーバーがどの欄で当てたかは使わない=出していない欄・伏せた部分で当たったことは見せない。
 * - 伏せ字の印(* ＊ ● ○ ■ □ ×)を含む候補は使わない(伏せた文字と重なって当たったように見せない)。
 * - 英字の大小は区別しない。大小を変えると文字数が変わる文字があるときは、色付けしない。
 */
export interface HighlightPart {
  text: string;
  hit: boolean;
}

const MASK_CHARS = /[*＊●○■□×]/;

/** 色付けに使う候補(空・伏せ字の印を含む候補を除き、長い順)。 */
export function highlightTerms(variants: readonly string[]): string[] {
  const terms = new Set<string>();
  for (const v of variants) {
    const t = v.trim();
    if (t === "" || MASK_CHARS.test(t)) continue;
    terms.add(t);
  }
  return [...terms].sort((a, b) => b.length - a.length);
}

export function highlightParts(text: string, variants: readonly string[]): HighlightPart[] {
  const terms = highlightTerms(variants);
  if (text === "" || terms.length === 0) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  if (lower.length !== text.length) return [{ text, hit: false }];
  const lowerTerms = terms.map((t) => t.toLowerCase()).filter((t, i) => t.length === terms[i].length);
  const parts: HighlightPart[] = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    const term = lowerTerms.find((t) => lower.startsWith(t, i));
    if (term) {
      if (plain) parts.push({ text: plain, hit: false });
      plain = "";
      parts.push({ text: text.slice(i, i + term.length), hit: true });
      i += term.length;
    } else {
      plain += text[i];
      i += 1;
    }
  }
  if (plain) parts.push({ text: plain, hit: false });
  return parts;
}
