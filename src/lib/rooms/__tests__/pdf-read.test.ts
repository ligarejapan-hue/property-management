import { describe, expect, it } from "vitest";
import { extractAreaCandidates, tatamiFromCents } from "../area";
import { readFloorplanPdf } from "../pdf-read";
import { buildSamplePdf } from "./sample-pdf";

// 本物の部品(pdf-parse)で、PanoRoom と同じ形の PDF(文字データ入り)から面積を読む。
describe("間取り図の PDF から面積を読む(見本の PDF・22.95㎡)", () => {
  it("1ページ・「22.95 m2」→ 22.95㎡・14.1帖", async () => {
    const pdf = buildSamplePdf([["LDK", "22.95 m2"]]);
    const read = await readFloorplanPdf(pdf);
    expect(read.pageCount).toBe(1);
    const candidates = extractAreaCandidates(read.text);
    expect(candidates).toEqual([2295]);
    expect(tatamiFromCents(candidates[0])).toBe("14.1");
  }, 30_000);

  it("上付きの「2」が別の文字の塊でも読める・複数ページも数える", async () => {
    const pdf = buildSamplePdf([["Floor plan", "22.95 m", "2"], ["page 2"]]);
    const read = await readFloorplanPdf(pdf);
    expect(read.pageCount).toBe(2);
    expect(extractAreaCandidates(read.text)).toEqual([2295]);
  }, 30_000);

  it("面積の無い PDF は候補なし", async () => {
    const read = await readFloorplanPdf(buildSamplePdf([["PanoRoom"]]));
    expect(extractAreaCandidates(read.text)).toEqual([]);
  }, 30_000);

  it("壊れた PDF は読めない(throw)", async () => {
    await expect(readFloorplanPdf(Buffer.from("%PDF-1.4\nbroken"), { timeoutMs: 10_000 })).rejects.toThrow();
  }, 30_000);
});
