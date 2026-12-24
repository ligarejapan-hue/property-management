import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api-helpers", () => ({
  ApiError: class extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));
import { extractAreaCandidates, tatamiFromCents } from "../area";
import { readFloorplanUpload } from "../floorplan-intake";
import { readFloorplanPdf } from "../pdf-read";
import { SHORTCUT_FLOORPLAN_MAX_BYTES } from "../shortcut";
import { buildSamplePdf } from "./sample-pdf";
import { SAMPLE_PDF_LINES, SAMPLE_PDF_READ } from "./shortcut-sample";

// 本物の部品(pdf-parse)で見本の PDF(22.95㎡・2ページ)を読む。ショートカットの API と画面の受け取りが使う部品と同じ。
describe("見本の PDF(22.95㎡・2ページ)を本物の部品で読む", () => {
  const pdf = buildSamplePdf(SAMPLE_PDF_LINES);

  it("受け取りの部品 → 22.95㎡・14.1帖・2ページ", async () => {
    const r = await readFloorplanUpload(new File([new Uint8Array(pdf)], "plan.pdf"), SHORTCUT_FLOORPLAN_MAX_BYTES);
    expect(r.pageCount).toBe(2);
    expect(r.candidates).toEqual([2295]);
    expect(tatamiFromCents(r.candidates[0])).toBe("14.1");
  }, 30_000);

  it("API のテストの作り物(SAMPLE_PDF_READ)は、本物の読み取りと同じ面積・ページ数", async () => {
    const real = await readFloorplanPdf(pdf);
    expect(real.pageCount).toBe(SAMPLE_PDF_READ.pageCount);
    expect(extractAreaCandidates(real.text)).toEqual(extractAreaCandidates(SAMPLE_PDF_READ.text));
  }, 30_000);
});
