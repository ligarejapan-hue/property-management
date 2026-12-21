/**
 * 画面の動きの改善 P4-2(M21 ファイルごとの進み具合)。
 * vitest は node 環境のため、決まりは純関数で、行は renderToStaticMarkup で、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import {
  setUploadStatus,
  skipWaiting,
  startUploadQueue,
  uploadQueueSummary,
} from "@/lib/ui/upload-queue";
import { UploadQueue } from "@/components/ui/upload-queue";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const attachment = read("src/components/properties/attachment-tab.tsx");
const photo = read("src/components/properties/photo-tab.tsx");
const hook = read("src/hooks/use-upload-queue.ts");

describe("進み具合の決まり(src/lib/ui/upload-queue.ts)", () => {
  it("1件だけのときは行を出さない。2件からは全部「待ち」で始める", () => {
    expect(startUploadQueue(0)).toBeNull();
    expect(startUploadQueue(1)).toBeNull();
    expect(startUploadQueue(3)).toEqual(["waiting", "waiting", "waiting"]);
  });

  it("i 件目だけ変える。範囲の外は変えない", () => {
    const q = startUploadQueue(2);
    expect(setUploadStatus(q, 1, "done")).toEqual(["waiting", "done"]);
    expect(setUploadStatus(q, 5, "done")).toEqual(["waiting", "waiting"]);
    expect(setUploadStatus(null, 0, "done")).toBeNull();
  });

  it("送り終わりに、残った「待ち・送っています」は「取りやめ」にする", () => {
    expect(skipWaiting(["done", "failed", "sending", "waiting"])).toEqual(["done", "failed", "skipped", "skipped"]);
  });

  it("読み上げの1行", () => {
    expect(uploadQueueSummary(["done", "done", "waiting"])).toBe("3件中2件済み");
    expect(uploadQueueSummary(["done", "failed", "skipped"])).toBe("3件中1件済み・1件失敗・1件取りやめ");
  });
});

describe("進み具合の行(UploadQueue)", () => {
  it("何件目と状態だけ。読み上げは role=status", () => {
    const html = renderToStaticMarkup(<UploadQueue queue={["done", "sending", "failed"]} />);
    expect(html).toContain('role="status"');
    expect(html).toContain("3件中1件済み・1件失敗");
    expect(html).toContain("1件目 済み");
    expect(html).toContain("2件目 送っています");
    expect(html).toContain("3件目 失敗");
    expect(html).toContain('data-status="sending"');
  });

  it("写真は「枚」で数える。null では何も出さない", () => {
    expect(renderToStaticMarkup(<UploadQueue queue={["waiting", "done"]} unit="枚" />)).toContain("2枚中1枚済み");
    expect(renderToStaticMarkup(<UploadQueue queue={null} />)).toBe("");
  });

  it("動きは視差効果を減らす人には止める", () => {
    const src = read("src/components/ui/upload-queue.tsx");
    expect(src).toContain("animate-spin text-blue-500 motion-reduce:animate-none");
    expect(src).toContain("animate-pm-pop motion-reduce:animate-none");
  });
});

describe("配線", () => {
  it("全部済んだら少しして消す。失敗・取りやめがあれば残す。次に送り始めたら前の消す予定は効かない", () => {
    expect(hook).toContain("}, MOTION_MS.flash);");
    expect(hook).toContain('q.every((s) => s === "done") ? null : q');
    expect(hook).toContain("if (seqRef.current !== seq) return;");
  });

  it("添付タブ: まとめて送る2か所とも、送る前に「送っています」・結果で「済み・失敗・取りやめ」・最後に finish", () => {
    expect(attachment.match(/startQueue\((files|images)\.length\);/g)).toHaveLength(2);
    expect(attachment).toContain('markQueue(i, r.reason !== null ? "failed" : r.outcome === "cancelled" ? "skipped" : "done");');
    expect(attachment).toContain('markQueue(i, reason === null ? "done" : "failed");');
    expect(attachment.match(/finishQueue\(\);/g)).toHaveLength(2);
    expect(attachment).toContain('<UploadQueue queue={uploadQueue} className="-mt-1 mb-3" />');
  });

  it("写真タブ: 送れなかった1枚を「失敗」にし、残りは finish で「取りやめ」", () => {
    expect(photo).toContain("startQueue(imageFiles.length);");
    expect(photo).toContain('if (current >= 0) markQueue(current, "failed");');
    expect(photo).toContain("finishQueue();");
    expect(photo).toContain('<UploadQueue queue={uploadQueue} unit="枚" />');
  });

  it("⚠ファイル名は行に渡さない", () => {
    expect(read("src/components/ui/upload-queue.tsx")).not.toMatch(/\.name\b|fileName/);
    expect(read("src/lib/ui/upload-queue.ts")).not.toMatch(/\.name\b|fileName:/);
  });
});
