/**
 * 画面の動きの改善 P3-2(M22 下から上がる一括操作の帯・M52 Shift で間の行をまとめて選ぶ)。
 * vitest は node 環境のため、決まりは純関数で、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changeHadShift, preventShiftTextSelect, rangeSelect } from "@/lib/ui/range-select";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const page = read("src/app/(dashboard)/properties/page.tsx");
const bulkFetch = read("src/components/properties/registry-bulk-fetch-button.tsx");

const ORDER = ["a", "b", "c", "d", "e"];
const sorted = (s: Set<string>) => [...s].sort();

describe("まとめて選ぶ決まり(src/lib/ui/range-select.ts)", () => {
  it("Shift なしは1行だけ切り替え、次の起点はその行", () => {
    const r = rangeSelect(new Set(), ORDER, "a", "c", false);
    expect(sorted(r.next)).toEqual(["c"]);
    expect(r.anchor).toBe("c");
    expect(sorted(rangeSelect(new Set(["c"]), ORDER, null, "c", false).next)).toEqual([]);
  });

  it("Shift で、起点から押した行までを選ぶ(上向き・下向きとも)", () => {
    expect(sorted(rangeSelect(new Set(["b"]), ORDER, "b", "d", true).next)).toEqual(["b", "c", "d"]);
    expect(sorted(rangeSelect(new Set(["d"]), ORDER, "d", "a", true).next)).toEqual(["a", "b", "c", "d"]);
  });

  it("押した行が選ばれていたら、Shift で間をまとめて外す", () => {
    const prev = new Set(ORDER);
    expect(sorted(rangeSelect(prev, ORDER, "b", "d", true).next)).toEqual(["a", "e"]);
  });

  it("範囲の外の選択はそのまま", () => {
    expect(sorted(rangeSelect(new Set(["e"]), ORDER, "a", "b", true).next)).toEqual(["a", "b", "e"]);
  });

  it("起点が無い・今の並びに無い・同じ行なら、Shift でも1行だけ(見えていない物件は選ばない)", () => {
    expect(sorted(rangeSelect(new Set(), ORDER, null, "c", true).next)).toEqual(["c"]);
    expect(sorted(rangeSelect(new Set(), ORDER, "gone", "c", true).next)).toEqual(["c"]);
    expect(sorted(rangeSelect(new Set(), ORDER, "c", "c", true).next)).toEqual(["c"]);
    const r = rangeSelect(new Set(), ORDER, "a", "x", true);
    expect(sorted(r.next)).toEqual(["x"]);
    for (const id of ["a", "b", "c", "d", "e"]) expect(r.next.has(id)).toBe(false);
  });

  it("元の選択を書き換えない", () => {
    const prev = new Set(["a"]);
    rangeSelect(prev, ORDER, "a", "c", true);
    expect(sorted(prev)).toEqual(["a"]);
  });

  it("Shift の判定は、変更の元の出来事の shiftKey だけを見る", () => {
    expect(changeHadShift({ nativeEvent: { shiftKey: true } })).toBe(true);
    expect(changeHadShift({ nativeEvent: { shiftKey: false } })).toBe(false);
    expect(changeHadShift({ nativeEvent: {} })).toBe(false);
    expect(changeHadShift({ nativeEvent: null })).toBe(false);
  });

  it("Shift で押し下げたときだけ、文字の範囲選択を止める", () => {
    let stopped = 0;
    const ev = (shiftKey: boolean) => ({ shiftKey, preventDefault: () => { stopped++; } });
    preventShiftTextSelect(ev(false));
    expect(stopped).toBe(0);
    preventShiftTextSelect(ev(true));
    expect(stopped).toBe(1);
  });
});

describe("物件一覧への組み込み", () => {
  it("行の箱(PC の表・スマホのカード)は Shift を渡し、範囲は今出ている行の並びで作る", () => {
    expect(page.match(/onMouseDown=\{preventShiftTextSelect\}\s+onChange=\{\(e\) => toggleSelect\(property\.id, changeHadShift\(e\)\)\}/g)).toHaveLength(2);
    expect(page).toContain("const order = properties.map((p) => p.id);");
    expect(page).toContain("rangeSelect(prev, order, selectAnchor, id, shift).next");
  });

  it("表示条件を変えたら(setPage)、選択と一緒に起点も忘れる", () => {
    const start = page.indexOf("const setPage = useCallback(");
    const body = page.slice(start, page.indexOf("}, []);", start));
    expect(body).toContain("setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));");
    expect(body).toContain("setSelectAnchor(null);");
  });

  const barAt = page.indexOf("data-pm-bulk-bar");
  const bar = page.slice(page.lastIndexOf("{selectedIds.size > 0 && (", barAt), page.indexOf("選択解除", barAt));

  it("帯は一覧の最後(ページ送りの下)にあり、下に残って下から上がる(動きを減らす人には動かさない)", () => {
    expect(barAt).toBeGreaterThan(page.indexOf("<Pagination"));
    expect(bar).toMatch(/className="sticky bottom-2 z-20 mr-14 [^"]*animate-pm-sheet-in motion-reduce:animate-none/);
    expect(bar).toContain('role="region"');
    expect(bar).toContain('aria-label="選んだ物件の操作"');
  });

  it("選んだ件数を大きく出し、読み上げる(数字は変わるたびに弾む・動きを減らす人には弾ませない)", () => {
    expect(bar).toContain('aria-live="polite"');
    expect(bar).toMatch(/<span key=\{selectedIds\.size\} className="[^"]*text-2xl font-bold[^"]*animate-pm-pop motion-reduce:animate-none">/);
    expect(bar).toContain("件選択中");
  });

  it("帯の中の操作・確認・権限は今のまま", () => {
    expect(bar).toContain("canCreateDm && capabilities?.saleDmPrintReady");
    expect(bar).toContain("onClick={openCreateSaleDm}");
    // 帯は画面の下なので、押せない理由の文は上に出す
    expect(bar).toContain('reasonPlacement="above"');
    expect(bar).toContain("売却DMを作成{selectedIds.size > 0 ? `（${selectedIds.size}件）` : \"\"}");
    expect(bar).toContain("canBulkRegistry && capabilities?.registryPurchase");
    expect(bar).toContain("<RegistryBulkFetchButton");
    expect(bar).toContain("askBulkUpdate");
    expect(bar).toContain("canDeleteProperty");
    expect(bar).toContain("onClick={handleBulkDelete}");
  });

  it("選んでいる間も案内の行は残し、帯のありかを書く(表を上下にずらさない)", () => {
    const hintAt = page.indexOf("{properties.length > 0 && (");
    const hint = page.slice(hintAt, page.indexOf("（Shift を押しながら選ぶと、間の物件もまとめて選べます）", hintAt));
    expect(hint).toContain("物件を選ぶと、");
    expect(hint).toContain("選んだ物件の操作は、画面の下の帯にあります");
    expect(hint).toContain("selectedIds.size === 0 ? (");
  });
});

describe("謄本の一括取得の確認", () => {
  it("確認の小窓は body へ描く(帯の重なり順に閉じ込めない)。料金の案内と確認の手順はそのまま", () => {
    expect(bulkFetch).toContain('import { createPortal } from "react-dom";');
    expect(bulkFetch).toMatch(/\{open && createPortal\(\s*<div\s+className="fixed inset-0 z-50/);
    expect(bulkFetch).toMatch(/<\/div>,\s*document\.body,\s*\)\}/);
    expect(bulkFetch).toContain("利用料金が発生します");
    expect(bulkFetch).toContain('aria-modal="true"');
  });
});
