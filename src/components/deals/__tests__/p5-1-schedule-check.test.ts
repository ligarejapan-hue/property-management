/**
 * 画面の動きの改善 P5-1(M07 段取りのチェックの動き・時期ごとの「完了の数/項目の数」)。
 * vitest は node 環境のため、配線はソースの文字で確かめる(新しく完了になった ID の見分けは P3-3 の useFreshIds=そのテストで確かめ済み)。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const src = read("src/components/deals/deal-schedule.tsx");
const css = read("src/app/globals.css");

describe("段取りのチェック(M07)", () => {
  it("完了になった項目(対象外は除く)を、今ある useFreshIds で見分ける=初めて出したときは弾ませない", () => {
    expect(src).toContain("const justDone = useFreshIds(items.filter((i) => i.completed && !i.excluded).map((i) => i.id));");
    expect(src).toContain('data-pm-done-in={justDone ? "" : undefined}');
    expect(src).toContain("justDone={justDone.has(i.id)}");
  });

  it("弾む動きは 0.2 秒以内(--pm-dur-toggle=160ms)・視差効果を減らす人には動かさない", () => {
    expect(css).toContain("--pm-dur-toggle: 160ms;");
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*input\[data-pm-done-in\] \{\s*animation: pm-check-in var\(--pm-dur-toggle\)/);
    expect(css).toContain("@keyframes pm-check-in {");
  });

  it("保存して読み直すまで押せないのは今のまま(処理中は全部の箱が押せない)", () => {
    expect(src).toContain("disabled={item.excluded || actions.busy}");
  });
});

describe("時期ごとの「完了の数/項目の数」", () => {
  it("見出しに出す。読み上げは「N/M件完了」", () => {
    expect(src).toContain("<GroupCount rows={rows} justDone={justDone} />");
    expect(src).toContain("{doneN}/{rows.length}");
    expect(src).toContain('<span className="sr-only">件完了</span>');
  });

  it("この時期で完了が増えたときだけ数を弾ませる(視差効果を減らす人には動かさない)", () => {
    expect(src).toContain("const bumped = rows.some((r) => justDone.has(r.id));");
    expect(src).toContain('key={bumped ? `bump-${doneN}` : "still"}');
    expect(src).toContain('${bumped ? "animate-pm-pop motion-reduce:animate-none" : ""}');
  });
});
