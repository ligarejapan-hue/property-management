/**
 * 画面の動きの改善 P2-2(M10 保存したら直した欄だけ色付け・M27 見出しを上に残す・M12 未保存の印)。
 * vitest は node 環境のため、比べる処理は偽の欄で、描画は renderToStaticMarkup、配線はソースの文字で確かめる。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import {
  NO_WATCH_ATTR,
  SAVED_ATTR,
  WATCHED_FIELD_SELECTOR,
  dirtyScopeNames,
  changedIndexes,
  editedIndexes,
  fieldValue,
  flashFieldsAt,
  watchedFields,
} from "@/lib/ui/saved-flash";
import { MOTION_MS } from "@/lib/ui/motion";
import { UnsavedMark } from "../unsaved-mark";
import { PageHeader } from "../page-header";
import { comparableSnapshot, useChangedSinceMount } from "@/hooks/use-changed-since-mount";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

/** 欄の偽物(本物の DOM と同じ名前の性質だけを持つ)。 */
class FakeField {
  attrs = new Map<string, string>();
  offsetWidth = 0;
  constructor(
    public tagName: string,
    public props: { value?: string; type?: string; checked?: boolean; textContent?: string } = {},
    public label: FakeField | null = null,
    public noWatch = false,
  ) {}
  get value() { return this.props.value ?? ""; }
  get type() { return this.props.type ?? "text"; }
  get checked() { return this.props.checked ?? false; }
  get textContent() { return this.props.textContent ?? ""; }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  closest(sel: string) {
    if (sel === `[${NO_WATCH_ATTR}]`) return this.noWatch ? this : null;
    if (sel === "label") return this.label;
    return null;
  }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  removeAttribute(k: string) { this.attrs.delete(k); }
}
const rootOf = (fields: FakeField[]) =>
  ({ querySelectorAll: () => fields }) as unknown as ParentNode;
const asEl = (f: FakeField) => f as unknown as HTMLElement;

describe("M10 直した欄を見つける(純関数)", () => {
  it("前と後で値が違う番目だけ。欄の数が違えば比べない(違う欄を光らせない)", () => {
    expect(changedIndexes(["a", "b", "c"], ["a", "x", "c"])).toEqual([1]);
    expect(changedIndexes(["a", "b"], ["a", "b"])).toEqual([]);
    expect(changedIndexes(["a", "b"], ["a", "b", "c"])).toEqual([]);
  });

  it("触ったときに覚えた値と違う欄だけ。覚えていない欄(触っていない・あとから出た)は直していない", () => {
    const initial = new Map([["f0", "1"], ["f2", "x"]]);
    const now: Record<string, string> = { f0: "2", f1: "9", f2: "x" };
    expect(editedIndexes(["f0", "f1", "f2"], (k) => initial.get(k), (k) => now[k])).toEqual([0]);
  });

  it("欄の値: 文字の欄は中身、チェックの箱は 1/0、選ぶ欄・長い文はその値、表示の欄は文字", () => {
    expect(fieldValue(asEl(new FakeField("INPUT", { value: "abc" })))).toBe("abc");
    expect(fieldValue(asEl(new FakeField("INPUT", { type: "checkbox", checked: true })))).toBe("1");
    expect(fieldValue(asEl(new FakeField("INPUT", { type: "radio", checked: false })))).toBe("0");
    expect(fieldValue(asEl(new FakeField("SELECT", { value: "v" })))).toBe("v");
    expect(fieldValue(asEl(new FakeField("TEXTAREA", { value: "t" })))).toBe("t");
    expect(fieldValue(asEl(new FakeField("DD", { textContent: "表示" })))).toBe("表示");
    // スイッチ(button role="switch")は aria-checked(@codex P2: 宅配ボックス・集合ポストの有無)
    const sw = new FakeField("BUTTON");
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", "true");
    expect(fieldValue(asEl(sw))).toBe("1");
    sw.setAttribute("aria-checked", "false");
    expect(fieldValue(asEl(sw))).toBe("0");
  });

  it("スイッチも比べる欄に入る", () => {
    expect(WATCHED_FIELD_SELECTOR).toContain('[role="switch"]');
  });

  it("未保存のまとまり: 印の付いた所の名前を重ねずに並べる(名前の無い所は数えない)", () => {
    expect(dirtyScopeNames(["money", null, "keys", "money"])).toEqual(["keys", "money"]);
    expect(dirtyScopeNames([])).toEqual([]);
  });

  it("探す欄など(data-pm-nowatch の中)は数えない", () => {
    const a = new FakeField("INPUT", { value: "1" });
    const search = new FakeField("INPUT", { value: "検索" }, null, true);
    expect(watchedFields(rootOf([a, search]))).toEqual([a]);
  });
});

