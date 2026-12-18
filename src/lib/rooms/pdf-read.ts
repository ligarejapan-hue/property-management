/**
 * 間取り図の PDF を読む(サーバー専用)。全ページの文字とページ数を、別のスレッドで時間を区切って読む
 * (とても重い PDF でサーバーを止めない・pdf-extract-worker.ts と同じ仕組み)。
 * ⚠PDF の中身(文字)はログに出さない。
 */
import { extractTextInWorker } from "@/lib/pdf-extract-worker";

/** worker で動かすコード。結果は JSON の文字列で返す(文字とページ数)。 */
export const FLOORPLAN_PDF_WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
const path = require("node:path");
(async () => {
  const req = createRequire(path.join(process.cwd(), "package.json"));
  const { PDFParse } = req("pdf-parse");
  const parser = new PDFParse({ data: Buffer.from(workerData) });
  try {
    const r = await parser.getText();
    parentPort.postMessage({ ok: true, text: JSON.stringify({ text: r.text, total: r.total }) });
  } finally {
    try { await parser.destroy(); } catch {}
  }
})().catch((e) => {
  parentPort.postMessage({ ok: false, name: e && e.name ? String(e.name) : "Error" });
});
`;

export const FLOORPLAN_PDF_READ_TIMEOUT_MS = 20_000;

export type FloorplanPdfRead = { text: string; pageCount: number };

/** 読めない(壊れている・パスワード付き・時間切れ)ときは throw。 */
export async function readFloorplanPdf(
  buffer: Buffer,
  opts: { timeoutMs?: number; source?: string } = {},
): Promise<FloorplanPdfRead> {
  const raw = await extractTextInWorker(
    buffer,
    opts.timeoutMs ?? FLOORPLAN_PDF_READ_TIMEOUT_MS,
    opts.source ?? FLOORPLAN_PDF_WORKER_SOURCE,
  );
  const parsed = JSON.parse(raw) as { text?: unknown; total?: unknown };
  const pageCount = typeof parsed.total === "number" && Number.isInteger(parsed.total) ? parsed.total : 0;
  return { text: typeof parsed.text === "string" ? parsed.text : "", pageCount };
}
