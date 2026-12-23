/**
 * 画面の動きの改善 P3-4(M55): 検索した言葉を色付けして出す(決まりは src/lib/ui/highlight.ts)。
 * 出す文字そのものは変えない(色付けの <mark> で包むだけ)。候補が無ければそのまま出す。
 * P7(M25): look="bold" は、入力中の候補で合っている部分を太字で見せる(色は変えない)。
 */
import { highlightParts } from "@/lib/ui/highlight";

export function HighlightText({
  text,
  terms,
  look = "mark",
}: {
  text: string;
  terms: readonly string[];
  /** mark=色付け(検索した一覧・M55) / bold=太字(入力中の候補・M25) */
  look?: "mark" | "bold";
}) {
  const parts = highlightParts(text, terms);
  if (parts.length === 1 && !parts[0].hit) return <>{text}</>;
  return (
    <>
      {parts.map((p, i) =>
        p.hit && look === "bold" ? (
          <b key={i} className="font-bold" data-suggest-hit="">
            {p.text}
          </b>
        ) : p.hit ? (
          <mark key={i} className="rounded-sm bg-amber-100 px-0 text-inherit dark:bg-amber-500/30">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}
