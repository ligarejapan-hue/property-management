/**
 * 画面の動きの改善 P3-4(M55): 検索した言葉を色付けして出す(決まりは src/lib/ui/highlight.ts)。
 * 出す文字そのものは変えない(色付けの <mark> で包むだけ)。候補が無ければそのまま出す。
 */
import { highlightParts } from "@/lib/ui/highlight";

export function HighlightText({ text, terms }: { text: string; terms: readonly string[] }) {
  const parts = highlightParts(text, terms);
  if (parts.length === 1 && !parts[0].hit) return <>{text}</>;
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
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