describe("M10 光らせる", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("指定の番目に印を付け、MOTION_MS.flash のあとに外す", () => {
    const fields = [new FakeField("INPUT"), new FakeField("INPUT"), new FakeField("INPUT")];
    expect(flashFieldsAt(rootOf(fields), [1], 3)).toBe(1);
    expect(fields[1].attrs.has(SAVED_ATTR)).toBe(true);
    expect(fields[0].attrs.has(SAVED_ATTR)).toBe(false);
    vi.advanceTimersByTime(MOTION_MS.flash - 1);
    expect(fields[1].attrs.has(SAVED_ATTR)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(fields[1].attrs.has(SAVED_ATTR)).toBe(false);
  });

  it("作り直したあと欄の数が違えば、何も光らせない", () => {
    const fields = [new FakeField("INPUT"), new FakeField("INPUT")];
    expect(flashFieldsAt(rootOf(fields), [1], 3)).toBe(0);
    expect(fields.some((f) => f.attrs.has(SAVED_ATTR))).toBe(false);
  });

  it("チェックの箱は包んでいる label ごと光らせる", () => {
    const label = new FakeField("LABEL");
    const box = new FakeField("INPUT", { type: "checkbox", checked: true }, label);
    flashFieldsAt(rootOf([box]), [0], 1);
    expect(label.attrs.has(SAVED_ATTR)).toBe(true);
    expect(box.attrs.has(SAVED_ATTR)).toBe(false);
  });
});

describe("M12 未保存の印", () => {
  it("変更があるときだけ読み上げる。無いときも場所は空けておく(周りが動かない)", () => {
    const on = renderToStaticMarkup(<UnsavedMark show />);
    expect(on).toContain("未保存");
    expect(on).toContain('data-pm-unsaved="on"');
    expect(on).toContain("opacity-100");
    expect(on).not.toContain('aria-hidden="true" class="inline-flex');
    const off = renderToStaticMarkup(<UnsavedMark show={false} />);
    expect(off).toContain('data-pm-unsaved="off"');
    expect(off).toContain("opacity-0");
    expect(off).toMatch(/^<span[^>]*aria-hidden="true"/);
    expect(renderToStaticMarkup(<UnsavedMark show label="未保存の変更があります" />)).toContain("未保存の変更があります");
  });
});

describe("M27 見出しを上に残す", () => {
  it("sticky のときだけ上に残す(狭い画面では残さない)。題名の位置は負の余白で今のまま", () => {
    const html = renderToStaticMarkup(<PageHeader sticky title="取引" />);
    expect(html).toContain("data-pm-sticky");
    expect(html).toContain("md:sticky");
    expect(html).toContain("md:top-0");
    expect(html).toContain("-mt-2 mb-4 pb-2 pt-2");
    expect(html).toContain("bg-page");
    const plain = renderToStaticMarkup(<PageHeader title="取引" />);
    expect(plain).not.toContain("data-pm-sticky");
    expect(plain).toMatch(/^<div class="mb-6">/);
  });

  it("縦に動くのは <main> の中=その動きを見て、下へ動いたら影の印", () => {
    const src = read("src/components/ui/sticky-top.tsx");
    expect(src).toContain('el?.closest("main")');
    expect(src).toContain('scroller.addEventListener("scroll", update, { passive: true })');
    expect(src).toContain('data-stuck={stuck ? "" : undefined}');
  });

  it("見出しの高さを <main> に書き、取引の横の物件の欄はその下に残す(見出しの下に隠れない)", () => {
    const src = read("src/components/ui/sticky-top.tsx");
    expect(src).toContain('export const STICKY_TOP_VAR = "--pm-sticky-top";');
    expect(src).toContain("scroller.style.removeProperty(STICKY_TOP_VAR);");
    const side = read("src/components/deals/deal-property-side.tsx");
    expect(side).toContain("lg:sticky lg:top-[calc(var(--pm-sticky-top,0px)+1rem)] lg:max-h-[calc(100vh-2rem-var(--pm-sticky-top,0px))]");
  });
});

