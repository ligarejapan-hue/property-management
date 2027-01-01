// @vitest-environment node
/**
 * 下線の読み取りを別のスレッドで行う版(extract-worker.ts)。同じスレッドの版と同じ結果になること、
 * 時間・ページ・数値の量の上限で止まること。⚠ 内容はすべて架空（テストの中で組み立てた PDF）。
 */
import { describe, it, expect } from "vitest";
import { extractStrikeLinesFromPdf, REGISTRY_STRIKE_MAX_PAGES, RegistryPdfPageLimitError } from "../extract";
import { extractStrikeLinesInWorker, STRIKE_WORKER_SOURCE } from "../extract-worker";
import { kouWith } from "./helpers";
import { buildFixturePdf } from "./pdf-fixture";

const DOC = kouWith(`
┃１ │所有権移転 │平成３年８月２日 │原因 平成３年４月１１日相続 ┃
┃ │ │第１１１１１号 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │ │ 【甲 野 一 郎】 ┃
┃ ├────────────────┼───────────┼─────────────────────┨
┃付記１号 │１番登記名義人氏名変更 │令和７年８月８日 │原因 令和７年７月１日氏名変更 ┃
┃ │ │第４４４４４号 │氏名 丙 山 一 郎 ┃`).trim();

describe("下線の読み取り(別のスレッド)", { timeout: 60_000 }, () => {
  it("同じスレッドで読んだ結果と一致する(文字・下線の印・ページ)", async () => {
    const pdf = buildFixturePdf([DOC, DOC]);
    const inThread = await extractStrikeLinesFromPdf(pdf);
    const inWorker = await extractStrikeLinesInWorker(pdf, 60_000);
    expect(inWorker).toEqual(inThread);
    expect(inWorker.some((l) => l.struck.some(Boolean))).toBe(true);
  });

  it("時間の上限で止まり、PDF_READ_TIMEOUT を投げる(終わらない読み取りの作り物)", async () => {
    const hang = 'setInterval(() => {}, 1000);';
    await expect(extractStrikeLinesInWorker(Buffer.from("x"), 50, hang)).rejects.toMatchObject({ code: "PDF_READ_TIMEOUT" });
  });

  it("ページの上限を超えたら判定しない(RegistryPdfPageLimitError)", async () => {
    const pdf = buildFixturePdf(Array.from({ length: REGISTRY_STRIKE_MAX_PAGES + 1 }, () => "あ"));
    await expect(extractStrikeLinesInWorker(pdf, 60_000)).rejects.toBeInstanceOf(RegistryPdfPageLimitError);
  });

  it("数値の量の上限を超えたら判定しない(本文は返さない)", async () => {
    const tiny = STRIKE_WORKER_SOURCE.replace("let budget = workerData.maxNumbers;", "let budget = 3;");
    expect(tiny).not.toBe(STRIKE_WORKER_SOURCE);
    await expect(extractStrikeLinesInWorker(buildFixturePdf([DOC]), 60_000, tiny)).rejects.toThrow("registry strike read failed");
  });

  it("組み立ての手間(文字数×線の本数)の上限を超えたら判定しない", async () => {
    const tiny = STRIKE_WORKER_SOURCE.replace("let work = workerData.maxWork;", "let work = 100;");
    expect(tiny).not.toBe(STRIKE_WORKER_SOURCE);
    await expect(extractStrikeLinesInWorker(buildFixturePdf([DOC]), 60_000, tiny)).rejects.toThrow("registry strike read failed");
  });

  it("文字数の上限を超えたら判定しない(判定に渡す量を頭打ちにする)", async () => {
    const tiny = STRIKE_WORKER_SOURCE.replace("let charBudget = workerData.maxChars;", "let charBudget = 10;");
    expect(tiny).not.toBe(STRIKE_WORKER_SOURCE);
    await expect(extractStrikeLinesInWorker(buildFixturePdf([DOC]), 60_000, tiny)).rejects.toThrow("registry strike read failed");
  });

  it("量は文字数で数える(かたまりの数ではない)", () => {
    expect(STRIKE_WORKER_SOURCE).toContain("budget -= it.str.length + 1;");
    expect(STRIKE_WORKER_SOURCE).not.toContain("budget -= items.length");
  });

  it("PDF として読めないものは失敗(例外の文に中身を入れない)", async () => {
    await expect(extractStrikeLinesInWorker(Buffer.from("not a pdf"), 60_000)).rejects.toThrow("registry strike read failed");
  });
});
