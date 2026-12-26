import ExcelJS from "exceljs";
import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { OWN_FUNDS_NOTE, type BusinessPlanCalc, type StampTableUsed } from "../calc/business-plan";
import { CASH_FLOW_MISSING_NOTE, CASH_FLOW_OVERFLOW_NOTE, CASH_FLOW_ROWS, CASH_FLOW_SECTIONS_NOTE, type BusinessCashFlow, type CashFlowRowKey } from "../calc/business-cashflow";
import {
  BUSINESS_VARIANT_LABELS, COMPARABLE_KIND_LABELS, REPAYMENT_LABELS, type BusinessInputs,
} from "../business-schema";
import type { BusinessSectionKey } from "../business-sections";
import type { DealView } from "../view";
import { PERCENT, YEN, Writer, amountLines, sumOf, type XlsxValue } from "./xlsx-writer";

/**
 * 事業計画書の Excel(設計 §4.8・計画 段4後半の読み替え 1〜2)。出すセクションは画面・PDF と同じ。
 * 合計・税抜・借入金利息・経費合計・粗利・利益率・損益分岐・NOI・利回り・自己資金の割合は数式で入れ、結果としてサーバーの値を入れておく。
 * 割り算・率の掛け算は整数にしてから行う(小数のままだと割り切れる値が 1 つ下に切り捨てられる=最終レビュー)。
 * 固都税・管理費等の日割りは値(日数の端数の決まりはサーバーの1か所)。文字はすべて文字の値。
 * 2枚目「月ごとの資金繰り」は1枚目の合計のセルを引く数式(ひな形 2026-12-24 と同じ行)。3枚目「印紙税の表」は使った表の値だけ。
 */
export interface BusinessPlanXlsxInput {
  deal: DealView;
  inputs: BusinessInputs;
  calc: BusinessPlanCalc;
  sections: BusinessSectionKey[];
  company: CompanyProfile;
  issuedOn: string;
  kindLabel?: string | null;
  /** 取引の担当者の名前(頭に「担当」として出す)。 */
  assigneeName?: string | null;
}

export const BUSINESS_PLAN_SHEET = "事業計画書";
export const CASH_FLOW_SHEET = "月ごとの資金繰り";
export const STAMP_SHEET = "印紙税の表";
const f = (formula: string, result: number): XlsxValue => ({ formula, result });

/** 月ごとの資金繰りが引く、1枚目のセル(無いセクションは値)。 */
interface PlanRefs { loan: string; revenue: string; acquisition: string; renovation: string; holding: string; sale: string }

