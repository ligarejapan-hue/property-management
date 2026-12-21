/**
 * 画面の動きの改善 P4-3(M20 写真をつかんで並び替え)。
 * vitest は node 環境のため、決まりは純関数で、滑らせる動きは偽物の要素で、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changedSortOrders, moveToIndex } from "@/lib/ui/reorder";
import { createRowSlide, type SlideRoot, type SlideRow } from "@/hooks/use-row-slide";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const photo = read("src/components/properties/photo-tab.tsx");

describe("つかんで並び替える決まり(src/lib/ui/reorder.ts)", () => {
  it("from 番目を to 番目へ動かす(間は1つずつずれる)", () => {
    expect(moveToIndex(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveToIndex(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
  });

  it("同じ場所・範囲の外は変えない", () => {
    expect(moveToIndex(["a", "b"], 1, 1)).toEqual(["a", "b"]);
    expect(moveToIndex(["a", "b"], -1, 0)).toEqual(["a", "b"]);
    expect(moveToIndex(["a", "b"], 0, 2)).toEqual(["a", "b"]);
  });

  it("保存し直すのは、順番が前の sortOrder と違う写真だけ", () => {
    const list = [
      { id: "a", sortOrder: 0 },
      { id: "b", sortOrder: 1 },
      { id: "c", sortOrder: 2 },
      { id: "d", sortOrder: 3 },
    ];
    expect(changedSortOrders(moveToIndex(list, 0, 2))).toEqual([
      { id: "b", sortOrder: 0 },
      { id: "c", sortOrder: 1 },
      { id: "a", sortOrder: 2 },
    ]);
  });

  it("前の sortOrder が飛び飛びでも、0 からの順番にそろえる", () => {
    expect(changedSortOrders([{ id: "a", sortOrder: 0 }, { id: "b", sortOrder: 5 }])).toEqual([{ id: "b", sortOrder: 1 }]);
  });
});

function fakeGrid(spots: Record<string, { top: number; left: number }>) {
  const rows: (SlideRow & { id: string })[] = Object.keys(spots).map((id) => ({
    id,
    getAttribute: () => id,
    getBoundingClientRect: () => spots[id],
    style: { transition: "", transform: "" },
    addEventListener: () => {},
  }));
  const root: SlideRoot = { querySelectorAll: () => rows, offsetHeight: 0 };
  return { rows, root, spots };
}

describe("並べたあと新しい位置へ滑らせる(useRowSlide を縦横に広げた)", () => {
  it("grid では縦横に滑らせる", () => {
    const g = fakeGrid({ a: { top: 0, left: 0 }, b: { top: 0, left: 100 } });
    const slide = createRowSlide(() => false, { grid: true });
    slide.capture(g.root);
    g.spots.a = { top: 0, left: 100 };
    g.spots.b = { top: 0, left: 0 };
    expect(slide.play(g.root)).toBe(2);
    expect(g.rows.map((r) => r.style.transition)).toEqual([
      "transform var(--pm-dur-reorder) var(--ease-out-soft)",
      "transform var(--pm-dur-reorder) var(--ease-out-soft)",
    ]);
  });

  it("表(grid なし)は今までどおり縦だけ・横の差は見ない", () => {
    const g = fakeGrid({ a: { top: 0, left: 0 } });
    const slide = createRowSlide(() => false);
    slide.capture(g.root);
    g.spots.a = { top: 0, left: 50 };
    expect(slide.play(g.root)).toBe(0);
  });

  it("視差効果を減らす人には動かさない", () => {
    const g = fakeGrid({ a: { top: 0, left: 0 } });
    const slide = createRowSlide(() => true, { grid: true });
    slide.capture(g.root);
    g.spots.a = { top: 10, left: 50 };
    expect(slide.play(g.root)).toBe(0);
  });

  it("縦横の移し方は translate(dx, dy)・表は translateY のまま", () => {
    const hook = read("src/hooks/use-row-slide.ts");
    expect(hook).toContain("`translate(${dx.get(id) ?? 0}px, ${dy.get(id) ?? 0}px)`");
    expect(hook).toContain("`translateY(${dy.get(id)}px)`");
  });
});

describe("写真タブの配線", () => {
  it("並び替えモードのときだけつかめる。▲▼ のボタンは残す", () => {
    expect(photo).toContain("draggable={reorderMode}");
    expect(photo).toMatch(/onDragStart=\{reorderMode \?/);
    expect(photo).toMatch(/onDrop=\{reorderMode && dragId !== null \?/);
    expect(photo).toContain('onClick={() => handleMove(index, "up")}');
    expect(photo).toContain('onClick={() => handleMove(index, "down")}');
    expect(photo).toContain("data-pm-reorder-hint");
  });

  it("落としたら順番が変わった写真だけ今の1枚ずつの保存で直し、失敗したら読み直す", () => {
    expect(photo).toContain("const changes = changedSortOrders(moved);");
    expect(photo).toContain("await Promise.all(changes.map((c) => updatePhoto(propertyId, c.id, { sortOrder: c.sortOrder })));");
    expect(photo).toMatch(/const handleDropOn[\s\S]*?\} catch \{\s*fetchPhotosData\(\);/);
  });

  it("並べ替え(つかむ・▲▼)の直前に位置を控え、並びが変わったら滑らせる", () => {
    expect(photo).toContain("useRowSlide({ grid: true })");
    expect(photo.match(/captureSlide\(gridRef\.current\);\s*setPhotos\(reordered\);/g)).toHaveLength(2);
    expect(photo).toMatch(/useLayoutEffect\(\(\) => \{\s*playSlide\(gridRef\.current\);\s*\}, \[photos, playSlide\]\);/);
    expect(photo).toContain("data-pm-row={photo.id}");
  });
});
