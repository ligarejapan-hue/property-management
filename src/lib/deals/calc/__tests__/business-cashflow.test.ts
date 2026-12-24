import { describe, expect, it } from "vitest";
import { CASH_FLOW_ROWS, buildCashFlow, calendarMonthsInclusive, spreadEven, type CashFlowInput } from "../business-cashflow";

const base: CashFlowInput = {
  settlementDate: "2026-06-15", saleDate: "2026-11-03", renovationMonths: 3,
  loan: 18_000_000, revenue: 28_000_000, acquisition: 21_406_000, renovation: 1_000_000, holding: 337_423, sale: 1_030_000,
};
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("月ごとの資金繰り", () => {
  it("暦の月の数は両端を含む(日にちは見ない)", () => {
    expect(calendarMonthsInclusive("2026-06-30", "2026-07-01")).toBe(2);
    expect(calendarMonthsInclusive("2026-06-01", "2026-06-30")).toBe(1);
    expect(calendarMonthsInclusive("2026-11-15", "2027-02-01")).toBe(4);
  });
  it("均等に割る: 1か月分は切り捨て・端数は割った最後の月に足す(合計はもとの額)", () => {
    const xs = [1, 2, 3].map((m) => spreadEven(1_000_000, 1, 3, m));
    expect(xs).toEqual([333_333, 333_333, 333_334]);
    expect(sum(xs)).toBe(1_000_000);
    expect(spreadEven(1_000_000, 2, 4, 1)).toBe(0);
    expect(spreadEven(1_000_000, 2, 4, 5)).toBe(0);
  });
  it("1か月目=決済の月・最後の月=売却予定日の月。借入・取得は1か月目、売上・販売・返済は最後の月", () => {
    const cf = buildCashFlow(base)!;
    expect(cf.monthCount).toBe(6);
    expect(cf.months.map((m) => m.ym)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"]);
    expect(cf.rows.loan).toEqual([18_000_000, 0, 0, 0, 0, 0]);
    expect(cf.rows.acquisition).toEqual([-21_406_000, 0, 0, 0, 0, 0]);
    expect(cf.rows.revenue).toEqual([0, 0, 0, 0, 0, 28_000_000]);
    expect(cf.rows.sale).toEqual([0, 0, 0, 0, 0, -1_030_000]);
    expect(cf.rows.repayment).toEqual([0, 0, 0, 0, 0, -18_000_000]);
    expect(cf.overflow).toBe(false);
  });
  it("改修は2か月目から改修の期間で割る・持っている間の費用は全部の月で割る(端数は最後の月)", () => {
    const cf = buildCashFlow(base)!;
    expect(cf.renovationRange).toEqual({ start: 2, end: 4 });
    expect(cf.rows.renovation).toEqual([0, -333_333, -333_333, -333_334, 0, 0]);
    expect(cf.rows.holding).toEqual([-56_237, -56_237, -56_237, -56_237, -56_237, -56_238]);
  });
  it("行の合計は計画の合計と同じ・累計の最後は 売上 − 経費(借入は入って出る)", () => {
    const cf = buildCashFlow(base)!;
    expect(-sum(cf.rows.renovation)).toBe(base.renovation);
    expect(-sum(cf.rows.holding)).toBe(base.holding);
    expect(-sum(cf.rows.acquisition)).toBe(base.acquisition);
    const costs = base.acquisition + base.renovation + base.holding + base.sale;
    expect(cf.cumulative[cf.cumulative.length - 1]).toBe(base.revenue - costs);
    expect(sum(cf.net)).toBe(base.revenue - costs);
    cf.months.forEach((_, k) => expect(cf.net[k]).toBe(sum(CASH_FLOW_ROWS.map((r) => cf.rows[r.key][k]))));
  });
  it("改修の期間が空・0 なら1か月目にまとめる・事業期間を超えるなら最後の月までで割る", () => {
    expect(buildCashFlow({ ...base, renovationMonths: null })!.rows.renovation).toEqual([-1_000_000, 0, 0, 0, 0, 0]);
    expect(buildCashFlow({ ...base, renovationMonths: 0 })!.renovationRange).toEqual({ start: 1, end: 1 });
    const long = buildCashFlow({ ...base, renovationMonths: 12 })!;
    expect(long.renovationRange).toEqual({ start: 2, end: 6 });
    expect(-sum(long.rows.renovation)).toBe(1_000_000);
  });
  it("事業期間が1か月だけなら、全部1か月目(改修も)", () => {
    const cf = buildCashFlow({ ...base, saleDate: "2026-06-30" })!;
    expect(cf.monthCount).toBe(1);
    expect(cf.rows.renovation).toEqual([-1_000_000]);
    expect(cf.net[0]).toBe(base.revenue - (base.acquisition + base.renovation + base.holding + base.sale));
  });
  it("24か月を超えると、表は24か月まで・最後の月の売上と返済は出ない", () => {
    const cf = buildCashFlow({ ...base, saleDate: "2028-12-01" })!;
    expect(cf.monthCount).toBe(31);
    expect(cf.months).toHaveLength(24);
    expect(cf.overflow).toBe(true);
    expect(sum(cf.rows.revenue)).toBe(0);
    expect(sum(cf.rows.repayment)).toBe(0);
    expect(cf.rows.holding[0]).toBe(-Math.trunc(base.holding / 31));
    const exact = buildCashFlow({ ...base, saleDate: "2028-05-31" })!;
    expect(exact.monthCount).toBe(24);
    expect(exact.overflow).toBe(false);
    expect(exact.rows.revenue[23]).toBe(base.revenue);
  });
  it("決済日・売却予定日が無い、または売却予定日が決済日より前なら作らない", () => {
    expect(buildCashFlow({ ...base, settlementDate: null })).toBeNull();
    expect(buildCashFlow({ ...base, saleDate: null })).toBeNull();
    expect(buildCashFlow({ ...base, saleDate: "2026-06-01" })).toBeNull();
  });
  it("-0 を出さない", () => {
    const cf = buildCashFlow({ ...base, renovation: 0, holding: 0, sale: 0, acquisition: 0 })!;
    for (const r of CASH_FLOW_ROWS) for (const v of cf.rows[r.key]) expect(Object.is(v, -0)).toBe(false);
  });
});
