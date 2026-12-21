/**
 * 画面の動きの改善 P3-1(M53 十字の色・M57 左の列を残す・M23 見出しで並び替えて行を滑らせる)。
 * vitest は node 環境のため、決まりは純関数で、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HEADER_SORTS, ariaSortOf, crossKind, nextHeaderSort, slideDeltas } from "@/lib/ui/table-motion";
import { createRowSlide, type SlideRoot, type SlideRow } from "@/hooks/use-row-slide";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const page = read("src/app/(dashboard)/properties/page.tsx");

describe("決まり(src/lib/ui/table-motion.ts)", () => {
  it("十字の印: 行・列・交わる所", () => {
    expect(crossKind(true, true)).toBe("x");
    expect(crossKind(true, false)).toBe("row");
    expect(crossKind(false, true)).toBe("col");
    expect(crossKind(false, false)).toBeNull();
  });

  it("見出しで選べる並び順は、今の「並び替え」の選択肢にある値だけ", () => {
    const options = [...page.matchAll(/<option value="([a-zA-Z]+:(?:asc|desc))">/g)].map((m) => m[1]);
    for (const orders of Object.values(HEADER_SORTS)) for (const o of orders) expect(options).toContain(o);
  });

  it("その列で並べていなければ最初の順・並べていれば次の順(1つだけなら同じ)", () => {
    expect(nextHeaderSort("createdAt:desc", "address")).toBe("address:asc");
    expect(nextHeaderSort("address:asc", "address")).toBe("address:asc");
    expect(nextHeaderSort("updatedAt:desc", "createdAt")).toBe("createdAt:desc");
    expect(nextHeaderSort("createdAt:desc", "createdAt")).toBe("createdAt:asc");
    expect(nextHeaderSort("createdAt:asc", "createdAt")).toBe("createdAt:desc");
    expect(nextHeaderSort("dmSendCount:desc", "caseStatus")).toBe("caseStatus:asc");
  });

  it("aria-sort はその列で並べているときだけ", () => {
    expect(ariaSortOf("createdAt:desc", "createdAt")).toBe("descending");
    expect(ariaSortOf("createdAt:asc", "createdAt")).toBe("ascending");
    expect(ariaSortOf("address:asc", "address")).toBe("ascending");
    expect(ariaSortOf("updatedAt:desc", "createdAt")).toBeUndefined();
    expect(ariaSortOf("createdAt:desc", "address")).toBeUndefined();
  });

  it("滑らせるのは今のページに残った行だけ・動かない行(1px 未満)は動かさない", () => {
    const before = new Map([["a", 100], ["b", 140], ["c", 180], ["gone", 220]]);
    const after = new Map([["c", 100], ["a", 140.5], ["b", 180], ["new", 220]]);
    expect([...slideDeltas(before, after)]).toEqual([["c", 80], ["a", -40.5], ["b", -40]]);
    expect([...slideDeltas(new Map([["a", 100]]), new Map([["a", 100.6]]))]).toEqual([]);
  });
});

describe("十字の色(table-crosshair.ts と globals.css)", () => {
  const src = read("src/components/ui/table-crosshair.ts");
  const css = read("src/app/globals.css");

  it("本体の行だけ・列の数が見出しと違う行は見ない・決まりの純関数を使う", () => {
    expect(src).toContain('row.parentElement?.tagName !== "TBODY"');
    expect(src).toContain("row.cells.length !== columns");
    expect(src).toContain("crossKind(r === row, i === ci)");
    expect(src).toContain("onMouseLeave");
  });

  it("色はテーマの藍から・暗い画面は別の濃さ・マウスのある端末だけ", () => {
    const at = css.indexOf("@media (hover: hover) {\n  [data-pm-cross=");
    expect(at).toBeGreaterThan(0);
    const block = css.slice(at, css.indexOf("\n}\n", at));
    expect(block).toContain('[data-pm-cross="x"] {\n    box-shadow: inset 0 0 0 100vmax color-mix(in srgb, var(--color-indigo-500) 16%, transparent);');
    expect(block).toContain(".dark [data-pm-cross=\"x\"]");
    expect(block).toContain("var(--color-indigo-400)");
  });
});

/** 表の本体の偽物。order の順に 40px ずつ並ぶ。 */
function fakeTable(order: string[]) {
  const rows: (SlideRow & { id: string })[] = order.map((id, i) => ({
    id,
    getAttribute: () => id,
    getBoundingClientRect: () => ({ top: 100 + i * 40 }),
    style: { transition: "", transform: "" },
    addEventListener: () => {},
  }));
  const root: SlideRoot = { querySelectorAll: () => rows, offsetHeight: 0 };
  return { root, rows };
}

