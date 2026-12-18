/**
 * 間取り図の PDF のページを、ブラウザの中で画像にする(2026-12-18 発注者)。
 * サーバーには PDF を画像にする部品が無いので、写真のサムネイルと同じく画面で作って送る。
 * - ページの画像 = PNG(長い辺 2400px・白い下地)/ サムネイル = JPEG(長い辺 480px)
 * - 部品は今ある pdfjs-dist(古いブラウザでも動く legacy の版)。使うときにだけ読み込む。
 */
import { FLOORPLAN_PAGE_LONG_EDGE, FLOORPLAN_THUMB_LONG_EDGE } from "./constants";

export type RenderedPage = { pageNo: number; image: Blob; thumb: Blob | null };

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjsPromise: Promise<PdfJs> | null = null;

function loadPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs").then((pdfjs) => {
      if (!pdfjs.GlobalWorkerOptions.workerPort) {
        pdfjs.GlobalWorkerOptions.workerPort = new Worker(
          new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url),
          { type: "module" },
        );
      }
      return pdfjs;
    });
    pdfjsPromise.catch(() => {
      pdfjsPromise = null;
    });
  }
  return pdfjsPromise;
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

/** 長い辺を longEdge に合わせる倍率(小さすぎる PDF でも 4 倍まで)。 */
export function scaleForLongEdge(width: number, height: number, longEdge: number): number {
  const long = Math.max(width, height);
  if (!(long > 0)) return 1;
  return Math.min(longEdge / long, 4);
}

/**
 * PDF の指定したページ(省略=全部)を画像にする。1ページずつ作って onPage に渡す(メモリを使いすぎない)。
 * 作れなかったページは onPage を呼ばずに失敗の一覧に入れる。
 */
export async function renderPdfPages(
  data: ArrayBuffer,
  onPage: (page: RenderedPage) => Promise<void>,
  opts: { pages?: number[] } = {},
): Promise<{ pageCount: number; failed: number[] }> {
  const pdfjs = await loadPdfJs();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false }).promise;
  const failed: number[] = [];
  try {
    const wanted = opts.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
    for (const pageNo of wanted) {
      if (pageNo < 1 || pageNo > doc.numPages) continue;
      try {
        const page = await doc.getPage(pageNo);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: scaleForLongEdge(base.width, base.height, FLOORPLAN_PAGE_LONG_EDGE) });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        page.cleanup();
        const image = await canvasToBlob(canvas, "image/png");
        if (!image) throw new Error("png");

        const ts = Math.min(1, FLOORPLAN_THUMB_LONG_EDGE / Math.max(canvas.width, canvas.height));
        const t = document.createElement("canvas");
        t.width = Math.max(1, Math.round(canvas.width * ts));
        t.height = Math.max(1, Math.round(canvas.height * ts));
        const tctx = t.getContext("2d");
        let thumb: Blob | null = null;
        if (tctx) {
          tctx.fillStyle = "#ffffff";
          tctx.fillRect(0, 0, t.width, t.height);
          tctx.drawImage(canvas, 0, 0, t.width, t.height);
          thumb = await canvasToBlob(t, "image/jpeg", 0.85);
        }
        canvas.width = 0;
        canvas.height = 0;
        await onPage({ pageNo, image, thumb });
      } catch {
        failed.push(pageNo);
      }
    }
    return { pageCount: doc.numPages, failed };
  } finally {
    await doc.destroy();
  }
}
