/**
 * 画面の動きの改善 P2-1(M26 金額のカンマ・M24 間違いは離れたときだけ・M11 計算で変わった数字)。
 * vitest は node 環境のため、描画は renderToStaticMarkup、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { groupDigitsTyping, manReading } from "@/lib/ui/yen-typing";
import { parseYen } from "@/lib/deals/money-forms";
import { parseYenText, yenToMan } from "@/lib/yen-man";
import { FreeYenField, OverrideField, YenInput } from "@/components/deals/form-parts";
import { ChangedValue } from "../changed-value";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("M26 金額のカンマ", () => {
  it("数字だけなら3けたごとにカンマを付ける(全角・打ち直しのカンマも)", () => {
    expect(groupDigitsTyping("42800000", null)?.text).toBe("42,800,000");
    expect(groupDigitsTyping("４２８００", null)?.text).toBe("42,800");
    expect(groupDigitsTyping("4,28000", null)?.text).toBe("428,000");
    expect(groupDigitsTyping("999", null)?.text).toBe("999");
    expect(groupDigitsTyping("", null)?.text).toBe("");
  });

  it("数字以外が混じる文字は打ったまま残す(勝手に消さない)", () => {
    for (const t of ["3280万", "価格応談", "1.5", "-100", "12a"]) expect(groupDigitsTyping(t, null)).toBeNull();
  });

  it("カーソルは左にある数字の数が同じ所へ戻す", () => {
    // 「4280000|」の末尾 → 「4,280,000|」の末尾
    expect(groupDigitsTyping("4280000", 7)).toEqual({ text: "4,280,000", caret: 9 });
    // 「1,234|5」(5けた目の前で打った) → 「12,34|5」
    expect(groupDigitsTyping("1,2345", 5)).toEqual({ text: "12,345", caret: 5 });
    // 先頭
    expect(groupDigitsTyping("1234", 0)).toEqual({ text: "1,234", caret: 0 });
    // カンマの直後で消した「1,|34」→「134」の「1|34」
    expect(groupDigitsTyping("1,34", 2)).toEqual({ text: "134", caret: 1 });
  });

  it("付けたカンマのままでも、保存の読み取りは今までと同じ値", () => {
    for (const n of [0, 7, 999, 1000, 42800000, 123456789012]) {
      const t = groupDigitsTyping(String(n), null)!.text;
      expect(parseYen(t)).toBe(n);
      expect(parseYenText(t)).toBe(n);
    }
    // 物件の価格は万円で保存(小数4けた)=カンマ付きでも同じ万円
    expect(yenToMan("32,801,500")).toBe(yenToMan("32801500"));
  });

  it("読み方は1万円以上だけ「＝4,280万円」", () => {
    expect(manReading(42800000)).toBe("＝4,280万円");
    expect(manReading(42805000)).toBe("＝4,280万5,000円");
    expect(manReading(9999)).toBe("");
    expect(manReading(null)).toBe("");
  });

  it("金額の欄は下に読み方を出す(右の「= …円」はやめる)", () => {
    const html = renderToStaticMarkup(<YenInput label="売買価格" value="42,800,000" onChange={() => {}} />);
    expect(html).toContain("＝4,280万円");
    expect(html).not.toContain("= 42,800,000円");
    expect(renderToStaticMarkup(<FreeYenField label="仲介" value={1500000} onChange={() => {}} />)).toContain('value="1,500,000"');
    expect(renderToStaticMarkup(<OverrideField label="建物" computed={1} override={2500000} onChange={() => {}} />)).toContain('value="2,500,000"');
  });

  it("物件の価格・うち消費税は文字の欄(数字の欄ではカンマが出せない)", () => {
    const src = read("src/components/properties/property-edit-form.tsx");
    expect(src).toContain('type={YEN_EDIT_KEYS.has(field.key) ? "text" : field.type}');
    expect(src).toContain('inputMode={YEN_EDIT_KEYS.has(field.key) ? "numeric" : undefined}');
    // 日本語入力で打っている途中は触らない
    expect(src).toContain("(e.nativeEvent as InputEvent).isComposing !== true) applyGroupedDigits(e.target)");
  });

  it("事業計画の「販売の取引の価格を使う」は読み取った値で比べる(カンマで食い違わない)", () => {
    expect(read("src/components/deals/business-plan-form.tsx")).toContain("parseYen(form.salePrice) !== saleDeal.price");
  });
});

describe("M24 金額の間違いは離れたときだけ", () => {
  it("読めない文字でも、打っている間は「数字で入れてください」を出さない", () => {
    expect(renderToStaticMarkup(<YenInput label="x" value="abc" onChange={() => {}} />)).not.toContain("数字で入れてください");
    expect(renderToStaticMarkup(<FreeYenField label="x" value={undefined} onChange={() => {}} />)).not.toContain("数字で入れてください");
  });

  it("離れたときに知らせ、直ったらすぐ消す(保存を止める onValidity は今までどおり打つたび)", () => {
    const src = read("src/components/deals/form-parts.tsx");
    expect(src).toContain("onBlur={(e) => setBlamed(invalid(e.currentTarget.value))}");
    expect(src).toContain("const shown = blamed && invalid(value);");
    expect(src.match(/onValidity\?\.\(/g)?.length).toBeGreaterThanOrEqual(3);
  });
});

describe("M11 計算で変わった数字", () => {
  it("初めて出したときは光らない", () => {
    const html = renderToStaticMarkup(<ChangedValue value={100}>100円</ChangedValue>);
    expect(html).toContain("100円");
    expect(html).not.toContain("data-pm-changed");
    expect(html).not.toContain("変わりました");
  });

  it("精算金・取引の金額・資金計画・計算の欄で使う", () => {
    expect(read("src/components/deals/form-parts.tsx")).toContain("<ChangedValue value={computed}>");
    const money = read("src/components/deals/deal-money-panel.tsx");
    for (const v of ["remaining", "brokerageIncl", "due", "stamp"]) expect(money).toContain(`<ChangedValue value={${v}}>`);
    expect(read("src/components/deals/deal-settlement-panel.tsx")).toContain("<ChangedValue value={st.paymentAtSettlement}>");
    expect(read("src/components/deals/funding-plan-form.tsx")).toContain("<ChangedValue value={l.monthly}>");
  });

  it("色の動きは視差効果を減らさない人だけ・印の時間は flash と同じ", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\[data-pm-changed\] \{\s*animation: pm-changed var\(--pm-dur-flash\)/);
    expect(read("src/components/ui/changed-value.tsx")).toContain("MOTION_MS.flash");
  });
});