describe("行を滑らせる(use-row-slide.ts)", () => {
  const src = read("src/hooks/use-row-slide.ts");

  it("押した直後の作り直し(並びはまだ同じ)では使い切らず、遅れて届いた新しい並びで1回だけ滑らせる(@codex #871 P2)", () => {
    const slide = createRowSlide(() => false);
    slide.capture(fakeTable(["a", "b", "c"]).root);
    // 画面は行の配列が変わったときだけ play を呼ぶ(下の配線テスト)。届いた並び:
    const after = fakeTable(["c", "a", "b"]);
    expect(slide.play(after.root)).toBe(3);
    expect(after.rows.map((r) => r.style.transition)).toEqual(Array(3).fill("transform var(--pm-dur-reorder) var(--ease-out-soft)"));
    // 控えは1回で使い切る=ふだんの読み直しでは動かない
    expect(slide.play(fakeTable(["b", "c", "a"]).root)).toBe(0);
  });

  it("新しく入った行は滑らせない・視差効果を減らす人には動かさない", () => {
    const slide = createRowSlide(() => false);
    slide.capture(fakeTable(["a", "b"]).root);
    const after = fakeTable(["new", "a"]);
    expect(slide.play(after.root)).toBe(1);
    expect(after.rows[0].style.transition).toBe("");
    const calm = createRowSlide(() => true);
    calm.capture(fakeTable(["a", "b"]).root);
    expect(calm.play(fakeTable(["b", "a"]).root)).toBe(0);
  });

  it("hook は作り直しても同じ capture / play を返す", () => {
    expect(src).toContain("const [slide] = useState(() => createRowSlide(reducedMotion, opts));");
    expect(src).toContain("return slide;");
  });
});

describe("物件一覧の配線", () => {
  it("表に十字の色", () => {
    expect(page).toContain("<table {...TABLE_CROSSHAIR}");
  });

  it("左に残す列=チェックの箱と住所(発注者決定)・背景を持つ・行に乗せた色も同じ", () => {
    expect(page).toContain('const STICKY_CHECK = "sticky left-0 z-10 w-8 min-w-8";');
    expect(page).toContain('const STICKY_ADDRESS = "sticky left-8 z-10";');
    expect(page).toContain("group-hover:bg-gray-50");
    expect((page.match(/\$\{STICKY_CHECK\}/g) ?? []).length).toBe(2);
    expect((page.match(/\$\{STICKY_ADDRESS\}/g) ?? []).length).toBe(2);
    expect(page).toContain('className="group cursor-pointer transition-colors');
  });

  it("見出しで並び替え=住所・案件状況・登録日・aria-sort を th に", () => {
    for (const col of ["address", "caseStatus", "createdAt"]) {
      expect(page).toContain(`<th aria-sort={ariaSortOf(sort, "${col}")}`);
      expect(page).toContain(`onSort={() => sortByHeader("${col}")}`);
    }
    expect(page).toContain('data-ui="raw"');
  });

  it("見出しで並び替えたときだけ、読み直しの間も表を残して行を滑らせる", () => {
    expect(page).toContain("{loading && !sortSliding ? (");
    expect(page).toMatch(/captureRows\(tableBodyRef\.current\);\s*setSortSliding\(true\);\s*setSort\(next\);\s*setPage\(1\);/);
    expect(page).toMatch(/setLoading\(false\);\s*setSortSliding\(false\);/);
    // 依存は行の配列と変わらない playRows だけ(押した直後の作り直しで走らせない)
    expect(page).toMatch(/playRows\(tableBodyRef\.current\);\s*\}, \[properties, playRows\]\);/);
    expect(page).toContain("data-pm-row={property.id}");
    expect(page).toContain('<tbody ref={tableBodyRef}');
  });

  it("並び替えの選択肢(今の欄)は残す", () => {
    expect(page).toContain('aria-label="並び替え"');
  });
});
