import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prefillSalePrice, propertySalePriceOf } from "../business-prefill";
import { businessFormFromInputs, businessInputsFromForm } from "../business-forms";
import { DEFAULT_BUSINESS_INPUTS } from "../business-schema";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("物件の販売価格を売却価格の最初の値にする(2026-12-25)", () => {
  it("DB の値(万円・Decimal の文字)を円にする・0 以下や読めない値は入れない", () => {
    expect(propertySalePriceOf("4680.0000")).toBe(46_800_000);
    expect(propertySalePriceOf("3280.15")).toBe(32_801_500);
    expect(propertySalePriceOf({ toString: () => "4680" })).toBe(46_800_000);
    expect(propertySalePriceOf(null)).toBeNull();
    expect(propertySalePriceOf(undefined)).toBeNull();
    expect(propertySalePriceOf("0")).toBeNull();
    expect(propertySalePriceOf("0.0000")).toBeNull();
    expect(propertySalePriceOf("abc")).toBeNull();
    expect(propertySalePriceOf("200000000")).toBeNull(); // 2兆円 = 1兆円を超える
    expect(propertySalePriceOf("3280.12345")).toBeNull(); // 小数5桁以上は円の整数にならない
  });
  it("保存した売却価格が空のときだけ入れる(保存した値があればそれ)", () => {
    const empty = businessFormFromInputs(DEFAULT_BUSINESS_INPUTS);
    expect(prefillSalePrice(empty, DEFAULT_BUSINESS_INPUTS, 46_800_000)).toMatchObject({ prefilled: true, form: { salePrice: "46800000" } });
    const saved = { ...DEFAULT_BUSINESS_INPUTS, salePrice: 30_000_000 };
    expect(prefillSalePrice(businessFormFromInputs(saved), saved, 46_800_000)).toMatchObject({ prefilled: false, form: { salePrice: "30000000" } });
    expect(prefillSalePrice(empty, DEFAULT_BUSINESS_INPUTS, null).prefilled).toBe(false);
  });
  it("API は物件を見られる人にだけ物件の販売価格を返す・画面は最初の値にだけ使う", () => {
    const route = read("src/app/api/deals/[id]/route.ts");
    expect(route).toContain("const propertySalePrice = p && canOpenProperty ? propertySalePriceOf(p.salePrice) : null;");
    const form = read("src/components/deals/business-plan-form.tsx");
    expect(form).toContain("prefillSalePrice(businessFormFromInputs(deal.businessPlan), deal.businessPlan, propertySalePrice)");
  });
});

describe("事業計画書の入力欄(足した欄)", () => {
  it("残置物の処分・その他・借入の手数料・改修の期間を読み書きできる", () => {
    const f = businessFormFromInputs(DEFAULT_BUSINESS_INPUTS);
    expect(f).toMatchObject({ disposalCost: "", renovationOtherCost: "", loanFee: "", renovationMonths: "" });
    const r = businessInputsFromForm({ ...f, disposalCost: "200,000", renovationOtherCost: "５０，０００", loanFee: "330000", renovationMonths: "２" });
    expect(r.bad).toEqual([]);
    expect(r.value).toMatchObject({ disposalCost: 200_000, renovationOtherCost: 50_000, loanFee: 330_000, renovationMonths: 2 });
    expect(businessInputsFromForm({ ...f, loanFee: "abc" }).bad).toContain("借入の手数料");
  });
  it("改修の期間は 0〜24 の整数だけ", () => {
    const f = businessFormFromInputs(DEFAULT_BUSINESS_INPUTS);
    expect(businessInputsFromForm({ ...f, renovationMonths: "1.5" }).bad).toContain("改修の期間");
    expect(businessInputsFromForm({ ...f, renovationMonths: "25" }).bad).toContain("改修の期間(0〜24か月)");
    expect(businessInputsFromForm({ ...f, renovationMonths: "0" }).value?.renovationMonths).toBe(0);
    expect(businessInputsFromForm({ ...f, renovationMonths: "" }).value?.renovationMonths).toBeNull();
  });
});
