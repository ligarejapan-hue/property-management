/**
 * 画面の動きの改善 P2-4(M09 スマホで外出先に使う画面の選択肢を下から出す)。
 * vitest は node 環境のため、決まりは純関数で、描画は renderToStaticMarkup、配線はソースの文字で確かめる。
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { currentOptionLabel, pickedValue } from "@/lib/ui/sheet-select";
import { SheetSelect } from "../sheet-select";
import { ModalShell } from "../modal-shell";
import { SelectBox } from "@/components/deals/form-parts";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const OPTS = [
  { value: "a", label: "商談中" },
  { value: "b", label: "契約済" },
];

describe("決まり(src/lib/ui/sheet-select.ts)", () => {
  it("ボタンに出す今の値の名前", () => {
    expect(currentOptionLabel(OPTS, "b")).toBe("契約済");
    expect(currentOptionLabel(OPTS, "")).toBe("");
    // 選択肢に無い保存済みの値は空欄のように見せない
    expect(currentOptionLabel(OPTS, "zzz")).toBe("(使えない値)");
    expect(currentOptionLabel([{ value: "", label: "未設定" }, ...OPTS], "")).toBe("未設定");
  });

  it("今と同じ値を選んだら知らせない", () => {
    expect(pickedValue("a", "a")).toBeNull();
    expect(pickedValue("a", "b")).toBe("b");
    expect(pickedValue("a", "")).toBe("");
  });
});

describe("部品(sheet-select.tsx)", () => {
  const html = renderToStaticMarkup(
    <SheetSelect label="状態" value="a" onChange={() => {}} options={OPTS} select={<select data-testid="orig" />} />,
  );

  it("広い画面は呼び出し側の select をそのまま出す", () => {
    expect(html).toContain('<span class="hidden md:contents"><select data-testid="orig"></select></span>');
  });

  it("狭い画面は今の値のボタン(押すと小窓)・作った直後は小窓を出さない", () => {
    expect(html).toContain('<span class="contents md:hidden"><button');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-label="状態: 商談中"');
    expect(html).toContain(">商談中</span>");
    expect(html).not.toContain("<dialog");
  });

  it("値が空ならボタンは「選択してください」", () => {
    const h = renderToStaticMarkup(<SheetSelect label="物件種別" value="" onChange={() => {}} options={OPTS} select={<select />} />);
    expect(h).toContain(">選択してください</span>");
    expect(h).toContain('aria-label="物件種別: 未選択"');
  });

  it("押せないときはボタンも押せない", () => {
    const h = renderToStaticMarkup(<SheetSelect label="状態" value="a" disabled onChange={() => {}} options={OPTS} select={<select />} />);
    expect(h).toMatch(/<button[^>]*disabled=""/);
  });

  it("小窓は ModalShell の下に出す置き方・選択肢は Button・選ぶと閉じる", () => {
    const src = read("src/components/ui/sheet-select.tsx");
    expect(src).toContain('placement="bottom"');
    expect(src).toContain("onClose={() => setOpen(false)}");
    expect(src).toContain('size="lg"');
    expect(src).toContain('aria-current={selected ? "true" : undefined}');
    expect(src).toMatch(/const v = pickedValue\(value, o\.value\);\s*setOpen\(false\);\s*if \(v !== null\) onChange\(v\);/);
    // 手書きの覆いを作らない
    expect(src).not.toContain("fixed inset-0");
  });
});

describe("器(ModalShell の placement)", () => {
  it("既定は今のまま(真ん中)", () => {
    const h = renderToStaticMarkup(<ModalShell title="t" footer={<i />} />);
    expect(h).toContain("m-auto w-full max-w-md rounded-lg");
    expect(h).toContain("animate-pm-dialog-in");
    expect(h).not.toContain("animate-pm-sheet-in");
  });

  it("bottom = 下に横いっぱい・上の角だけ丸く・下から上がる・動きを減らす人には動かさない", () => {
    const h = renderToStaticMarkup(<ModalShell placement="bottom" title="t" footer={<i />} />);
    expect(h).toMatch(/^<dialog /);
    expect(h).toContain("mt-auto");
    expect(h).toContain("max-w-none");
    expect(h).toContain("rounded-t-2xl");
    expect(h).toContain("animate-pm-sheet-in");
    expect(h).toContain("motion-reduce:animate-none");
    expect(h).toContain("backdrop:bg-black/50");
    expect(h).toContain("env(safe-area-inset-bottom)");
    expect(h).not.toContain("m-auto");
    expect(h).not.toContain("animate-pm-dialog-in");
  });

  it("下に出す小窓の Esc は後ろの画面へ届かせない(後ろの窓ごと閉じない・@codex #870 P2)", () => {
    const src = read("src/components/ui/modal-shell.tsx");
    expect(src).toContain('onKeyDown={placement === "bottom" ? (e) => { if (e.key === "Escape") e.stopPropagation(); } : undefined}');
    // 後ろの画面(地点の詳細)は window で Esc を聞いて「物件にする窓」を閉じる=この守りが要る
    expect(read("src/components/field-survey/pin-detail-panel.tsx")).toContain('window.addEventListener("keydown", onKey);');
  });

  it("下に出す小窓にも透かしを描く", async () => {
    vi.resetModules();
    vi.doMock("@/components/screen-protection/screen-protection-context", () => ({
      useScreenProtection: () => ({ bypass: false, watermarkText: "透かし" }),
    }));
    const { ModalShell: M } = await import("../modal-shell");
    expect(renderToStaticMarkup(<M placement="bottom" title="題" footer={<span>F</span>} />)).toContain('data-testid="screen-protection-watermark"');
    vi.doUnmock("@/components/screen-protection/screen-protection-context");
  });

  it("CSS: 下から上がる動き・時間は横から出るパネルと同じ --pm-dur-panel", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain("--animate-pm-sheet-in: pm-sheet-in var(--pm-dur-panel) var(--ease-out-soft);");
    expect(css).toContain("@keyframes pm-sheet-in {\n  from {\n    transform: translateY(100%);\n  }\n  to {\n    transform: none;\n  }\n}");
  });
});

describe("取引の SelectBox", () => {
  it("sheet を付けないときは今と同じ select だけ", () => {
    const h = renderToStaticMarkup(<SelectBox label="事業区分" value="a" onChange={() => {}} options={OPTS} />);
    expect(h).toMatch(/^<select aria-label="事業区分"/);
    expect(h).not.toContain("md:hidden");
  });

  it("sheet を付けると狭い画面で下から出す・「未設定」「(使えない値)」も同じ並び", () => {
    const h = renderToStaticMarkup(<SelectBox label="担当者" value="zzz" onChange={() => {}} options={OPTS} allowEmpty sheet />);
    expect(h).toContain('<span class="hidden md:contents"><select aria-label="担当者"');
    expect(h).toContain('<option value="">未設定</option><option value="zzz" selected="">(使えない値)</option>');
    expect(h).toContain('aria-label="担当者: (使えない値)"');
  });
});

describe("配線(plan.md の対象の画面)", () => {
  it("取引の基本: 状態と担当者(担当・宅建士・営業・業務)だけ", () => {
    const src = read("src/components/deals/deal-basic-panel.tsx");
    expect(src).toContain('options={userOptions} allowEmpty disabled={k === "assigneeId" && !canChangeAssignee} sheet />');
    expect(src).toContain("options={optionsOf(DEAL_STATUS_LABELS)} disabled={!canChangeStatus} sheet />");
    expect(count(src, / sheet \/>/g)).toBe(2);
  });

  it("現地調査の地図: 期間(テストの目印はそのまま)", () => {
    const src = read("src/components/field-survey/field-survey-map.tsx");
    expect(src).toContain('label="期間"');
    expect(src).toContain('data-testid="coverage-period-select"');
    expect(src).toContain("onChange={(v) => onChangeCoverageDays(Number(v))}");
  });

  it("現地調査の履歴: 範囲・状態(広い画面と小窓で同じ選択肢)", () => {
    const src = read("src/components/field-survey/session-history-client.tsx");
    expect(count(src, /<SheetSelect/g)).toBe(2);
    expect(src).toContain('data-testid="session-history-scope"');
    expect(src).toContain('data-testid="session-history-status"');
    expect(src).toContain("options={SCOPE_OPTIONS}");
    expect(src).toContain("options={STATUS_OPTIONS}");
  });

  it("地点を物件にする窓: 物件種別(建物・部屋は出さないまま)", () => {
    const src = read("src/components/field-survey/convert-pin-to-property-modal.tsx");
    expect(src).toContain('const PIN_PROPERTY_TYPE_OPTIONS = PROPERTY_TYPE_OPTIONS.filter((o) => !["building", "unit"].includes(o.value));');
    expect(src).toContain("options={PIN_PROPERTY_TYPE_OPTIONS}");
    expect(src).toContain("{PIN_PROPERTY_TYPE_OPTIONS.map((o) => (");
  });
});
