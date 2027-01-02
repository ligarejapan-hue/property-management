import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { evaluate, expectFormula, rowOf } from "./xlsx-eval";
import { buildFundingPlanXlsx } from "../funding-plan-xlsx";
import { renderFundingPlanHtml } from "../funding-plan";
import { STAMP_SHEET } from "../stamp-sheet";
import { PURCHASE_ESTIMATE_NOTE, fundingPlanCalc } from "../../calc/funding-plan";
import { computeDealCalc } from "../../calc/deal-calc";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_BROKER, EMPTY_SNAPSHOT } from "../../schemas";
import { DEFAULT_PROPERTY_KINDS } from "../../constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "../../rate-tables";
import { DEFAULT_FUNDING_INPUTS, readFundingInputs, type FundingInputs } from "../../funding-schema";
import { fundingFormFromInputs, fundingInputsFromForm } from "../../funding-forms";
import { customerNameAfterSwitch, customerNameOf } from "../../funding-customer";
import { DEFAULT_BUSINESS_INPUTS } from "../../business-schema";
import type { DealView } from "../../view";
import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";

/** 資金計画表をひな形(docs/forms/資金計画表_ひな形.xlsx)に合わせた分(2026-12-27)。 */
const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const deal: DealView = {
  id: "d", dealNo: "2026-0001", name: "試験", businessType: "brokerage", tradeSide: "both", status: "considering",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "unit", hasOc: false,
  contractAt: "2026-05-01T01:00:00.000Z", contractPlace: null, settlementAt: "2026-07-01T01:00:00.000Z", settlementPlace: null,
  price: 30_000_000, buildingTax: null, deposit: 1_500_000, taxRateBp: 1000,
  propertySnapshot: { ...EMPTY_SNAPSHOT, buildingName: "試験マンション", roomNo: "101", address: "架空県架空市1-2-3" },
  counterpartyBroker: EMPTY_BROKER, assessments: { rows: [], landRatioBp: 10000 }, costs: DEFAULT_COSTS,
  settlementTerms: { ...DEFAULT_TERMS, taxInputMode: "total", fixedAssetTax: 100_000, managementFee: 20_000, repairReserve: 10_000 },
  leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "", parties: [], fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
const company: CompanyProfile = { nameJa: "架空不動産株式会社", license: "架空知事(1)第00000号", tel: "000-0000-0000", fax: "", email: "", hp: "", address: "架空県架空市" };


const calcOf = (i: FundingInputs, d: DealView = deal) =>
  fundingPlanCalc(d, computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-24"), i, rateRows);
const purchase = (p: Partial<FundingInputs["purchase"]>): FundingInputs => ({ ...DEFAULT_FUNDING_INPUTS, purchase: { ...DEFAULT_FUNDING_INPUTS.purchase, ...p } });
const sale = (s: Partial<FundingInputs["sale"]>): FundingInputs => ({ ...DEFAULT_FUNDING_INPUTS, mode: "sale", sale: { ...DEFAULT_FUNDING_INPUTS.sale, ...s } });
async function bookOf(i: FundingInputs, d: DealView = deal, assigneeName?: string) {
  const calc = calcOf(i, d);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildFundingPlanXlsx({ deal: d, inputs: i, calc, company, issuedOn: "2026-10-24", assigneeName })) as unknown as ArrayBuffer);
  return { wb, ws: wb.worksheets[0], calc };
}
const htmlOf = (i: FundingInputs, assigneeName?: string) =>
  renderFundingPlanHtml({ deal, inputs: i, calc: calcOf(i), company, issuedOn: "2026-10-24", assigneeName });

describe("自己資金の数え方", () => {
  it("物件価格に充てる額だけ: 借入額 = 物件価格 − その額。諸費用は自己資金に足す", () => {
    const p = calcOf(purchase({ ownFundsMode: "price", ownFunds: 5_000_000, scrivenerFee: 100_000 })).purchase;
    expect(p.loanSource).toBe("ownFundsForPrice");
    expect(p.loanAmount).toBe(25_000_000);
    expect(p.ownFundsForPrice).toBe(5_000_000);
    expect(p.ownFunds).toBe(5_000_000 + p.costsTotal);
    expect(p.ownFunds! + p.loanAmount).toBe(p.total);
  });
  it("定率の事務手数料は、その借入額 × 率(逆算の注記は出さない)", () => {
    const p = calcOf(purchase({ ownFundsMode: "price", ownFunds: 5_000_000, loanFeeType: "rate", loanFeeRateBp: 220 })).purchase;
    expect(p.lines.find((l) => l.key === "loanFee")?.amount).toBe(550_000);
    expect(p.notes.join()).not.toContain("逆算");
    expect(p.notes.join()).not.toContain("多く表示");
  });
  it("今までの数え方(初期値)は変わらない", () => {
    const p = calcOf(purchase({ ownFunds: 5_000_000 })).purchase;
    expect(p.loanSource).toBe("ownFunds");
    expect(p.ownFunds).toBe(5_000_000);
    expect(p.ownFundsForPrice).toBeNull();
  });
  it("借入額を入れたときは、どちらの数え方でも入れた額", () => {
    for (const ownFundsMode of ["total", "price"] as const) {
      const p = calcOf(purchase({ ownFundsMode, ownFunds: 5_000_000, loanAmount: 20_000_000 })).purchase;
      expect(p.loanAmount).toBe(20_000_000);
      expect(p.ownFundsForPrice).toBeNull();
    }
  });
  it("物件価格を超える額は物件価格までにして知らせる・自己資金が空なら物件価格を借りる・価格が無ければ借入 0", () => {
    const over = calcOf(purchase({ ownFundsMode: "price", ownFunds: 40_000_000 })).purchase;
    expect(over.loanAmount).toBe(0);
    expect(over.ownFundsForPrice).toBe(30_000_000);
    expect(over.notes.join()).toContain("物件価格を超えている");
    expect(calcOf(purchase({ ownFundsMode: "price" })).purchase.loanSource).toBe("price");
    const none = calcOf(purchase({ ownFundsMode: "price", ownFunds: 5_000_000 }), { ...deal, price: null }).purchase;
    expect(none.loanAmount).toBe(0);
    expect(none.ownFunds).toBeNull();
  });
});