export async function buildBusinessPlanXlsx(i: BusinessPlanXlsxInput): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = i.company.nameJa;
  wb.calcProperties.fullCalcOnLoad = true;
  const ws = wb.addWorksheet(BUSINESS_PLAN_SHEET, { pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.getColumn(1).width = 34;
  for (let col = 2; col <= 6; col++) ws.getColumn(col).width = 16;

  const c = i.calc;
  const has = (s: BusinessSectionKey) => i.sections.includes(s);
  const internal = i.inputs.variant === "internal";
  const title = ws.getCell("A1");
  title.value = `事業計画書(${BUSINESS_VARIANT_LABELS[i.inputs.variant]})`;
  title.font = { bold: true, size: 16 };
  const w = new Writer(ws);
  w.row = 2;
  w.text(`取引番号 ${i.deal.dealNo}`);
  if (i.assigneeName) w.text(`担当 ${i.assigneeName}`);
  w.text(`作成日 ${i.issuedOn}`);
  if (internal) {
    // 承認欄(押印のため、名前の下は空欄)。
    const r = w.row++;
    ["担当", "上長", "決裁者"].forEach((label, idx) => {
      const cell = ws.getCell(r, 2 + idx);
      cell.value = label;
      cell.font = { bold: true };
      cell.border = { top: { style: "thin" }, left: { style: "thin" }, right: { style: "thin" }, bottom: { style: "thin" } };
      ws.getCell(r + 1, 2 + idx).border = { left: { style: "thin" }, right: { style: "thin" }, bottom: { style: "thin" } };
    });
    ws.getRow(r + 1).height = 40;
    w.row++;
  }

  if (has("overview")) {
    const s = i.deal.propertySnapshot;
    const unit = c.kindBase === "unit";
    w.heading("物件概要");
    w.pair("物件名", [s.buildingName, s.roomNo].filter(Boolean).join(" "));
    w.pair("所在", s.address ?? "");
    w.pair("種別", i.kindLabel ?? "");
    w.pair(unit ? "専有面積(㎡)" : "土地面積(㎡)", String((unit ? s.floorArea : s.landArea) ?? ""));
    w.pair("築年", s.builtYear ? `${s.builtYear}年${s.builtMonth ? `${s.builtMonth}月` : ""}` : "");
    w.pair("交通", s.access ?? "");
  }

  // 仕入価格は経費合計の数式でいつも使う(仕入を出さないときは数式に値で入れる)。
  let priceRef: string | null = null;
  if (has("purchase")) {
    w.heading("仕入");
    const incl = w.line("仕入価格(税込)", c.purchase.priceIncl);
    const tax = w.line("仕入の建物消費税", c.purchase.buildingTax);
    w.line("仕入価格(税抜)", c.purchase.priceExcl === null ? null : f(`B${incl}-B${tax}`, c.purchase.priceExcl));
    priceRef = `B${incl}`;
  }

  const totals: string[] = [];
  let acquisitionRef: string | null = null;
  let renovationRef: string | null = null;
  let holdingRef: string | null = null;
  let saleTotalRef: string | null = null;
  let loanRef: string | null = null;
  let daysRef: string | null = null;
  if (has("acquisition")) {
    w.heading("取得経費");
    const range = amountLines(w, c.acquisition.lines);
    acquisitionRef = `B${w.line("取得経費の合計", sumOf(range, c.acquisition.total), { bold: true })}`;
    totals.push(acquisitionRef);
  }
  if (has("renovation")) {
    w.heading("改装・工事");
    const range = amountLines(w, c.renovation.lines);
    renovationRef = `B${w.line("改装・工事の合計", sumOf(range, c.renovation.total), { bold: true })}`;
    totals.push(renovationRef);
  }
  if (has("holding")) {
    const h = c.holding;
    w.heading("保有コスト");
    const days = w.line("事業期間(日)", h.days, { numFmt: "0" });
    const loan = w.line("借入額", i.inputs.loanAmount ?? 0);
    const rate = w.line("借入金利(年)", i.inputs.loanRateBp / 10000, { numFmt: PERCENT });
    const first = w.line("借入金利息", h.days === null ? 0 : f(`ROUNDDOWN(B${loan}*ROUND(B${rate}*10000,0)*B${days}/3650000,0)`, h.interest));
    w.line("固都税(日割り)", h.propertyTax);
    let last = w.line("管理費・修繕積立金など(日割り)", h.management);
    if (h.loanFee !== null) last = w.line("借入の手数料", h.loanFee);
    holdingRef = `B${w.line("保有コストの合計", f(`SUM(B${first}:B${last})`, h.total), { bold: true })}`;
    totals.push(holdingRef);
    loanRef = `B${loan}`;
    daysRef = `B${days}`;
  }
  let saleRef: string | null = null;
  if (has("sale")) {
    w.heading("販売");
    const incl = w.line("売却価格(税込)", c.sale.priceIncl);
    const tax = w.line("販売の建物消費税", c.sale.buildingTax);
    w.line("売却価格(税抜)", c.sale.priceExcl === null ? null : f(`B${incl}-B${tax}`, c.sale.priceExcl));
    const range = amountLines(w, c.sale.lines);
    saleTotalRef = `B${w.line("販売の費用の合計", sumOf(range, c.sale.total), { bold: true })}`;
    totals.push(saleTotalRef);
    saleRef = `B${incl}`;
  }

  if (has("profit")) {
    const p = c.profit;
    const r = c.ownFundsReturn;
    w.heading("収支");
    const revenue = w.line("売上", saleRef && p.revenue !== null ? f(saleRef, p.revenue) : p.revenue);
    const costFormula = [priceRef ?? String(c.purchase.priceIncl ?? 0), ...totals].join("+");
    const cost = w.line("経費合計", f(costFormula, p.costTotal), { bold: true });
    const gross = w.line("粗利", p.gross === null ? null : f(`B${revenue}-B${cost}`, p.gross), { bold: true });
    w.line("利益率", p.marginBp === null ? null : f(`TRUNC(B${gross}*10000/B${revenue})/10000`, p.marginBp / 10000), { bold: true, numFmt: PERCENT });
    w.line("損益分岐の販売価格", f(`B${cost}`, p.breakEven));
    w.line("坪単価(仕入)", p.purchaseTsuboPrice);
    w.line("坪単価(販売)", p.saleTsuboPrice);
    // 自己資金と、その割合(ひな形の「結果」)。割合に使う自己資金は、入れた額があればそれ、無ければ経費合計−借入額。
    const own = w.line("自己資金(経費合計−借入額)", f(`MAX(0,B${cost}-${loanRef ?? String(i.inputs.loanAmount ?? 0)})`, r.derivedOwnFunds));
    const used = r.manual ? w.line("自己資金(入れた額)", r.ownFundsUsed) : own;
    const ret = w.line("自己資金に対する利益の割合", r.returnBp === null || p.gross === null ? null
      : f(`IF(B${used}=0,0,TRUNC(B${gross}*10000/B${used})/10000)`, r.returnBp / 10000), { numFmt: PERCENT });
    const daysCell = daysRef ?? (c.holding.days === null ? null : String(c.holding.days));
    w.line("年あたりにした割合", r.annualReturnBp === null || r.returnBp === null || daysCell === null ? null
      : f(`TRUNC(ROUND(B${ret}*10000,0)*365/${daysCell})/10000`, r.annualReturnBp / 10000), { numFmt: PERCENT });
    w.text("※損益分岐の販売価格は、販売の費用を今の売却価格のときの額で計算しています。");
    w.text(`※${OWN_FUNDS_NOTE}`);
  }

  if (has("financing")) {
    const fi = c.financing;
    w.heading("資金計画");
    w.line("自己資金", fi.ownFunds);
    w.line("借入額(資金計画)", fi.loanAmount);
    w.line("借入期間(か月)", fi.loanMonths, { numFmt: "0" });
    w.pair("返済方法", REPAYMENT_LABELS[fi.repayment]);
  }

  if (has("oc") && c.oc) {
    const o = c.oc;
    const price = c.purchase.priceIncl;
    w.heading("OC収支");
    const income = w.line("年間の賃料収入", o.annualIncome);
    const priceCell = priceRef ?? (price === null ? null : String(price));
    w.line("表面利回り", o.grossYieldBp === null || priceCell === null ? null : f(`TRUNC(B${income}*10000/${priceCell})/10000`, o.grossYieldBp / 10000), { numFmt: PERCENT });
    const expenses = w.line("年間の運営費", o.annualExpenses);
    const noi = w.line("NOI", f(`B${income}-B${expenses}`, o.noi), { bold: true });
    const base = priceCell === null ? null : `(${priceCell}+${acquisitionRef ?? c.acquisition.total})`;
    w.line("NET利回り", o.netYieldBp === null || base === null ? null : f(`TRUNC(B${noi}*10000/${base})/10000`, o.netYieldBp / 10000), { numFmt: PERCENT });
    w.pair("入居者の状況", `${o.rooms}室中 ${o.occupied}室入居${o.arrearsRooms ? `・滞納 ${o.arrearsRooms}室(${o.arrearsAmount}円)` : ""}`);
  }

  if (has("evidence")) {
    w.heading("販売価格の根拠");
    const head = w.row++;
    ["区分", "物件", "面積(㎡)", "価格", "時期", "メモ"].forEach((t, idx) => {
      const cell = ws.getCell(head, 1 + idx);
      cell.value = t;
      cell.font = { bold: true };
    });
    for (const r of i.inputs.comparables) {
      const row = w.row++;
      ws.getCell(row, 1).value = COMPARABLE_KIND_LABELS[r.kind];
      ws.getCell(row, 2).value = r.name ?? "";
      ws.getCell(row, 3).value = r.area;
      const price = ws.getCell(row, 4);
      price.value = r.price;
      price.numFmt = "#,##0";
      ws.getCell(row, 5).value = r.period ?? "";
      ws.getCell(row, 6).value = r.note ?? "";
    }
  }

  if (internal && i.inputs.memo) {
    w.heading("社内メモ");
    for (const line of i.inputs.memo.split(/\r?\n/)) w.text(line);
  }

  // 資金繰りは、仕入・販売・収支を出すときだけ(計算でも同じ決まり)。購入価格・売上は必ず1枚目のセルを引く(値を書かない)。
  const cashFlow = c.cashFlow && priceRef && saleRef && saleTotalRef && has("profit")
    ? { flow: c.cashFlow, priceRef, saleRef, saleTotalRef } : null;
  w.row++;
  w.text(cashFlow ? `月ごとの資金繰りは「${CASH_FLOW_SHEET}」のシートにあります。`
    : c.cashFlowOffBySections ? CASH_FLOW_SECTIONS_NOTE : CASH_FLOW_MISSING_NOTE);

  w.row++;
  w.text(i.company.nameJa);
  if (i.company.license) w.text(i.company.license);
  if (i.company.address) w.text(i.company.address);
  const tel = [i.company.tel && `TEL ${i.company.tel}`, i.company.fax && `FAX ${i.company.fax}`].filter(Boolean).join(" / ");
  if (tel) w.text(tel);

  if (cashFlow) {
    const ref = (r: string) => `'${BUSINESS_PLAN_SHEET}'!${r}`;
    // 取得経費・改装・工事・保有コストを出さないときは、その費用は 0(経費合計と同じ)。借入額は保有コストが無ければ値。
    const optional = (r: string | null) => (r ? ref(r) : "0");
    addCashFlowSheet(wb, cashFlow.flow, {
      loan: loanRef ? ref(loanRef) : String(i.inputs.loanAmount ?? 0),
      revenue: ref(cashFlow.saleRef),
      // 取得の費用 = 購入価格 + 取得経費の合計(取得経費を出さないときは購入価格だけ)。
      acquisition: [ref(cashFlow.priceRef), ...(acquisitionRef ? [ref(acquisitionRef)] : [])].join("+"),
      renovation: optional(renovationRef),
      holding: optional(holdingRef),
      sale: ref(cashFlow.saleTotalRef),
    });
  }
  addStampSheet(wb, c.stampTables, i.inputs.stampShare);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** 列の番号(1=A)→ 列の名前。 */
const colName = (n: number): string => (n <= 0 ? "" : colName(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));

const CF = { months: 4, renoStart: 5, renoEnd: 6, monthRow: 8, ymRow: 9, firstRow: 10 } as const;

/**
 * 2枚目「月ごとの資金繰り」。月を列、行はひな形と同じ。金額はすべて 1 枚目の合計を引く数式で、
 * 結果にサーバーの値を入れる(割った端数は割った最後の月に足す=行の合計が 1 枚目の合計と同じ整数になる)。
 */
function addCashFlowSheet(wb: ExcelJS.Workbook, cf: BusinessCashFlow, refs: PlanRefs) {
  const ws = wb.addWorksheet(CASH_FLOW_SHEET, { pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.getColumn(1).width = 30;
  const shown = cf.months.length;
  for (let k = 0; k <= shown; k++) ws.getColumn(2 + k).width = 14;
  ws.getCell("A1").value = "月ごとの資金繰り(事業計画書から計算)";
  ws.getCell("A1").font = { bold: true, size: 14 };
  ws.getCell("A2").value = "購入は1か月目、改修の費用は下の月に割り、持っている間の費用は全部の月に割り、売却の入金・販売の費用・借入の返済は最後の月に入れます。割った端数は、割った最後の月に足します。最大24か月まで。";
  const param = (row: number, label: string, value: number) => {
    ws.getCell(`A${row}`).value = label;
    ws.getCell(`B${row}`).value = value;
    ws.getCell(`B${row}`).numFmt = "0";
  };
  param(CF.months, "事業期間(月)", cf.monthCount);
  param(CF.renoStart, "改修の費用を入れる月(はじめ)", cf.renovationRange.start);
  param(CF.renoEnd, "改修の費用を入れる月(おわり)", cf.renovationRange.end);

  ws.getCell(`A${CF.monthRow}`).value = "月";
  ws.getCell(`A${CF.ymRow}`).value = "年月";
  const totalCol = colName(2 + shown);
  ws.getCell(`${totalCol}${CF.monthRow}`).value = "合計";
  ws.getCell(`${totalCol}${CF.monthRow}`).font = { bold: true };
  cf.months.forEach((m, k) => {
    const col = colName(2 + k);
    ws.getCell(`${col}${CF.monthRow}`).value = m.index;
    ws.getCell(`${col}${CF.monthRow}`).font = { bold: true };
    ws.getCell(`${col}${CF.ymRow}`).value = `${Number(m.ym.slice(0, 4))}年${Number(m.ym.slice(5, 7))}月`;
  });

  const N = `$B$${CF.months}`;
  const S = `$B$${CF.renoStart}`;
  const E = `$B$${CF.renoEnd}`;
  const K = `(${E}-${S}+1)`;
  const formulaOf = (key: CashFlowRowKey, m: string): string => {
    switch (key) {
      case "loan": return `IF(${m}=1,${refs.loan},0)`;
      case "revenue": return `IF(${m}=${N},${refs.revenue},0)`;
      case "acquisition": return `-IF(${m}=1,${refs.acquisition},0)`;
      case "renovation": {
        const T = refs.renovation;
        return `-IF(AND(${m}>=${S},${m}<=${E}),ROUNDDOWN(${T}/${K},0)+IF(${m}=${E},${T}-ROUNDDOWN(${T}/${K},0)*${K},0),0)`;
      }
      case "holding": {
        const H = refs.holding;
        return `-IF(${m}<=${N},ROUNDDOWN(${H}/${N},0)+IF(${m}=${N},${H}-ROUNDDOWN(${H}/${N},0)*${N},0),0)`;
      }
      case "sale": return `-IF(${m}=${N},${refs.sale},0)`;
      case "repayment": return `-IF(${m}=${N},${refs.loan},0)`;
    }
  };
  const put = (addr: string, value: XlsxValue, bold = false) => {
    const cell = ws.getCell(addr);
    cell.value = value;
    cell.numFmt = YEN;
    if (bold) cell.font = { bold: true };
  };
  const lastMonthCol = colName(1 + shown);
  CASH_FLOW_ROWS.forEach((row, idx) => {
    const r = CF.firstRow + idx;
    ws.getCell(`A${r}`).value = row.label;
    cf.months.forEach((_, k) => {
      const col = colName(2 + k);
      put(`${col}${r}`, f(formulaOf(row.key, `${col}$${CF.monthRow}`), cf.rows[row.key][k]));
    });
    put(`${totalCol}${r}`, f(`SUM(B${r}:${lastMonthCol}${r})`, cf.rows[row.key].reduce((a, b) => a + b, 0)), true);
  });
  const netRow = CF.firstRow + CASH_FLOW_ROWS.length;
  const cumRow = netRow + 1;
  const lastItemRow = netRow - 1;
  ws.getCell(`A${netRow}`).value = "その月の出入り";
  ws.getCell(`A${cumRow}`).value = "累計";
  ws.getCell(`A${netRow}`).font = { bold: true };
  ws.getCell(`A${cumRow}`).font = { bold: true };
  cf.months.forEach((_, k) => {
    const col = colName(2 + k);
    put(`${col}${netRow}`, f(`SUM(${col}${CF.firstRow}:${col}${lastItemRow})`, cf.net[k]), true);
    put(`${col}${cumRow}`, f(k === 0 ? `${col}${netRow}` : `${colName(1 + k)}${cumRow}+${col}${netRow}`, cf.cumulative[k]), true);
  });
  put(`${totalCol}${netRow}`, f(`SUM(B${netRow}:${lastMonthCol}${netRow})`, cf.net.reduce((a, b) => a + b, 0)), true);
  let note = cumRow + 2;
  ws.getCell(`A${note++}`).value = "※単位は円。入金は+、出金は−。取得の費用には購入価格を含みます。";
  if (cf.overflow) ws.getCell(`A${note}`).value = `※${CASH_FLOW_OVERFLOW_NOTE}`;
}

/** 3枚目「印紙税の表」。この計画で使った表(仕入・販売の契約書)を値だけで出す。同じ表なら1つにまとめる。 */
function addStampSheet(wb: ExcelJS.Workbook, t: BusinessPlanCalc["stampTables"], share: BusinessInputs["stampShare"]) {
  const ws = wb.addWorksheet(STAMP_SHEET);
  ws.getColumn(1).width = 36;
  ws.getColumn(2).width = 16;
  ws.getCell("A1").value = "不動産売買契約書の印紙税(この計画で使った表)";
  ws.getCell("A1").font = { bold: true, size: 14 };
  ws.getCell("A2").value = "取引の設定の税率の表から、契約書の基準日で引いた表です。";
  let row = 3;
  if (share === "half") ws.getCell(`A${row++}`).value = "印紙は折半のため、計画にはこの額の半分(円未満切り捨て)を入れています。";
  const same = (a: StampTableUsed | null, b: StampTableUsed | null) =>
    !!a && !!b && a.note === b.note && JSON.stringify(a.brackets) === JSON.stringify(b.brackets);
  const groups: { title: string; table: StampTableUsed }[] = [];
  if (t.purchase && same(t.purchase, t.sale)) groups.push({ title: "仕入・販売の契約書", table: t.purchase });
  else {
    if (t.purchase) groups.push({ title: "仕入の契約書", table: t.purchase });
    if (t.sale) groups.push({ title: "販売の契約書", table: t.sale });
  }
  if (!groups.length) {
    ws.getCell(`A${row + 1}`).value = "使える印紙税の表がありません(取引の設定の税率の表を確かめてください)。";
    return;
  }
  for (const g of groups) {
    row++;
    ws.getCell(`A${row}`).value = `${g.title}(基準日 ${g.table.baseDate}):${g.table.note}`;
    ws.getCell(`A${row++}`).font = { bold: true };
    ws.getCell(`A${row}`).value = "契約金額(この金額以下・円)";
    ws.getCell(`B${row}`).value = "印紙税(円)";
    ws.getCell(`A${row}`).font = { bold: true };
    ws.getCell(`B${row++}`).font = { bold: true };
    for (const b of g.table.brackets) {
      const a = ws.getCell(`A${row}`);
      a.value = b.upTo === null ? "それより上" : b.upTo;
      if (b.upTo !== null) a.numFmt = YEN;
      const tax = ws.getCell(`B${row++}`);
      tax.value = b.tax;
      tax.numFmt = YEN;
    }
    ws.getCell(`A${row++}`).value = "※1万円未満は非課税(0円)です。";
  }
}
