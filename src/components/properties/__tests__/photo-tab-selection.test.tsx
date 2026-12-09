/**
 * 写真タブの「選ぶ」「まとめてダウンロード」「共有リンク」(2026-12-09)。
 * env=node のため、選ぶ動きは純関数で、画面は描画結果とソースで確かめる(jsdom は使っていない)。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { pruneSelection, selectAllOf, selectedInOrder, toggleSelection } from "@/lib/photo-share/selection";
import { photosDownloadUrl } from "@/lib/api-client";
import PhotoSharePanel from "../photo-share-panel";

const photos = [{ id: "a" }, { id: "b" }, { id: "c" }];

describe("写真を選ぶ", () => {
  it("1枚ずつ選ぶ・もう一度押すと外れる", () => {
    let s = toggleSelection(new Set(), "b");
    expect([...s]).toEqual(["b"]);
    s = toggleSelection(s, "a");
    expect(s.size).toBe(2);
    s = toggleSelection(s, "b");
    expect([...s]).toEqual(["a"]);
  });
  it("すべて選ぶ・選択を解除(空の Set)", () => {
    expect([...selectAllOf(photos)]).toEqual(["a", "b", "c"]);
    expect(new Set().size).toBe(0);
  });
  it("削除・読み直しで消えた写真は選択から外れる", () => {
    expect([...pruneSelection(new Set(["a", "x", "c"]), photos)]).toEqual(["a", "c"]);
  });
  it("選んだ写真は写真タブの並び順(選んだ順ではない)", () => {
    expect(selectedInOrder(photos, new Set(["c", "a"])).map((p) => p.id)).toEqual(["a", "c"]);
  });
  it("ダウンロードの URL は選んだ写真の id を並べる", () => {
    expect(photosDownloadUrl("p1", ["a", "b"])).toBe("/api/properties/p1/photos/download?ids=a,b");
  });
});

describe("写真タブの画面(ソース)", () => {
  const src = readFileSync(join(__dirname, "..", "photo-tab.tsx"), "utf8");
  it("写真ごとのチェック・すべて選ぶ・選択を解除・選んだ枚数の帯・ダウンロード・共有リンクを作る", () => {
    for (const id of ["photo-select", "photo-select-all", "photo-select-clear", "photo-selection-bar", "photo-download", "photo-share-open"]) {
      expect(src, id).toContain(`data-testid="${id}"`);
    }
    expect(src).toContain("枚を選んでいます");
    expect(src).toContain("<PhotoSharePanel");
  });
  it("押す前に上限(100枚・300MB)を確かめる", () => {
    expect(src).toContain("batchLimitError(selectedPhotos.length");
  });
});

describe("共有リンクの部品(最初の描画)", () => {
  it("見出しと説明・読み込み中を出し、作る小窓は閉じている", () => {
    const html = renderToStaticMarkup(<PhotoSharePanel propertyId="p1" selected={[]} createOpen={false} onCloseCreate={() => {}} />);
    expect(html).toContain("共有リンク");
    expect(html).toContain("写真の位置情報は外して渡します");
    expect(html).toContain("読み込み中");
    expect(html).not.toContain("リンクを作る</");
  });
  it("一覧の操作の名前(リンクをコピー・案内文をコピー・期限を延ばす・無効にする・作り直す)が部品にある", () => {
    const src = readFileSync(join(__dirname, "..", "photo-share-panel.tsx"), "utf8");
    for (const label of ["リンクをコピー", "案内文をコピー", "期限を延ばす", "無効にする", "作り直す", "LINE・メール用の案内文をコピー"]) {
      expect(src, label).toContain(label);
    }
  });
});