describe("足した費用・返済の総額・注記", () => {
  it("金銭消費貸借契約書の印紙は諸費用に入る・売買契約書の印紙とは別", () => {
    const a = calcOf(purchase({})).purchase;
    const b = calcOf(purchase({ loanStamp: 20_000 })).purchase;
    expect(b.costsTotal - a.costsTotal).toBe(20_000);
  });
  it("返済の総額 = 月々の返済額 × 回数", () => {
    const l = calcOf(purchase({ loanAmount: 40_000_000 })).purchase.loans[0];
    expect(l.repaymentTotal).toBe(112_914 * 420);
  });
  it("売却: 残置物の処分費・繰り上げ返済の手数料は手取りから引く。譲渡所得税の目安は変えない", () => {
    const base = calcOf(sale({ acquiredOn: "2015-03-01" })).sale;
    const s = calcOf(sale({ acquiredOn: "2015-03-01", disposalFee: 300_000, prepaymentFee: 33_000 })).sale;
    expect(base.netBeforeTax! - s.netBeforeTax!).toBe(333_000);
    expect(s.tax?.total).toBe(base.tax?.total);
    expect(s.notes.join()).toContain("残置物の処分費");
    expect(base.notes.join()).not.toContain("残置物の処分費");
  });
  it("PDF: 内訳・返済の総額・担当・概算の注記を出す。担当がいなければ出さない", () => {
    const h = htmlOf(purchase({ ownFundsMode: "price", ownFunds: 5_000_000 }), "架空 担当<b>");
    for (const t of ["うち物件価格に充てる額", "うち諸費用に充てる額", "返済の総額", "担当 架空 担当&lt;b&gt;", PURCHASE_ESTIMATE_NOTE]) expect(h).toContain(t);
    const plain = htmlOf(purchase({ ownFunds: 5_000_000 }));
    expect(plain).not.toContain("うち物件価格に充てる額");
    expect(plain).not.toContain("担当 ");
  });
});

describe("Excel", () => {
  it("物件価格に充てる額: 借入額・自己資金・内訳は数式で、計算し直してもサーバーと同じ", async () => {
    for (const ownFunds of [5_000_000, 40_000_000]) {
      const { ws, calc } = await bookOf(purchase({ ownFundsMode: "price", ownFunds, scrivenerFee: 100_000, loanStamp: 20_000 }));
      const p = calc.purchase;
      const at = (label: string) => `B${rowOf(ws, label)}`;
      // 結果が 0 の数式は、読み戻すと結果が落ちる(ExcelJS)ので、0 でないときだけ控えの値も確かめる。
      if (p.loanAmount) expectFormula(ws, at("借入額"), p.loanAmount, /^MAX\(0,B\d+-B\d+\)$/);
      for (const [label, v] of [["借入額", p.loanAmount], ["自己資金", p.ownFunds!], ["自己資金のうち諸費用に充てる額", p.costsTotal], ["返済の総額", p.loans[0].repaymentTotal]] as const) {
        expect(evaluate(ws, at(label))).toBe(v);
      }
    }
  });
  it("今までの数え方では借入額は値のまま・内訳の行は無い", async () => {
    const { ws, calc } = await bookOf(purchase({ ownFunds: 5_000_000 }));
    expect(ws.getCell(`B${rowOf(ws, "借入額")}`).value).toBe(calc.purchase.loanAmount);
    expect(() => rowOf(ws, "自己資金のうち物件価格に充てる額")).toThrow();
  });
  it("2枚目に、使った印紙税の表を値だけで出す(購入・売却とも)。頭に担当", async () => {
    for (const i of [purchase({}), sale({})]) {
      const { wb, ws } = await bookOf(i, deal, "架空 担当");
      expect(wb.worksheets.map((s) => s.name)).toEqual(["資金計画表", STAMP_SHEET]);
      const st = wb.getWorksheet(STAMP_SHEET)!;
      const texts: string[] = [];
      st.eachRow((r) => texts.push(String(r.getCell(1).value)));
      expect(texts.some((t) => t.startsWith("売買契約書(基準日 2026-05-01)"))).toBe(true);
      expect(rowOf(ws, "担当 架空 担当")).toBeGreaterThan(0);
    }
  });
});

