import { describe, expect, it } from "vitest";
import { businessPlanCalc } from "../business-plan";
import { computeDealCalc } from "../deal-calc";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_BROKER, EMPTY_SNAPSHOT } from "../../schemas";
import { DEFAULT_PROPERTY_KINDS } from "../../constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "../../rate-tables";
import { DEFAULT_FUNDING_INPUTS } from "../../funding-schema";
import { DEFAULT_BUSINESS_INPUTS, businessInputsSchema, readBusinessInputs, type BusinessInputs } from "../../business-schema";
import type { DealView } from "../../view";

/** 事業計画書をひな形(docs/forms/事業計画書_ひな形.xlsx)に合わせた分(2026-12-25)。中身はすべて架空。 */
const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const deal: DealView = {
  id: "d", dealNo: "2026-0009", name: "試験", businessType: "resale", tradeSide: null, status: "considering",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "unit", hasOc: false,
  contractAt: "2026-04-30T15:00:00.000Z", contractPlace: null, settlementAt: "2026-05-31T15:00:00.000Z", settlementPlace: null,
  price: 20_000_000, buildingTax: null, deposit: 2_000_000, taxRateBp: 1000,
  propertySnapshot: { ...EMPTY_SNAPSHOT, address: "架空県架空市1-2-3", floorArea: 60.5, landArea: 1000 },
  counterpartyBroker: EMPTY_BROKER,
  assessments: { rows: [{ building: 6_000_000, land: 4_000_000, shareNum: 1, shareDen: 1 }], landRatioBp: 10000 },
  costs: { ...DEFAULT_COSTS, registrationFee: 300_000 },
  settlementTerms: { ...DEFAULT_TERMS, taxInputMode: "total", fixedAssetTax: 60_000, cityPlanningTax: 13_000, managementFee: 15_000, repairReserve: 5_000 },
  leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "", parties: [],
  fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
/** 前に保存した入力(新しい項目が無い JSON)。 */
const OLD_SAVED = {
  variant: "internal", stampShare: "full",
  purchaseBrokerage: 726_000, outsourcingFee: 100_000, registrationFee: null, acquisitionTax: 200_000, settlementPaid: 50_000,
  acquisitionOthers: [{ label: "鍵交換", amount: 20_000 }],
  interiorCost: 3_000_000, demolitionCost: null,
  saleDate: "2026-11-30", loanAmount: 18_000_000, loanRateBp: 200,
  salePrice: 28_000_000, saleBuildingTax: null, saleBrokerage: 990_000, mortgageCancellation: 30_000, surveyFee: null, saleOthers: [],
  ownFunds: null, loanMonths: null, repayment: "lump", ocAnnualExpenses: null, comparables: [], memo: null,
};
const inputs: BusinessInputs = readBusinessInputs({ business: OLD_SAVED });
const calc = (i: BusinessInputs = inputs, d: DealView = deal) =>
  businessPlanCalc(d, computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-24"), i, rateRows);

describe("前に保存した入力(新しい項目なし)", () => {
  it("そのまま読めて、新しい項目は空", () => {
    expect(inputs.purchaseBrokerage).toBe(726_000);
    expect(inputs).toMatchObject({ disposalCost: null, renovationOtherCost: null, renovationMonths: null, loanFee: null });
    // 画面・プレビューの API が受ける形(新しい項目を送らない古い画面)も通る
    expect(businessInputsSchema.safeParse(OLD_SAVED).success).toBe(true);
  });
  it("今までの数字は変わらない(取得経費・改装・保有コスト・販売・収支)", () => {
    const c = calc();
    expect(c.acquisition.total).toBe(1_406_000);
    expect(c.renovation.total).toBe(3_000_000);
    expect(c.renovation.lines.filter((l) => l.amount !== null).map((l) => l.key)).toEqual(["interior"]);
    expect(c.holding).toMatchObject({ days: 183, interest: 180_493, propertyTax: 36_600, management: 120_329, loanFee: null, total: 337_422 });
    expect(c.sale.total).toBe(1_030_000);
    expect(c.profit).toEqual({
      revenue: 28_000_000, costTotal: 25_773_422, gross: 2_226_578, marginBp: 795, breakEven: 25_773_422,
      purchaseTsuboPrice: 1_092_821, saleTsuboPrice: 1_529_950,
    });
    expect(c.financing).toEqual({ ownFunds: null, loanAmount: 18_000_000, loanMonths: null, repayment: "lump" });
  });
});

describe("足した費用の行", () => {
  it("残置物の処分・その他(測量・設計など)は改装・工事に、借入の手数料は保有コストに入る(日割りしない)", () => {
    const c = calc({ ...inputs, disposalCost: 200_000, renovationOtherCost: 50_000, loanFee: 330_000 });
    expect(c.renovation.lines.find((l) => l.key === "disposal")).toEqual({ key: "disposal", label: "残置物の処分", amount: 200_000 });
    expect(c.renovation.lines.find((l) => l.key === "renovationOther")?.amount).toBe(50_000);
    expect(c.renovation.total).toBe(3_250_000);
    expect(c.holding.loanFee).toBe(330_000);
    expect(c.holding.total).toBe(337_422 + 330_000);
    expect(c.profit.costTotal).toBe(25_773_422 + 250_000 + 330_000);
  });
  it("改装・工事を出さないとき(土地など)は、足した改修の費用も経費合計に入れない", () => {
    const i = { ...inputs, disposalCost: 200_000 };
    const noReno = businessPlanCalc(deal, computeDealCalc(deal, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-24"), i, rateRows,
      ["overview", "purchase", "acquisition", "holding", "sale", "profit"]);
    expect(noReno.profit.costTotal).toBe(25_773_422 - 3_000_000);
    expect(noReno.cashFlow!.rows.renovation.every((v) => v === 0)).toBe(true);
  });
});

describe("自己資金と、自己資金に対する利益の割合", () => {
  it("自己資金 = max(0, 経費合計 − 借入額)・割合は 0.01% 未満を切り捨て・年あたりは 365 ÷ 事業期間の日数", () => {
    const r = calc().ownFundsReturn;
    expect(r.derivedOwnFunds).toBe(25_773_422 - 18_000_000);
    expect(r).toMatchObject({ ownFundsUsed: 7_773_422, manual: false });
    expect(r.returnBp).toBe(Math.trunc((2_226_578 * 10000) / 7_773_422));
    expect(r.returnBp).toBe(2864);
    expect(r.annualReturnBp).toBe(Math.trunc((2864 * 365) / 183));
    expect(r.annualReturnBp).toBe(5712);
  });
  it("資金計画で自己資金を入れていれば、割合はその額で計算する(計算した自己資金も持つ)", () => {
    const r = calc({ ...inputs, ownFunds: 5_000_000 }).ownFundsReturn;
    expect(r).toMatchObject({ derivedOwnFunds: 7_773_422, ownFundsUsed: 5_000_000, manual: true });
    expect(r.returnBp).toBe(Math.trunc((2_226_578 * 10000) / 5_000_000));
  });
  it("借入が経費合計より多いと自己資金は 0・割合は 0", () => {
    const r = calc({ ...inputs, loanAmount: 30_000_000 }).ownFundsReturn;
    expect(r.derivedOwnFunds).toBe(0);
    expect(r.returnBp).toBe(0);
    expect(r.annualReturnBp).toBe(0);
  });
  it("売却価格が無ければ割合は空・日付が無ければ年あたりは空", () => {
    expect(calc({ ...inputs, salePrice: null }).ownFundsReturn).toMatchObject({ returnBp: null, annualReturnBp: null });
    const noDate = calc({ ...inputs, saleDate: null }).ownFundsReturn;
    expect(noDate.returnBp).not.toBeNull();
    expect(noDate.annualReturnBp).toBeNull();
  });
  it("赤字は 0 に向けて切り捨て", () => {
    const c = calc({ ...inputs, salePrice: 20_000_000 });
    expect(c.ownFundsReturn.returnBp).toBe(Math.trunc((c.profit.gross! * 10000) / c.ownFundsReturn.ownFundsUsed));
    expect(c.ownFundsReturn.returnBp).toBeLessThan(0);
  });
});

describe("計算の結果に入る月ごとの資金繰り・印紙税の表", () => {
  it("資金繰りの合計は計画の合計と同じ(取得の費用は購入価格を含む)", () => {
    const c = calc({ ...inputs, renovationMonths: 2, disposalCost: 1 });
    const cf = c.cashFlow!;
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    expect(cf.monthCount).toBe(6);
    expect(-sum(cf.rows.acquisition)).toBe(20_000_000 + c.acquisition.total);
    expect(-sum(cf.rows.renovation)).toBe(c.renovation.total);
    expect(cf.rows.renovation).toEqual([0, -1_500_000, -1_500_001, 0, 0, 0]);
    expect(-sum(cf.rows.holding)).toBe(c.holding.total);
    expect(cf.cumulative[5]).toBe(c.profit.gross);
  });
  it("決済日か販売予定日が無ければ資金繰りは null", () => {
    expect(calc({ ...inputs, saleDate: null }).cashFlow).toBeNull();
    expect(calc(inputs, { ...deal, settlementAt: null }).cashFlow).toBeNull();
  });
  it("印紙税の表: 基準日で軽減・本則を切り替えた表を持つ(販売は販売予定日)", () => {
    const c = calc({ ...inputs, saleDate: "2027-06-30" });
    expect(c.stampTables.purchase).toMatchObject({ baseDate: "2026-05-01" });
    expect(c.stampTables.purchase!.note).toContain("軽減措置");
    expect(c.stampTables.purchase!.brackets.find((b) => b.upTo === 50_000_000)?.tax).toBe(10_000);
    expect(c.stampTables.sale).toMatchObject({ baseDate: "2027-06-30" });
    expect(c.stampTables.sale!.note).toContain("本則");
    expect(c.stampTables.sale!.brackets.find((b) => b.upTo === 50_000_000)?.tax).toBe(20_000);
  });
});
