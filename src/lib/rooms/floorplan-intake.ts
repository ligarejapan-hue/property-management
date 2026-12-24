/**
 * 間取り図の PDF を受け取ったときの確かめと読み取り(サーバー側)。
 * 画面の「間取り図を入れる」(PUT …/floorplan)と、iPhone のショートカット(POST /api/shortcut/floorplans)で同じものを使う。
 *
 * - ファイルが無い・空・大きすぎ・PDF でない・読めない・ページが多すぎ → 422(理由を日本語で)
 * - 読み取るのは文字(「22.95 m2」など)から面積の候補と、ページの数。ページの画像は作らない(画面が作る)。
 */
import { ApiError } from "@/lib/api-helpers";
import { isPdfBuffer } from "@/lib/pdf-extract";
import { extractAreaCandidates } from "./area";
import { MAX_FLOORPLAN_PAGES } from "./constants";
import { safeUploadFileName } from "./file-name";
import { readFloorplanPdf } from "./pdf-read";

export interface FloorplanIntake {
  buffer: Buffer;
  pageCount: number;
  /** 面積の候補(100分の1㎡・大きい順)。 */
  candidates: number[];
  fileName: string;
}

export async function readFloorplanUpload(file: FormDataEntryValue | null, maxBytes: number): Promise<FloorplanIntake> {
  if (!(file instanceof Blob) || file.size === 0) {
    throw new ApiError(422, "PDF のファイルを選んでください", "VALIDATION_ERROR");
  }
  if (file.size > maxBytes) {
    throw new ApiError(422, `間取り図の PDF は ${maxBytes / 1024 / 1024}MB までです`, "VALIDATION_ERROR");
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  if (!isPdfBuffer(buffer)) {
    throw new ApiError(422, "PDF ではありません。PanoRoom で書き出した PDF を選んでください", "VALIDATION_ERROR");
  }

  let read: { text: string; pageCount: number };
  try {
    read = await readFloorplanPdf(buffer);
  } catch {
    throw new ApiError(
      422,
      "PDF を読み取れませんでした(壊れているか、パスワードが付いています)",
      "VALIDATION_ERROR",
    );
  }
  if (read.pageCount < 1) {
    throw new ApiError(422, "PDF のページを数えられませんでした", "VALIDATION_ERROR");
  }
  if (read.pageCount > MAX_FLOORPLAN_PAGES) {
    throw new ApiError(422, `間取り図の PDF は ${MAX_FLOORPLAN_PAGES} ページまでです`, "VALIDATION_ERROR");
  }
  return {
    buffer,
    pageCount: read.pageCount,
    candidates: extractAreaCandidates(read.text),
    fileName: safeUploadFileName(file instanceof File ? file.name : "", "floorplan.pdf"),
  };
}
