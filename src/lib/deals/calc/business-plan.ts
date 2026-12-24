import type { BasePropertyKind } from "../constants";
import type { BusinessInputs } from "../business-schema";
import { jstDateString } from "../datetime";
import type { RateTableRow } from "../rate-tables";
import type { DealView } from "../view";
import { brokerageFee } from "./brokerage";
import { buildingPriceApportion, buildingTaxOf } from "./building-tax";
import { daysInclusive } from "./dates";
import { roundDiv } from "./proration";
import { annualPropertyTaxOf } from "./settlement";
import { pickRateContent, type DealCalc } from "./deal-calc";
import { contractStamp, stampNote, type Brackets } from "./stamp";
import { CASH_FLOW_REQUIRED_SECTIONS, buildCashFlow, type BusinessCashFlow } from "./business-cashflow";
import { BUSINESS_SECTIONS, type BusinessSectionKey } from "../business-sections";

export interface BusinessLine {
  key: string;
  label: string;
  /** 空欄は null(合計には 0 として入れる)。 */
  amount: number | null;
}

export interface BusinessPlanCalc {
  kindBase: BasePropertyKind | null;
  /** 坪単価に使う面積(㎡)。区分=専有面積、それ以外=土地面積。 */
  areaSqm: number | null;
  purchase: { priceIncl: number | null; buildingTax: number | null; priceExcl: number | null };
  acquisition: { lines: BusinessLine[]; total: number };
  renovation: { lines: BusinessLine[]; total: number };
  /** days は決済日・販売予定日が揃わなければ null(そのとき金額は 0)。 */
  holding: {
    days: number | null; interest: number; propertyTax: number; management: number;
    /** 借入の手数料(手入力・空は null で合計に 0)。 */
    loanFee: number | null;
    total: number;
  };
  sale: { priceIncl: number | null; buildingTax: number | null; priceExcl: number | null; lines: BusinessLine[]; total: number };
  profit: {
    revenue: number | null; costTotal: number; gross: number | null;
    /** 利益率(1/100 %)。0 に向けて切り捨て。 */
    marginBp: number | null;
    /** 粗利が 0 になる売上(販売の費用は今の売却価格のときの額)。 */
    breakEven: number;
    purchaseTsuboPrice: number | null; saleTsuboPrice: number | null;
  };
  financing: { ownFunds: number | null; loanAmount: number | null; loanMonths: number | null; repayment: BusinessInputs["repayment"] };
  /**
   * 自己資金と、自己資金に対する利益の割合(ひな形の「結果」・2026-12-25)。
   * derivedOwnFunds = max(0, 総事業費(経費合計) − 借入額)。割合に使う自己資金(ownFundsUsed)は、
   * 資金計画で自己資金を入れていればその額、空なら derivedOwnFunds(manual = 入れた額を使ったか)。
   * returnBp = 利益 ÷ 自己資金(1/100 %・0 に向けて切り捨て・自己資金が 0 なら 0)。
   * annualReturnBp = returnBp × 365 ÷ 事業期間の日数(切り捨て。日数が無ければ null)。利益が出せないときはどちらも null。
   */
  ownFundsReturn: {
    derivedOwnFunds: number; ownFundsUsed: number; manual: boolean; returnBp: number | null; annualReturnBp: number | null;
  };
  /** 月ごとの資金繰り。決済日・販売予定日が揃わない、または出すセクションが足りなければ null。 */
  cashFlow: BusinessCashFlow | null;
  /** 出すセクションに仕入・販売・収支のどれかが無いので、資金繰りを出さない(案内の文を出す)。 */
  cashFlowOffBySections: boolean;
  /** 印紙税の表(仕入・販売の契約書に使った表)。Excel の「印紙税の表」のシートに出す。 */
  stampTables: { purchase: StampTableUsed | null; sale: StampTableUsed | null };
  /** OC ありのときだけ。 */
  oc: {
    annualIncome: number; grossYieldBp: number | null; annualExpenses: number; noi: number; netYieldBp: number | null;
    rooms: number; occupied: number; arrearsRooms: number; arrearsAmount: number;
  } | null;
  /** 「上限額を入れる」ボタンで入れる仲介手数料(税込)。表や価格が無ければ null。 */
  brokerageCap: { purchase: number | null; sale: number | null };
  missing: string[];
}