describe("入力の読み書き", () => {
  it("前に保存した入力(新しい欄が無い)は、そのまま読めて今までの数え方になる", () => {
    const without = (o: object, keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
    const oldPurchase = without({ ...DEFAULT_FUNDING_INPUTS.purchase, ownFunds: 5_000_000 }, ["loanStamp", "ownFundsMode"]);
    const oldSale = without({ ...DEFAULT_FUNDING_INPUTS.sale, loanBalance: 1_000 }, ["disposalFee", "prepaymentFee"]);
    const r = readFundingInputs({ funding: { ...DEFAULT_FUNDING_INPUTS, purchase: oldPurchase, sale: oldSale } });
    expect(r.purchase).toMatchObject({ ownFunds: 5_000_000, ownFundsMode: "total", loanStamp: null });
    expect(r.sale).toMatchObject({ loanBalance: 1_000, disposalFee: null, prepaymentFee: null });
  });
  it("新しい欄も画面の形との行き来で元に戻る・読めない値は欄の名前で知らせる", () => {
    const i: FundingInputs = { ...sale({ disposalFee: 1, prepaymentFee: 2 }), purchase: { ...DEFAULT_FUNDING_INPUTS.purchase, ownFundsMode: "price", loanStamp: 20_000 } };
    const form = fundingFormFromInputs(i);
    expect(fundingInputsFromForm(form)).toEqual({ value: i, bad: [] });
    form.purchase.loanStamp = "2万";
    expect(fundingInputsFromForm(form).bad).toEqual(["印紙(金銭消費貸借契約書)"]);
  });
});

describe("お客様名", () => {
  const parties = [
    { role: "buyer", name: "架空 買太", isSelf: false }, { role: "buyer", name: " 架空 買子 ", isSelf: false },
    { role: "seller", name: "架空 売代", isSelf: false }, { role: "seller", name: "自社", isSelf: true },
  ];
  it("購入は買主・売却は売主。自社は入れない・いなければ null・長すぎれば入れない", () => {
    expect(customerNameOf(parties, "purchase")).toBe("架空 買太・架空 買子");
    expect(customerNameOf(parties, "sale")).toBe("架空 売代");
    expect(customerNameOf([], "sale")).toBeNull();
    expect(customerNameOf([{ role: "seller", name: "あ".repeat(101), isSelf: false }], "sale")).toBeNull();
  });
  it("切り替え: 当事者の名前のままなら相手側の名前に変える・手で打った名前は変えない・相手側がいないときは空にする", () => {
    expect(customerNameAfterSwitch("架空 買太・架空 買子", parties, "purchase", "sale")).toBe("架空 売代");
    expect(customerNameAfterSwitch("", parties, "purchase", "sale")).toBe("架空 売代");
    expect(customerNameAfterSwitch("手で打った名前", parties, "purchase", "sale")).toBe("手で打った名前");
    // 切り替えた先に当事者がいない(自社が買主など): 前の当事者の名前を残さず空にする(売主の名前で購入の書類を出さない・2027-01-02)。
    expect(customerNameAfterSwitch("架空 売代", parties.slice(2), "sale", "purchase")).toBe("");
    const selfBuyer = [{ role: "buyer", name: "架空不動産株式会社", isSelf: true }, { role: "seller", name: "架空 売代", isSelf: false }];
    const atSale = customerNameAfterSwitch("", selfBuyer, "purchase", "sale");
    expect(atSale).toBe("架空 売代");
    expect(customerNameAfterSwitch(atSale, selfBuyer, "sale", "purchase")).toBe("");
    expect(customerNameAfterSwitch(" 架空 売代 ", selfBuyer, "sale", "purchase")).toBe("");
    // 手で打った名前・空は、先に当事者がいなくてもそのまま。
    expect(customerNameAfterSwitch("手で打った名前", selfBuyer, "sale", "purchase")).toBe("手で打った名前");
    expect(customerNameAfterSwitch("", selfBuyer, "sale", "purchase")).toBe("");
    expect(customerNameAfterSwitch("", [], "purchase", "sale")).toBe("");
  });
  it("画面: 保存した名前が無いときだけ当事者の名前を入れる", () => {
    const src = readFileSync(join(process.cwd(), "src/components/deals/funding-plan-form.tsx"), "utf8");
    expect(src).toContain("return saved.customerName ? saved :");
    expect(src).toContain("customerNameAfterSwitch(f.customerName, deal.parties, f.mode, m)");
    expect(src).toContain('aria-label="自己資金の数え方"');
  });
});
