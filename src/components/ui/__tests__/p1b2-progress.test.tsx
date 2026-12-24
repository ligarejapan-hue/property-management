/**
 * 画面の動きの改善 P1b-2(M05 件数付きの円・M45 タブの題名「（完了）」)。
 * vitest は node 環境のため、描画は renderToStaticMarkup、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { ProgressRing, ringRatio } from "../progress-ring";
import { DONE_TITLE_PREFIX, withDonePrefix, withoutDonePrefix } from "@/lib/ui/done-title";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("M05 件数付きの円", () => {
  it("割合は 0〜1 に収める(全体0・負・全体より多い)", () => {
    expect(ringRatio(0, 0)).toBe(0);
    expect(ringRatio(5, 0)).toBe(0);
    expect(ringRatio(-1, 10)).toBe(0);
    expect(ringRatio(5, 10)).toBe(0.5);
    expect(ringRatio(12, 10)).toBe(1);
    expect(ringRatio(Number.NaN, 10)).toBe(0);
  });

  it("読み上げに名前と件数を持ち、件数を文字でも出す", () => {
    const html = renderToStaticMarkup(<ProgressRing value={12} max={50} label="謄本の取得の進み具合" caption="取得中" />);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-label="謄本の取得の進み具合"');
    expect(html).toContain('aria-valuenow="12"');
    expect(html).toContain('aria-valuemax="50"');
    expect(html).toContain('aria-valuetext="12 / 50件"');
    expect(html).toContain(">12 / 50件<");
    expect(html).toContain(">取得中<");
  });

  it("円は変数の時間で伸び、視差効果を減らす人には動かさない", () => {
    const html = renderToStaticMarkup(<ProgressRing value={1} max={2} label="x" />);
    expect(html).toContain("duration-(--pm-dur-ring)");
    expect(html).toContain("motion-reduce:transition-none");
    expect(read("src/app/globals.css")).toContain("--pm-dur-ring: 200ms;");
  });

  it("終わりが全体より多くても、件数は全体で止める", () => {
    const html = renderToStaticMarkup(<ProgressRing value={60} max={50} label="x" />);
    expect(html).toContain('aria-valuenow="50"');
  });
});

describe("M45 タブの題名", () => {
  it("「（完了）」を頭に1回だけ付け、外せる", () => {
    expect(withDonePrefix("物件管理")).toBe(`${DONE_TITLE_PREFIX}物件管理`);
    expect(withDonePrefix(withDonePrefix("物件管理"))).toBe("（完了）物件管理");
    expect(withoutDonePrefix("（完了）物件管理")).toBe("物件管理");
    expect(withoutDonePrefix("物件管理")).toBe("物件管理");
  });

  it("★この画面で動いているのを見たあとで終わったときだけ付け、離れたら外す(ほかの題名は触らない)", () => {
    const hook = read("src/hooks/use-done-title.ts");
    expect(hook).toContain("if (running) sawRunning.current = true;");
    expect(hook).toContain("if (!done || running || !sawRunning.current) return;");
    expect(hook).toContain("if (document.title === marked) document.title = withoutDonePrefix(marked);");
  });

  it("★題名には決まった印だけ(住所・名前・件数を入れない)", () => {
    const lib = read("src/lib/ui/done-title.ts");
    expect(lib).toContain('export const DONE_TITLE_PREFIX = "（完了）";');
    // 題名を書くのは仕組みの1か所だけ(画面から直接書かない)
    for (const f of [
      "src/app/(dashboard)/properties/registry-fetch/[jobId]/page.tsx",
      "src/components/import/bulk-folder-upload.tsx",
      "src/app/(dashboard)/import/page.tsx",
      "src/app/(dashboard)/properties/registry-owner-review/page.tsx",
    ]) {
      expect(read(f), f).not.toContain("document.title");
      expect(read(f), f).toContain("useDoneTitle(");
    }
  });
});

describe("配線(表示だけ=処理の進め方は変えない)", () => {
  it("謄本の一括取得: 円は終わった件数/全体。題名は「完了」の状態になったときだけ", () => {
    const page = read("src/app/(dashboard)/properties/registry-fetch/[jobId]/page.tsx");
    expect(page).toContain("<ProgressRing");
    expect(page).toContain("value={finished}");
    expect(page).toContain("max={c.total}");
    expect(page).toContain('progress?.status === "completed",');
    // 1件ずつ進める・課金済みの失敗で止まる仕組みはそのまま
    // (M62 で進め役を runner へ移した。1件ずつ頼む窓口は同じ)
    expect(page).toContain("bulkRunner.start(jobId, userId, p)");
    expect(read("src/lib/registry-fetch/bulk/runner-instance.ts")).toContain("processNext: processNextRegistryFetchItem,");
    expect(page).not.toContain('role="progressbar"');
  });

  it("まとめて取り込み: 送った件数/全体。題名は送り終わったとき(中断したときは付けない)", () => {
    const src = read("src/components/import/bulk-folder-upload.tsx");
    expect(src).toContain("value={sentCount}");
    expect(src).toContain("max={total}");
    expect(src).toContain("useDoneTitle(uploading, summary !== null);");
    expect(src).not.toContain('role="progressbar"');
  });

  it("名義の一括比較: 始めの件数−今の残り。途中で失敗したら題名は付けない", () => {
    const page = read("src/app/(dashboard)/properties/registry-owner-review/page.tsx");
    expect(page).toContain("setRunStart(list.pending ?? 0);");
    expect(page).toContain("value={runStart - (list.pending ?? 0)}");
    // ★残りが0になって終わったときだけ「（完了）」(止めた・全部失敗・途中の失敗では付けない・@codex #863 P2)
    expect(page).toContain("useDoneTitle(running, !running && runComplete);");
    expect(page).toMatch(/if \(r\.remaining === 0\) \{\s*setRunComplete\(true\);\s*break;\s*\}/);
    expect(page.match(/setRunComplete\(true\)/g)?.length).toBe(1);
    expect(page).toContain("runRegistryOwnerCheckBatch(list.runMax)");
  });

  it("CSV の取り込み: 途中の件数が返らないので円は出さず、題名だけ", () => {
    const page = read("src/app/(dashboard)/import/page.tsx");
    expect(page).not.toContain("<ProgressRing");
    // ★2つの取り込みで印を1つに(片方を始めたら前の「（完了）」を外す・@codex #863 P2)
    expect(page.match(/useDoneTitle\(/g)?.length).toBe(1);
    expect(page).toContain('roBusy === "import" || rpBusy === "import",');
    expect(page).toContain("csvImportDone && roBusy === null && rpBusy === null,");
    expect(page).toMatch(/setRoBusy\("import"\);\s*setCsvImportDone\(false\);/);
    expect(page).toMatch(/setRpBusy\("import"\);\s*setCsvImportDone\(false\);/);
    expect(page).toMatch(/setRoResult\(res\);\s*finishCsvFlow\("ro"\);\s*setCsvImportDone\(true\);/);
    expect(page).toMatch(/setRpResult\(res\);\s*finishCsvFlow\("rp"\);\s*setCsvImportDone\(true\);/);
  });
});