describe("CSS", () => {
  const css = read("src/app/globals.css");
  const block = (start: string) => css.slice(css.indexOf(start), css.indexOf("@keyframes pm-changed {"));
  it("色付けは動かない人にも出す(動かさずに色だけ)。終わりの色は書かない=もとの背景へ戻る", () => {
    const b = block("画面の動きの改善 P2(M10)");
    expect(b).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\n {2}\[data-pm-saved\] \{\n {4}animation: pm-saved var\(--pm-dur-flash\)/);
    expect(b).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\n {2}\[data-pm-saved\] \{\n {4}background-color:/);
    const kf = b.slice(b.indexOf("@keyframes pm-saved {"));
    expect(kf.slice(0, kf.indexOf("\n}\n"))).not.toContain("100%");
  });
  it("印・影の動きは視差効果を減らさない人だけ。影は広い画面だけ", () => {
    const b = block("画面の動きの改善 P2(M12・M27)");
    const motion = b.slice(b.indexOf("no-preference"), b.indexOf("@media (min-width: 48rem)"));
    expect(motion).toContain("[data-pm-unsaved] {\n    transition: opacity var(--pm-dur-toggle)");
    expect(motion).toContain("[data-pm-sticky] {\n    transition: box-shadow var(--pm-dur-toggle)");
    expect(b).toContain("[data-pm-sticky][data-stuck] {\n    box-shadow:");
    expect(b).toContain(".dark [data-pm-sticky][data-stuck]");
  });
});

