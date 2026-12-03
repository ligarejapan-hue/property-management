/**
 * F11 uploads 配信負荷・C前段: 画像読み込み抑制の source-assertion ロック。
 *
 * /uploads 配信は 1 GET ごとに認可 DB 逆引き＋全量 Buffer のフルコストが掛かる
 * （docs/uploads-delivery-load-plan.md）。グリッド系サムネイルの `<img>` に
 * `loading="lazy"` を付け、画面外画像の先読みを抑止していることをロックする。
 *
 *  - field-survey pin サムネ: thumbnailUrl が null の場合は原本へ fallback する
 *    ため lazy の効果が特に大きい（本 PR で付与）。
 *  - property / building photo グリッド: 既存で lazy 済み（現状ロック）。
 *  - クリックで mount されるプレビュー/ライトボックスの `<img>` は表示意図が
 *    確定しているため lazy 対象外（assertion も課さない）。
 *  - buildings 詳細ページにはタブ構造が存在せず BuildingPhotoTab は常時 mount
 *    されるが、グリッド lazy により画面外の画像バイトは取得されない。
 *    タブ/遅延 mount の導入は UX 変更を伴うため本 PR の対象外（Plan 参照）。
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
}

/**
 * marker を含む画像のタグ全体を切り出す（marker は src 式などタグ内の一意文字列）。
 * 2026-12-03: 写真が並ぶ画面は SequentialImage(画面に近づいてから1枚ずつ順番に読む)に置き換えた。
 * 画面外の先読みを抑止するという狙いは同じで、確かめ方を「loading="lazy" の <img>」から
 * 「SequentialImage(IntersectionObserver で画面に近づくまで src を入れない)」に変えた。
 */
function imageTagContaining(source: string, marker: string): string {
  const idx = source.indexOf(marker);
  expect(idx, `marker not found: ${marker}`).toBeGreaterThan(-1);
  const start = Math.max(source.lastIndexOf("<img", idx), source.lastIndexOf("<SequentialImage", idx));
  const end = source.indexOf("/>", idx);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(idx);
  return source.slice(start, end);
}

describe("uploads UI 画像 画面外の先読み抑止ロック（F11 C前段・2026-12-03 SequentialImage へ）", () => {
  it("SequentialImage は画面に近づくまで src を入れない(IntersectionObserver)", () => {
    const src = readSrc("src/components/ui/sequential-image.tsx");
    expect(src).toContain("new IntersectionObserver(");
    expect(src).toContain("src={granted ? src : undefined}");
  });

  it("field-survey pin サムネは SequentialImage で出す(priority を付けない)", () => {
    const src = readSrc("src/components/field-survey/pin-detail-panel.tsx");
    const tag = imageTagContaining(src, "src={p.thumbnailUrl ?? p.fileUrl}");
    expect(tag.startsWith("<SequentialImage")).toBe(true);
    expect(tag).not.toMatch(/\bpriority\b/);
  });

  it("building photo グリッドは SequentialImage で出す(priority を付けない)", () => {
    const src = readSrc("src/components/buildings/building-photo-tab.tsx");
    const idx = src.indexOf("{/* 1枚ずつ順番に・画面に近づいてから読む");
    expect(idx).toBeGreaterThan(-1);
    // 2026-12-03: 一覧は小さな写真(あれば)を出す
    const tag = imageTagContaining(src.slice(idx), "src={usableThumbnailUrl(photo.thumbnailUrl) ?? normalizeFileUrl(photo.fileUrl)}");
    expect(tag.startsWith("<SequentialImage")).toBe(true);
    expect(tag).not.toMatch(/\bpriority\b/);
  });

  it("property photo グリッドは SequentialImage で出す(priority を付けない)", () => {
    const src = readSrc("src/components/properties/photo-tab.tsx");
    const idx = src.indexOf("// 1枚ずつ順番に・画面に近づいてから読む");
    expect(idx).toBeGreaterThan(-1);
    // 2026-12-03: 一覧は小さな写真(あれば)を出す
    const tag = imageTagContaining(src.slice(idx), "src={usableThumbnailUrl(photo.thumbnailUrl) ?? url}");
    expect(tag.startsWith("<SequentialImage")).toBe(true);
    expect(tag).not.toMatch(/\bpriority\b/);
  });
});
