/**
 * 謄本PDFの下線（図形の横線）の読み取りを**別のスレッド(worker)**で行い、時間の上限で worker ごと止める
 * （2026-12-31・夜の自動の名義の比べが全部事項も読むようになったため）。
 *
 * ⚠同じスレッドで Promise.race しても上限にならない（pdf-extract-worker.ts と同じ理由: Node の pdfjs は
 *   同じスレッドで解析し、重い PDF では時計の呼び出しが回ってこない）。worker を terminate すれば止まる。
 * ⚠worker は pdfjs で読む所だけを受け持ち、文字の位置と図形のパスの数値を返す。行の組み立て
 *   （lines.ts）はこちら側で行う。返す数値・文字の量と、こちら側の組み立ての手間の見積もりに
 *   上限を置き、超えたら返さない（=判定しない）。こちら側の計算はその上限で頭打ちになる。
 * ⚠本文・氏名・住所をログ・エラー文に出さない（worker からは理由の記号だけを返す）。
 */
import { Worker } from "node:worker_threads";
import { PDF_READ_TIMEOUT } from "@/lib/pdf-read-timeout";
import {
  REGISTRY_STRIKE_MAX_PAGES,
  RegistryPdfPageLimitError,
  strikeLinesFromRawPages,
  type RawStrikePage,
} from "./extract";
import type { StrikeLine } from "./lines";

/** 1通で受け取る数値（パスの数値+文字の個数）の上限。実物の全部事項は数ページで数千〜数万。 */
export const REGISTRY_STRIKE_MAX_NUMBERS = 2_000_000;

/**
 * こちら側の行の組み立て(buildStrikeLines)の手間の上限。組み立ては 文字数×線の本数(+文字のかたまりの数の2乗)
 * かかるので、worker の中でその見積もりを足し上げ、超えたら返さない(=判定しない)。
 * 実物の全部事項は1ページ 数千文字×数百〜千本 ≒ 数百万。30ページでも数千万。
 */
export const REGISTRY_STRIKE_MAX_WORK = 200_000_000;

/**
 * 1通で受け取る文字数の上限。行の組み立てのあとの判定(analyzeRegistryRights)は呼び出し側のスレッドで動き、
 * 文字の量に応じて時間がかかる(止められない)。渡す量をここで頭打ちにする。
 * 実物の全部事項は1ページ 2,000〜3,000字=30ページでも10万字に届かない。
 */
export const REGISTRY_STRIKE_MAX_CHARS = 300_000;

/** worker で動かすコード(CommonJS)。extract.ts の読み取りと同じ手順（図形は CTM を追う）。 */
export const STRIKE_WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
(async () => {
  const req = createRequire(path.join(process.cwd(), "package.json"));
  const pdfjs = await import(pathToFileURL(req.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href);
  const OPS = pdfjs.OPS;
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(workerData.pdf), verbosity: 0, isEvalSupported: false, useSystemFonts: false,
  }).promise;
  try {
    if (doc.numPages > workerData.maxPages) { parentPort.postMessage({ ok: false, reason: "page_limit" }); return; }
    let budget = workerData.maxNumbers;
    let work = workerData.maxWork;
    let charBudget = workerData.maxChars;
    const pages = [];
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
      const page = await doc.getPage(pageNo);
      const paths = [];
      let pathNumbers = 0;
      let chars = 0;
      const ops = await page.getOperatorList();
      let ctm = [1, 0, 0, 1, 0, 0];
      const stack = [];
      for (let k = 0; k < ops.fnArray.length; k++) {
        const fn = ops.fnArray[k];
        const args = ops.argsArray[k];
        if (fn === OPS.save) stack.push(ctm);
        else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
        else if (fn === OPS.transform) ctm = mul(ctm, args);
        else if (fn === OPS.constructPath) {
          const data = args && args[1] && args[1][0];
          if (!data || typeof data.length !== "number") continue;
          budget -= data.length;
          pathNumbers += data.length;
          if (budget < 0) { parentPort.postMessage({ ok: false, reason: "too_large" }); return; }
          paths.push({ d: Array.from(data), m: ctm });
        }
      }
      const content = await page.getTextContent();
      const items = [];
      for (const it of content.items) {
        if (!("str" in it) || !it.str) continue;
        const t = it.transform;
        // 量は文字数で数える(1つのかたまりにいくらでも長い文字を入れられるため)
        budget -= it.str.length + 1;
        chars += it.str.length;
        charBudget -= it.str.length;
        if (budget < 0 || charBudget < 0) { parentPort.postMessage({ ok: false, reason: "too_large" }); return; }
        items.push({ str: it.str, x: t[4], y: t[5], width: it.width, fontSize: Math.abs(t[3]) || Math.abs(t[0]) || 1 });
      }
      // 呼び出し側の組み立ての手間の見積もり: 文字数×線の本数(1本は数値2つ以上) + かたまりの数の2乗
      work -= chars * (Math.ceil(pathNumbers / 2) + 1) + items.length * items.length;
      if (work < 0) { parentPort.postMessage({ ok: false, reason: "too_large" }); return; }
      pages.push({ items, paths });
      page.cleanup();
    }
    parentPort.postMessage({ ok: true, pages });
  } finally {
    try { await doc.destroy(); } catch {}
  }
})().catch(() => {
  parentPort.postMessage({ ok: false, reason: "failed" });
});
`;

type WorkerMessage = { ok: true; pages: RawStrikePage[] } | { ok: false; reason: "page_limit" | "too_large" | "failed" };

/**
 * 別のスレッドで下線つきの行を読む。timeoutMs を過ぎたら worker を止め、code=PDF_READ_TIMEOUT を投げる。
 * ページの上限を超えたら RegistryPdfPageLimitError、数値の上限を超えた・読めないときは Error。
 * @param source テスト用（worker で動かすコードを差し替える）
 */
export function extractStrikeLinesInWorker(
  buffer: Buffer,
  timeoutMs: number,
  source: string = STRIKE_WORKER_SOURCE,
): Promise<StrikeLine[]> {
  return new Promise<StrikeLine[]>((resolve, reject) => {
    const worker = new Worker(source, {
      eval: true,
      workerData: {
        pdf: buffer,
        maxPages: REGISTRY_STRIKE_MAX_PAGES,
        maxNumbers: REGISTRY_STRIKE_MAX_NUMBERS,
        maxWork: REGISTRY_STRIKE_MAX_WORK,
        maxChars: REGISTRY_STRIKE_MAX_CHARS,
      },
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
      void worker.terminate().catch(() => {});
    };
    const timer = setTimeout(() => {
      finish(() => reject(Object.assign(new Error("PDF read timed out"), { code: PDF_READ_TIMEOUT })));
    }, timeoutMs);
    worker.once("message", (m: WorkerMessage) => {
      finish(() => {
        if (!m.ok) {
          reject(m.reason === "page_limit" ? new RegistryPdfPageLimitError() : new Error("registry strike read failed"));
          return;
        }
        try {
          resolve(strikeLinesFromRawPages(m.pages));
        } catch {
          reject(new Error("registry strike read failed"));
        }
      });
    });
    worker.once("error", () => finish(() => reject(new Error("registry strike worker failed"))));
    worker.once("exit", (code) => {
      finish(() => reject(new Error(`registry strike worker exited (code ${code})`)));
    });
  });
}