describe("配線", () => {
  const deal = read("src/app/(dashboard)/deals/[id]/page.tsx");
  const prop = read("src/app/(dashboard)/properties/[id]/page.tsx");
  const owner = read("src/app/(dashboard)/admin/owners/[id]/page.tsx");
  const editForm = read("src/components/properties/property-edit-form.tsx");

  it("取引: 保存できるタブはそれぞれ保存のまとまりに入り、保存のあと名前を渡して読み直す", () => {
    for (const scope of ["basic", "property", "mailbox", "keys", "deliveryBox", "parties", "money", "settlement", "payments", "oc"]) {
      expect(deal, scope).toContain(`data-pm-save-scope="${scope}"`);
      expect(deal, scope).toMatch(new RegExp(`(savedThenReload\\("[^"]+", "${scope}"\\)|markThenReload\\("${scope}"\\))`));
    }
    // 読み直す前に覚える
    expect(deal).toMatch(/markSaved\(scope\);\n\s+toast\(/);
    expect(deal).toMatch(/markSaved\(scope\);\n\s+await reload\(\);/);
    // 書類・添付・経緯は保存のまとまりではない(発行・添付は別の仕組み)
    expect(deal).not.toContain('data-pm-save-scope="documents"');
  });

  it("取引: 未保存のタブに印、題名の右に「未保存の変更があります」。見出しは上に残す(保存のボタンは足さない)", () => {
    expect(deal).toContain("const { rootRef: editedRootRef, dirtyScopes, markSaved } = useEditedFields(data);");
    expect(deal).toContain("ref={editedRootRef}");
    expect(deal).toContain('<span className="sr-only">(未保存)</span>');
    expect(deal).toContain('<UnsavedMark show={dirtyTabs.size > 0} label="未保存の変更があります" />');
    expect(deal).toMatch(/<PageHeader\n\s+sticky\n/);
  });

  it("物件: 見出しを上に残す。編集の窓で保存したら基本情報の変わった欄だけ(更新日・版は除く)", () => {
    expect(prop).toContain('<StickyTop className="-mt-2 mb-4 pb-2 pt-2">');
    expect(prop).toContain("const { ref: basicFlashRef, expect: expectBasicFlash } = useDisplayFlash(loading ? null : property);");
    expect(prop).toMatch(/onSaved=\{\(r\) => \{\n\s+expectBasicFlash\(\);\n\s+setShowEditForm\(false\);/);
    expect(prop).toContain("<div ref={basicFlashRef}>");
    expect(prop).toContain('data-pm-watch={watch ? "" : undefined}');
    expect(prop).toContain('<Field label="バージョン" value={String(property.version)} watch={false} />');
    expect(prop).toMatch(/label="更新日"\n\s+value=\{new Date\(property\.updatedAt\)\.toLocaleDateString\("ja-JP"\)\}\n\s+watch=\{false\}/);
  });

  it("物件の編集の窓: 変えた欄があれば保存の横に「未保存」(閉じるのは止めない)", () => {
    expect(editForm).toContain("<UnsavedMark show={hasUnsavedInput} />");
    expect(editForm).not.toContain("beforeunload");
  });

  it("所有者: 法人番号を反映したら、所有者概要の変わった欄だけ(版は除く)", () => {
    expect(owner).toContain("const { ref: summaryFlashRef, expect: expectSummaryFlash } = useDisplayFlash(loading ? null : data);");
    expect(owner.match(/expectSummaryFlash\(\);\n\s+await load\(\);/g)?.length).toBe(2);
    expect(owner).toContain('<Field label="バージョン" value={String(owner.version)} mono watch={false} />');
  });

  it("当事者: 売主の候補を加えたのは開いた欄の保存ではない=覚えた値を捨てない(@codex P2)", () => {
    expect(deal).toContain('onOtherChange={savedThenReload("当事者", null)}');
    expect(deal).toContain("if (scope) markSaved(scope);");
    expect(read("src/components/deals/deal-parties-panel.tsx")).toContain("await (onOtherChange ?? onSaved)();");
  });

  it("M12: 「未保存」は各タブが自分で出す印(data-pm-dirty)を読む(画面の欄を外から比べない・@codex P2 3巡)", () => {
    const hook = read("src/hooks/use-saved-flash.ts");
    expect(hook).toContain("new MutationObserver(readDirty)");
    expect(hook).toContain("attributeFilter: [DIRTY_ATTR]");
    const M = 'data-pm-dirty={dirty ? "" : undefined}';
    for (const f of ["basic", "property", "mailbox", "delivery-box", "money", "settlement", "payments", "oc", "parties"]) {
      expect(read(`src/components/deals/deal-${f}-panel.tsx`), f).toContain(M);
    }
    expect(read("src/components/deals/deal-target-parcels.tsx")).toContain(M);
    // 鍵: 書きかけの行(本数が無い)も保存していない変更
    expect(read("src/components/deals/deal-keys-panel.tsx")).toContain('data-pm-dirty={dirty || incomplete ? "" : undefined}');
    // 変えたかを持っていなかったタブは、作ったときの中身と比べる(保存のあと作り直される)
    expect(read("src/components/deals/deal-money-panel.tsx")).toContain("const { dirty: changed, markClean } = useChangedSinceMount([price, deposit, costs, others, fees, overrides, paid]);\n  const dirty = changed || badOverrides.length > 0;");
    expect(read("src/components/deals/deal-settlement-panel.tsx")).toContain("const { dirty: changed, markClean } = useChangedSinceMount([terms, others, money, taxItems, overrides]);\n  const dirty = changed || badOverrides.length > 0;");
    expect(read("src/components/deals/deal-payments-panel.tsx")).toContain("const { dirty, markClean } = useChangedSinceMount(drafts);");
    expect(read("src/components/deals/deal-oc-panel.tsx")).toContain("const { dirty, markClean } = useChangedSinceMount([leases, depositMode]);");
    // 保存できたら、そのときの中身を新しい基準に(保存した値が前と同じだと作り直されない・@codex P2)
    for (const f of ["money", "settlement", "oc", "payments"]) {
      expect(read(`src/components/deals/deal-${f}-panel.tsx`), f).toMatch(/markClean\(\);\n\s+await onSaved\(\);/);
    }
    // 当事者: 開いた欄を、開いたときの中身と比べる(やめる・保存で閉じれば変更なし)
    const parties = read("src/components/deals/deal-parties-panel.tsx");
    expect(parties).toContain("const dirty = editing !== null && JSON.stringify(form) !== JSON.stringify(openedForm);");
    expect(parties).toMatch(/setForm\(next\);\n\s+setOpenedForm\(next\);/);
  });

  it("作ったときの中身と比べる部品: 最初の描画では変更なし", () => {
    function Probe({ v }: { v: unknown }) {
      return <span>{useChangedSinceMount(v).dirty ? "dirty" : "clean"}</span>;
    }
    expect(renderToStaticMarkup(<Probe v={{ a: 1 }} />)).toContain("clean");
  });

  it("金額はカンマ・全角をそろえて比べる(元の金額に戻したら変更なし・@codex P2)。数字だけでない文字はそのまま", () => {
    expect(comparableSnapshot({ price: "30,000,000" })).toBe(comparableSnapshot({ price: "30000000" }));
    expect(comparableSnapshot(["３０，０００"])).toBe(comparableSnapshot(["30000"]));
    expect(comparableSnapshot({ price: "30,000,001" })).not.toBe(comparableSnapshot({ price: "30000000" }));
    expect(comparableSnapshot({ name: "東京1,2" })).not.toBe(comparableSnapshot({ name: "東京12" }));
    expect(comparableSnapshot({ v: "abc" })).not.toBe(comparableSnapshot({ v: "" }));
  });

  it("探す欄・選ぶ箱は保存しない=比べない", () => {
    expect(read("src/components/deals/deal-broker-search.tsx")).toContain('<div data-pm-nowatch="">');
    expect(read("src/components/deals/deal-seller-candidates.tsx")).toContain('<section data-pm-nowatch=""');
  });

  it("画面を離れるのは止めない(M12 は印だけ・2026-10-13 の設計)", () => {
    for (const src of [deal, read("src/hooks/use-saved-flash.ts")]) {
      expect(src).not.toContain("beforeunload");
    }
  });
});