/** 実際に使った印紙税の表(基準日と、軽減/本則の説明)。 */
export interface StampTableUsed { baseDate: string; note: string; brackets: Brackets["brackets"] }

/** 自己資金の割合の注記(PDF・Excel で同じ文)。 */
export const OWN_FUNDS_NOTE =
  "自己資金に対する利益の割合は、資金計画で自己資金を入れたときはその額、入れていないときは「経費合計−借入額」で計算しています。年あたりにした割合は、事業期間の日数で365日あたりにしたものです。";

const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);
const others = (prefix: string, xs: { label: string; amount: number }[]): BusinessLine[] =>
  xs.map((o, i) => ({ key: `${prefix}-${i}`, label: o.label, amount: o.amount }));
/** 坪数 = ㎡ × 0.3025。坪単価は円未満切り捨て。 */
const tsuboPrice = (price: number | null, area: number | null) =>
  price === null || area === null || area <= 0 ? null : Math.floor(price / (area * 0.3025));
/** 割合(1/100 %)。0 に向けて切り捨て。分母が 0 以下なら null。 */
const ratioBp = (n: number, d: number) => (d > 0 ? Math.trunc((n * 10000) / d) : null);

/**
 * 事業計画書(依頼書 4.2・買取再販)。計画の読み替え 3〜11 のとおり。端数はすべて円未満切り捨て。
 * 仕入価格 = 取引の売買価格。建物消費税・登記費用・精算金は取引の計算(`computeDealCalc`)の値を使い、入力があればそれを使う。
 */
