/**
 * 画面の動きの改善 P7(M25・2026-12-23 発注者承認): 候補の中で、打った言葉と合っている部分を太字にする。
 *
 * - 合っているかの決め方は、物件一覧の検索の色付け(M55・src/lib/ui/highlight.ts)と同じ。
 *   太字にするのは画面に出ている文字の中で、打った言葉(書き方の候補)がそのまま見つかった所だけ。
 *   伏せ字の印を含む言葉は highlight.ts の側で除く(伏せた部分で当たったように見せない)。
 * - 書き方の違いは今の照合の仕組みで揃える: 住所・建物・金融機関・画面の名前=searchVariants(全角/半角・ケ/ヶ)、
 *   人の名前=nameSearchVariants(異体字も)。どちらも半角で出す欄に合わせて半角の書き方も足す。
 * - 候補を探す窓口・間引き・出し始める文字数は変えない(見た目だけ)。
 */
import { displayHalfWidth, nameSearchVariants, searchVariants } from "@/lib/notation";

function withHalfWidth(variants: readonly string[]): string[] {
  return [...new Set(variants.flatMap((v) => [v, displayHalfWidth(v)]))];
}

/** 住所・建物・金融機関・画面の名前の候補で太字にする言葉。 */
export function suggestBoldTerms(query: string): string[] {
  const q = query.trim();
  return q ? withHalfWidth(searchVariants(q)) : [];
}

/** 人の名前(所有者の名前)の候補で太字にする言葉(異体字の書き方も含む)。 */
export function suggestNameBoldTerms(query: string): string[] {
  const q = query.trim();
  return q ? withHalfWidth(nameSearchVariants(q)) : [];
}
