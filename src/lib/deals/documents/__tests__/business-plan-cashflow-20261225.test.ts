import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { BUSINESS_PLAN_SHEET, CASH_FLOW_SHEET, STAMP_SHEET, buildBusinessPlanXlsx } from "../business-plan-xlsx";
import { buildBusinessPlan } from "../business-plan";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_BROKER, EMPTY_SNAPSHOT } from "../../schemas";
import { DEFAULT_PROPERTY_KINDS } from "../../constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "../../rate-tables";
import { DEFAULT_FUNDING_INPUTS } from "../../funding-schema";
import { DEFAULT_BUSINESS_INPUTS, type BusinessInputs } from "../../business-schema";
import { CASH_FLOW_MISSING_NOTE, CASH_FLOW_OVERFLOW_NOTE, CASH_FLOW_ROWS, CASH_FLOW_SECTIONS_NOTE } from "../../calc/business-cashflow";
import { resolveSectionMatrix, type SectionMatrix } from "../../business-sections";
import type { DealView } from "../../view";
import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { evaluate, expectFormula, isFormula, rowOf } from "./xlsx-eval";

/** 事業計画書をひな形に合わせた分(月ごとの資金繰り・印紙税の表・担当・自己資金の割合・2026-12-25)。中身はすべて架空。 */
const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const deal: DealView = {
  id: "d", dealNo: "2026-0009", name: "試験", businessType: "resale", tradeSide: null, status: "considering",
  assigneeId: "u1", licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "unit", hasOc: false,
  contractAt: "2026-04-30T15:00:00.000Z", contractPlace: null, settlementAt: "2026-05-31T15:00:00.000Z", settlementPlace: null,
  price: 20_000_000, buildingTax: null, deposit: 2_000_000, taxRateBp: 1000,
  propertySnapshot: { ...EMPTY_SNAPSHOT, buildingName: "架空マンション", address: "架空県架空市1-2-3", floorArea: 60.5 },
  counterpartyBroker: EMPTY_BROKER,
  assessments: { rows: [{ building: 6_000_000, land: 4_000_000, shareNum: 1, shareDen: 1 }], landRatioBp: 10000 },
  costs: { ...DEFAULT_COSTS, registrationFee: 300_000 },
  settlementTerms: { ...DEFAULT_TERMS, taxInputMode: "total", fixedAssetTax: 60_000, cityPlanningTax: 13_000, managementFee: 15_000, repairReserve: 5_000 },
  leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "", parties: [],
  fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
const company: CompanyProfile = { nameJa: "架空不動産株式会社", license: "", tel: "", fax: "", email: "", hp: "", address: "" };
const inputs: BusinessInputs = {
  ...DEFAULT_BUSINESS_INPUTS,
  purchaseBrokerage: 726_000, outsourcingFee: 100_000, acquisitionTax: 200_000, settlementPaid: 50_000,
  acquisitionOthers: [{ label: "鍵交換", amount: 20_000 }], interiorCost: 3_000_000, disposalCost: 200_001, renovationOtherCost: 50_000,
  renovationMonths: 2, saleDate: "2026-11-30", loanAmount: 18_000_000, loanRateBp: 200, loanFee: 330_001,
  salePrice: 28_000_000, saleBrokerage: 990_000, mortgageCancellation: 30_000,
};
const ALL = resolveSectionMatrix(undefined, DEFAULT_PROPERTY_KINDS);
const ASSIGNEE = "架空 担当";

async function book(i: BusinessInputs = inputs, d: DealView = deal, matrix: SectionMatrix = ALL) {
  const plan = buildBusinessPlan({ deal: d, rateRows, kinds: DEFAULT_PROPERTY_KINDS, matrix, inputs: i, company, today: "2026-10-24", logo: null, assigneeName: ASSIGNEE });
  const buf = await buildBusinessPlanXlsx({ deal: d, inputs: i, calc: plan.calc, sections: plan.sections, company, issuedOn: "2026-10-24", assigneeName: ASSIGNEE });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  return { wb, ws: wb.getWorksheet(BUSINESS_PLAN_SHEET)!, cf: wb.getWorksheet(CASH_FLOW_SHEET), stamp: wb.getWorksheet(STAMP_SHEET)!, plan };
}
const B = (ws: ExcelJS.Worksheet, label: string) => `B${rowOf(ws, label)}`;
const col = (n: number): string => (n <= 0 ? "" : col(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe("事業計画書の Excel(ひな形に合わせた分)", () => {
  it("頭に担当の名前・シートは 事業計画書/月ごとの資金繰り/印紙税の表", async () => {
    const { wb, ws } = await book();
    expect(wb.worksheets.map((s) => s.name)).toEqual([BUSINESS_PLAN_SHEET, CASH_FLOW_SHEET, STAMP_SHEET]);
    const values: unknown[] = [];
    ws.eachRow((row) => row.eachCell((c) => values.push(c.value)));
    expect(values).toContain(`担当 ${ASSIGNEE}`);
  });
  it("足した費用の行(残置物の処分・その他・借入の手数料)が合計の数式に入る", async () => {
    const { ws, plan } = await book();
    expect(ws.getCell(B(ws, "残置物の処分")).value).toBe(200_001);
    expect(ws.getCell(B(ws, "借入の手数料")).value).toBe(330_001);
    expectFormula(ws, B(ws, "改装・工事の合計"), plan.calc.renovation.total, /^SUM\(B\d+:B\d+\)$/);
    expectFormula(ws, B(ws, "保有コストの合計"), plan.calc.holding.total, /^SUM\(B\d+:B\d+\)$/);
    expect(plan.calc.holding.total).toBe(337_422 + 330_001);
  });
  it("自己資金・自己資金に対する利益の割合・年あたりは数式で、計算し直してもサーバーと一致", async () => {
    const { ws, plan } = await book();
    const r = plan.calc.ownFundsReturn;
    expectFormula(ws, B(ws, "自己資金(経費合計−借入額)"), r.derivedOwnFunds, /^MAX\(0,B\d+-B\d+\)$/);
    const ret = ws.getCell(B(ws, "自己資金に対する利益の割合")).value;
    expect(isFormula(ret) && ret.formula).toMatch(/^IF\(B\d+=0,0,TRUNC\(B\d+\*10000\/B\d+\)\/10000\)$/);
    expect(evaluate(ws, B(ws, "自己資金に対する利益の割合"))).toBe(r.returnBp! / 10000);
    expect(evaluate(ws, B(ws, "年あたりにした割合"))).toBe(r.annualReturnBp! / 10000);
    expect(() => rowOf(ws, "自己資金(入れた額)")).toThrow();
  });
  it("自己資金を入れたときは、その額の行を足し、割合はその行で計算する", async () => {
    const { ws, plan } = await book({ ...inputs, ownFunds: 5_000_001 });
    expect(ws.getCell(B(ws, "自己資金(入れた額)")).value).toBe(5_000_001);
    const ret = ws.getCell(B(ws, "自己資金に対する利益の割合")).value;
    expect(isFormula(ret) && ret.formula).toContain(`B${rowOf(ws, "自己資金(入れた額)")}`);
    expect(evaluate(ws, B(ws, "自己資金に対する利益の割合"))).toBe(plan.calc.ownFundsReturn.returnBp! / 10000);
    expect(evaluate(ws, B(ws, "年あたりにした割合"))).toBe(plan.calc.ownFundsReturn.annualReturnBp! / 10000);
  });
  it("月ごとの資金繰り: すべて1枚目を引く数式で、計算し直してもサーバーの整数と同じ・行の合計は1枚目の合計", async () => {
    const { cf, plan } = await book();
    const flow = plan.calc.cashFlow!;
    expect(flow.months).toHaveLength(6);
    CASH_FLOW_ROWS.forEach((row) => {
      const r = rowOf(cf!, row.label);
      flow.months.forEach((_, k) => {
        const v = cf!.getCell(`${col(2 + k)}${r}`).value;
        expect(isFormula(v), `${row.label} ${k + 1}`).toBe(true);
        // ExcelJS は結果が 0 のとき結果を書かない(開くと計算し直す)ので、無いときは 0 とみる
        expect((v as { result?: number }).result ?? 0).toBe(flow.rows[row.key][k]);
        expect(evaluate(cf!, `${col(2 + k)}${r}`) + 0, `${row.label} ${k + 1}`).toBe(flow.rows[row.key][k]);
      });
      expect(evaluate(cf!, `${col(8)}${r}`) + 0).toBe(sum(flow.rows[row.key]));
    });
    // 引いているのは1枚目のセル(数式に 1 枚目のシート名)
    const hold = cf!.getCell(`B${rowOf(cf!, "持っている間の費用")}`).value;
    expect(isFormula(hold) && hold.formula).toContain(`'${BUSINESS_PLAN_SHEET}'!`);
    // 割った端数は最後の月: 改修 3,250,001 を 2〜3か月目
    expect(flow.rows.renovation).toEqual([0, -1_625_000, -1_625_001, 0, 0, 0]);
    expect(-sum(flow.rows.holding)).toBe(plan.calc.holding.total);
    const net = rowOf(cf!, "その月の出入り");
    const cum = rowOf(cf!, "累計");
    flow.months.forEach((_, k) => {
      expect(evaluate(cf!, `${col(2 + k)}${net}`) + 0).toBe(flow.net[k]);
      expect(evaluate(cf!, `${col(2 + k)}${cum}`) + 0).toBe(flow.cumulative[k]);
    });
    expect(flow.cumulative[5]).toBe(plan.calc.profit.gross);
  });
  it("1枚目の金額を書き換えると、資金繰りも同じ決まりで計算し直される(改修の費用を手で変えた例)", async () => {
    const { ws, cf } = await book();
    const reno = rowOf(ws, "内装費");
    ws.getCell(`B${reno}`).value = 3_000_002; // 改修の合計 3,250,003 → 2か月で 1,625,001 / 1,625,002
    const r = rowOf(cf!, "改修の費用");
    expect(evaluate(cf!, `C${r}`)).toBe(-1_625_001);
    expect(evaluate(cf!, `D${r}`)).toBe(-1_625_002);
  });
  it("セクションを外しても、資金繰りは値で補ってサーバーと一致(改装・工事なし)", async () => {
    const { cf, plan } = await book(inputs, deal, resolveSectionMatrix({ unit: { renovation: false, acquisition: false } }, DEFAULT_PROPERTY_KINDS));
    const flow = plan.calc.cashFlow!;
    expect(flow.rows.renovation.every((v) => v === 0)).toBe(true);
    for (const row of CASH_FLOW_ROWS) {
      const r = rowOf(cf!, row.label);
      flow.months.forEach((_, k) => expect(evaluate(cf!, `${col(2 + k)}${r}`) + 0).toBe(flow.rows[row.key][k]));
    }
  });
  it("24か月を超えると24か月までで、ひな形の注記を出す", async () => {
    const { cf, plan } = await book({ ...inputs, saleDate: "2028-12-31" });
    expect(plan.calc.cashFlow!.overflow).toBe(true);
    expect(cf!.getCell(`${col(25)}8`).value).toBe(24);
    expect(cf!.getCell(`${col(26)}8`).value).toBe("合計");
    const values: unknown[] = [];
    cf!.eachRow((row) => row.eachCell((c) => values.push(c.value)));
    expect(values).toContain(`※${CASH_FLOW_OVERFLOW_NOTE}`);
    const r = rowOf(cf!, "持っている間の費用");
    expect(evaluate(cf!, `B${r}`) + 0).toBe(plan.calc.cashFlow!.rows.holding[0]);
  });
  it("決済日か販売予定日が無ければ資金繰りのシートを作らず、1枚目に案内を出す", async () => {
    const { wb, ws } = await book({ ...inputs, saleDate: null });
    expect(wb.getWorksheet(CASH_FLOW_SHEET)).toBeUndefined();
    const values: unknown[] = [];
    ws.eachRow((row) => row.eachCell((c) => values.push(c.value)));
    expect(values).toContain(CASH_FLOW_MISSING_NOTE);
  });
  it("印紙税の表: 使った表を値だけで出す(仕入と販売で同じ表なら1つ・違えば2つ)", async () => {
    const one = await book();
    const v1: unknown[] = [];
    one.stamp.eachRow((row) => row.eachCell((c) => v1.push(c.value)));
    expect(v1.some((v) => typeof v === "string" && v.startsWith("仕入・販売の契約書"))).toBe(true);
    expect(v1).toContain(50_000_000);
    expect(v1).toContain(10_000);
    let formulas = 0;
    one.stamp.eachRow((row) => row.eachCell((c) => { if (isFormula(c.value)) formulas++; }));
    expect(formulas).toBe(0);
    const two = await book({ ...inputs, saleDate: "2027-06-30" });
    const v2: unknown[] = [];
    two.stamp.eachRow((row) => row.eachCell((c) => v2.push(c.value)));
    expect(v2.some((v) => typeof v === "string" && v.startsWith("仕入の契約書"))).toBe(true);
    expect(v2.some((v) => typeof v === "string" && v.startsWith("販売の契約書") && v.includes("本則"))).toBe(true);
    expect(v2).toContain(20_000);
  });
});

describe("事業計画書の HTML(ひな形に合わせた分)", () => {
  it("頭に担当・月ごとの資金繰りの表(2ページ目)・自己資金の割合・足した費用の行", async () => {
    const { plan } = await book();
    const h = plan.html;
    expect(h).toContain(`担当 ${ASSIGNEE}`);
    expect(h).toContain("<h2>月ごとの資金繰り</h2>");
    expect(h).toContain("page-break-before:always");
    for (const r of CASH_FLOW_ROWS) expect(h).toContain(`<th class="num">${r.label}</th>`);
    expect(h).toContain("1か月目<br>(2026年6月)");
    expect(h).toContain("6か月目<br>(2026年11月)");
    expect(h).toContain("-1,625,001");
    for (const s of ["残置物の処分", "借入の手数料", "自己資金に対する利益の割合", "年あたりにした割合"]) expect(h).toContain(s);
  });
  it("日付が無ければ表の代わりに案内・担当が無ければ出さない", () => {
    const { html } = buildBusinessPlan({ deal, rateRows, kinds: DEFAULT_PROPERTY_KINDS, matrix: ALL, inputs: { ...inputs, saleDate: null }, company, today: "2026-10-24", logo: null });
    expect(html).toContain(CASH_FLOW_MISSING_NOTE);
    expect(html).not.toContain("<th>月</th>");
    expect(html).not.toContain("担当 ");
  });
  it("24か月を超えるとひな形の注記", () => {
    const { html } = buildBusinessPlan({ deal, rateRows, kinds: DEFAULT_PROPERTY_KINDS, matrix: ALL, inputs: { ...inputs, saleDate: "2028-12-31" }, company, today: "2026-10-24", logo: null });
    expect(html).toContain(CASH_FLOW_OVERFLOW_NOTE);
    expect(html).toContain("24か月目");
    expect(html).not.toContain("25か月目");
  });
});

describe("月ごとの資金繰りは、仕入・販売・収支を出す種別のときだけ", () => {
  const texts = (ws: ExcelJS.Worksheet) => {
    const values: unknown[] = [];
    ws.eachRow((row) => row.eachCell((c) => values.push(c.value)));
    return values;
  };
  for (const off of ["purchase", "sale", "profit"] as const) {
    it(`${off} を外すと、PDF の表・Excel のシート・1枚目の案内の行を出さず、案内の文を出す`, async () => {
      const { wb, ws, plan } = await book(inputs, deal, resolveSectionMatrix({ unit: { [off]: false } }, DEFAULT_PROPERTY_KINDS));
      expect(plan.sections).not.toContain(off);
      expect(plan.calc.cashFlow).toBeNull();
      expect(plan.calc.cashFlowOffBySections).toBe(true);
      expect(wb.getWorksheet(CASH_FLOW_SHEET)).toBeUndefined();
      const v = texts(ws);
      expect(v).toContain(CASH_FLOW_SECTIONS_NOTE);
      expect(v).not.toContain(`月ごとの資金繰りは「${CASH_FLOW_SHEET}」のシートにあります。`);
      expect(v).not.toContain(CASH_FLOW_MISSING_NOTE);
      expect(plan.html).toContain(CASH_FLOW_SECTIONS_NOTE);
      expect(plan.html).not.toContain("その月の出入り");
      expect(plan.html).not.toContain(CASH_FLOW_MISSING_NOTE);
    });
  }
  it("全部出すときは表・シート・案内の行がある(購入価格・売上は1枚目のセルを引き、値を書かない)", async () => {
    const { wb, ws, plan } = await book();
    expect(plan.calc.cashFlowOffBySections).toBe(false);
    const cf = wb.getWorksheet(CASH_FLOW_SHEET)!;
    expect(texts(ws)).toContain(`月ごとの資金繰りは「${CASH_FLOW_SHEET}」のシートにあります。`);
    expect(plan.html).toContain("その月の出入り");
    for (const label of ["売上（入金）", "取得の費用", "販売の費用"]) {
      const v = cf.getCell(`B${rowOf(cf, label)}`).value;
      expect(isFormula(v) && v.formula, label).toMatch(new RegExp(`'${BUSINESS_PLAN_SHEET}'!B\\d+`));
      expect(isFormula(v) && v.formula, label).not.toMatch(/20000000|28000000/);
    }
  });
  it("出すセクションが足りないときは、日付が無くてもセクションの案内を出す", async () => {
    const { plan } = await book({ ...inputs, saleDate: null }, deal, resolveSectionMatrix({ unit: { profit: false } }, DEFAULT_PROPERTY_KINDS));
    expect(plan.html).toContain(CASH_FLOW_SECTIONS_NOTE);
  });
});

// 2027-01-02 実機確認: 会社欄だけが3ページ目に落ちる・資金繰りの表の右端(累計)が切れる。
describe("事業計画書の HTML(会社欄は頭・資金繰りの表は本文の幅に収める)", () => {
  it("会社欄は作成日の下(最初の見出しより前)に1回だけ・本文の最後には置かない", async () => {
    for (const i of [inputs, { ...inputs, saleDate: null }]) {
      const { plan } = await book(i);
      const h = plan.html;
      expect(h.match(/class="company"/g)?.length).toBe(1);
      expect(h.indexOf('class="company"')).toBeGreaterThan(h.indexOf("作成日"));
      expect(h.indexOf('class="company"')).toBeLessThan(h.indexOf("<h2>"));
      expect(h.lastIndexOf("<h2>")).toBeGreaterThan(h.indexOf('class="company"'));
    }
  });
  it("資金繰りの表: 列の幅を固定して本文の幅に収め、見出しは折り返す(累計の列まで出す)", async () => {
    const { plan } = await book();
    const h = plan.html;
    expect(h).toContain(".cashflow { table-layout: fixed;");
    expect(h).toContain(".cashflow th { white-space: normal;");
    expect(h).toContain('<th class="num">累計</th>');
    expect(h).not.toContain('class="cashflow" style=');
  });
});