export function businessPlanCalc(
  deal: DealView, dc: DealCalc, i: BusinessInputs, rateRows: RateTableRow[],
  /** 出すセクション。出さない費用のセクションは経費合計に入れない(最終レビュー)。省略=全部。 */
  sections: readonly BusinessSectionKey[] = BUSINESS_SECTIONS.map((s) => s.key),
): BusinessPlanCalc {
  const missing: string[] = [];
  const price = deal.price;
  if (price === null) missing.push("売買価格");
  const settlementDate = deal.settlementAt ? jstDateString(new Date(deal.settlementAt)) : null;
  if (!settlementDate) missing.push("決済日");
  if (!i.saleDate) missing.push("販売予定日");
  if (i.salePrice === null) missing.push("売却価格");
  const saleBaseDate = i.saleDate ?? dc.baseDate;

  // 仕入
  const purchaseTax = dc.building.tax;
  const purchase = {
    priceIncl: price, buildingTax: purchaseTax,
    priceExcl: price === null ? null : price - (purchaseTax ?? 0),
  };

  // 取得経費
  const stampTable = pickRateContent(rateRows, "stamp_contract", dc.baseDate);
  const net = dc.settlement.net;
  const settlementFromCalc = !dc.settlement.ready ? null : net.direction === "buyerToSeller" ? net.amount : net.direction === "sellerToBuyer" ? -net.amount : 0;
  const acquisitionLines: BusinessLine[] = [
    { key: "brokerage", label: "仲介手数料", amount: i.purchaseBrokerage },
    { key: "outsourcing", label: "業務委託料", amount: i.outsourcingFee },
    { key: "stamp", label: "印紙(売買契約書)", amount: price !== null && stampTable ? contractStamp(price, stampTable, i.stampShare) : null },
    { key: "registration", label: "登記費用", amount: i.registrationFee ?? deal.costs.registrationFee },
    { key: "acquisitionTax", label: "不動産取得税", amount: i.acquisitionTax },
    { key: "settlement", label: "精算金(固都税・管理費など)", amount: i.settlementPaid ?? settlementFromCalc },
    ...others("acq-other", i.acquisitionOthers),
  ];
  const acquisition = { lines: acquisitionLines, total: sum(acquisitionLines.map((l) => l.amount)) };

  // 改装・工事
  const renovationLines: BusinessLine[] = [
    { key: "interior", label: "内装費", amount: i.interiorCost },
    { key: "demolition", label: "解体費", amount: i.demolitionCost },
    { key: "disposal", label: "残置物の処分", amount: i.disposalCost },
    { key: "renovationOther", label: "その他(測量・設計など)", amount: i.renovationOtherCost },
  ];
  const renovation = { lines: renovationLines, total: sum(renovationLines.map((l) => l.amount)) };

  // 保有コスト(事業期間 = 決済日 〜 販売予定日・両端を含む)
  let days: number | null = null;
  if (settlementDate && i.saleDate) {
    if (i.saleDate < settlementDate) missing.push("販売予定日(決済日より前になっています)");
    else days = daysInclusive(settlementDate, i.saleDate);
  }
  const t = deal.settlementTerms;
  const annualPropertyTax = annualPropertyTaxOf(t);
  const monthlyManagement = (t.managementFee ?? 0) + (t.repairReserve ?? 0) + (t.otherMonthly ?? 0);
  const interest = days === null ? 0 : Math.floor(((i.loanAmount ?? 0) * i.loanRateBp * days) / (10000 * 365));
  // 固都税・管理費等の日割りは円未満四捨五入(2026-11-12 発注者指示)。利息は今のまま切り捨て。
  const propertyTax = days === null ? 0 : roundDiv(annualPropertyTax * days, 365);
  const management = days === null ? 0 : roundDiv(monthlyManagement * 12 * days, 365);
  // 借入の手数料は日割りしない(手で入れた額のまま・空は 0)。
  const loanFee = i.loanFee;
  const holding = { days, interest, propertyTax, management, loanFee, total: interest + propertyTax + management + (loanFee ?? 0) };

  // 販売(建物消費税は仕入と同じ家屋割合で按分)
  const salePrice = i.salePrice;
  const saleBuildingPrice = salePrice === null ? null : buildingPriceApportion(salePrice, deal.assessments.rows, deal.assessments.landRatioBp);
  const saleTax = i.saleBuildingTax ?? (saleBuildingPrice === null ? null : buildingTaxOf(saleBuildingPrice, deal.taxRateBp));
  const saleStampTable = pickRateContent(rateRows, "stamp_contract", saleBaseDate);
  const saleLines: BusinessLine[] = [
    { key: "brokerage", label: "仲介手数料", amount: i.saleBrokerage },
    { key: "stamp", label: "印紙(売買契約書)", amount: salePrice !== null && saleStampTable ? contractStamp(salePrice, saleStampTable, i.stampShare) : null },
    { key: "mortgageCancellation", label: "抵当権抹消", amount: i.mortgageCancellation },
    { key: "survey", label: "測量", amount: i.surveyFee },
    ...others("sale-other", i.saleOthers),
  ];
  const sale = {
    priceIncl: salePrice, buildingTax: saleTax, priceExcl: salePrice === null ? null : salePrice - (saleTax ?? 0),
    lines: saleLines, total: sum(saleLines.map((l) => l.amount)),
  };

  // 収支
  const areaSqm = dc.kindBase === "unit" ? deal.propertySnapshot.floorArea : deal.propertySnapshot.landArea;
  // 仕入価格はいつも入れる。取得経費・改装・工事・保有コスト・販売の費用は、出すセクションのときだけ(書類に無い費用で粗利を変えない)。
  const counted = (k: BusinessSectionKey, n: number) => (sections.includes(k) ? n : 0);
  const costTotal = (price ?? 0) + counted("acquisition", acquisition.total) + counted("renovation", renovation.total)
    + counted("holding", holding.total) + counted("sale", sale.total);
  const gross = salePrice === null ? null : salePrice - costTotal;
  const profit = {
    revenue: salePrice, costTotal, gross,
    marginBp: gross === null || salePrice === null ? null : ratioBp(gross, salePrice),
    breakEven: costTotal,
    purchaseTsuboPrice: tsuboPrice(price, areaSqm), saleTsuboPrice: tsuboPrice(salePrice, areaSqm),
  };

  // OC収支
  let oc: BusinessPlanCalc["oc"] = null;
  if (deal.hasOc) {
    const annualIncome = sum(deal.leases.map((l) => (l.rent + l.commonFee + l.parking + l.other) * 12));
    const annualExpenses = i.ocAnnualExpenses ?? annualPropertyTax + monthlyManagement * 12;
    const noi = annualIncome - annualExpenses;
    oc = {
      annualIncome, grossYieldBp: price === null ? null : ratioBp(annualIncome, price), annualExpenses, noi,
      netYieldBp: price === null ? null : ratioBp(noi, price + acquisition.total),
      rooms: deal.leases.length, occupied: deal.leases.filter((l) => l.tenant).length,
      arrearsRooms: deal.leases.filter((l) => l.arrears).length, arrearsAmount: sum(deal.leases.map((l) => (l.arrears ? l.arrearsAmount : 0))),
    };
  }

  // 仲介手数料の上限額(ボタン用)
  const cap = (p: number | null, date: string) => {
    const tiers = pickRateContent(rateRows, "brokerage_tiers", date);
    return p === null || !tiers ? null : brokerageFee(p, tiers, { lowCostSpecial: deal.costs.lowCostSpecial, taxRateBp: deal.taxRateBp }).incl;
  };

  // 自己資金と、自己資金に対する利益の割合
  const derivedOwnFunds = Math.max(0, costTotal - (i.loanAmount ?? 0));
  const ownFundsUsed = i.ownFunds ?? derivedOwnFunds;
  const returnBp = gross === null ? null : ownFundsUsed > 0 ? Math.trunc((gross * 10000) / ownFundsUsed) : 0;
  const annualReturnBp = returnBp === null || days === null || days <= 0 ? null : Math.trunc((returnBp * 365) / days);
  const ownFundsReturn = { derivedOwnFunds, ownFundsUsed, manual: i.ownFunds !== null, returnBp, annualReturnBp };

  // 月ごとの資金繰り。仕入・販売・収支を出すときだけ(書類に無い購入価格・売上で表を作らない)。
  // 取得経費・改装・保有コスト・販売の費用で出さないセクションの費用は 0(経費合計と同じ決まり)。
  const cashFlowOffBySections = !CASH_FLOW_REQUIRED_SECTIONS.every((k) => sections.includes(k));
  const cashFlow = days === null || cashFlowOffBySections ? null : buildCashFlow({
    settlementDate, saleDate: i.saleDate, renovationMonths: i.renovationMonths,
    loan: i.loanAmount ?? 0, revenue: salePrice ?? 0,
    acquisition: (price ?? 0) + counted("acquisition", acquisition.total),
    renovation: counted("renovation", renovation.total), holding: counted("holding", holding.total), sale: counted("sale", sale.total),
  });
  const used = (table: Brackets | null, date: string): StampTableUsed | null =>
    table ? { baseDate: date, note: stampNote(date), brackets: table.brackets } : null;

  return {
    kindBase: dc.kindBase, areaSqm: areaSqm ?? null, purchase, acquisition, renovation, holding, sale, profit,
    financing: { ownFunds: i.ownFunds, loanAmount: i.loanAmount, loanMonths: i.loanMonths, repayment: i.repayment },
    ownFundsReturn, cashFlow, cashFlowOffBySections, stampTables: { purchase: used(stampTable, dc.baseDate), sale: used(saleStampTable, saleBaseDate) },
    oc, brokerageCap: { purchase: cap(price, dc.baseDate), sale: cap(salePrice, saleBaseDate) }, missing,
  };
}
