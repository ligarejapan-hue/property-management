import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { OWN_FUNDS_NOTE, businessPlanCalc, type BusinessLine, type BusinessPlanCalc } from "../calc/business-plan";
import { computeDealCalc } from "../calc/deal-calc";
import { CASH_FLOW_MISSING_NOTE, CASH_FLOW_OVERFLOW_NOTE, CASH_FLOW_ROWS, CASH_FLOW_SECTIONS_NOTE } from "../calc/business-cashflow";
import { yen } from "../calc/format";
import type { PropertyKindDef } from "../constants";
import type { RateTableRow } from "../rate-tables";
import type { DealView } from "../view";
import {
  BUSINESS_VARIANT_LABELS, COMPARABLE_KIND_LABELS, REPAYMENT_LABELS, type BusinessInputs,
} from "../business-schema";
import { businessPlanSections, type BusinessSectionKey, type SectionMatrix } from "../business-sections";
import { html, type SafeHtml } from "./html";
import { companyBlock, documentHtml } from "./layout";

export interface BusinessPlanDocInput {
  deal: DealView;
  inputs: BusinessInputs;
  calc: BusinessPlanCalc;
  sections: BusinessSectionKey[];
  kindLabel: string | null;
  company: CompanyProfile;
  /** 作成日(日本時間の YYYY-MM-DD)。 */
  issuedOn: string;
  logo?: string | null;
  /** 取引の担当者の名前(社内のユーザー名)。無ければ出さない。 */
  assigneeName?: string | null;
}

const DASH = "—";
const money = (n: number | null) => (n === null ? DASH : `${yen(n)}円`);
const percent = (bp: number | null) => (bp === null ? DASH : `${(bp / 100).toFixed(2)}%`);
const dateJa = (ymd: string) => `${Number(ymd.slice(0, 4))}年${Number(ymd.slice(5, 7))}月${Number(ymd.slice(8, 10))}日`;
const area = (n: number | null) => (n === null ? DASH : `${n}㎡`);

const row = (label: string, value: string, total = false) =>
  html`<tr${total ? html` class="total"` : null}><th style="width:60%">${label}</th><td class="num">${value}</td></tr>`;
/** 空欄の行は出さない。 */
const lineRows = (lines: BusinessLine[]) => lines.filter((l) => l.amount !== null).map((l) => row(l.label, money(l.amount)));

function overview(i: BusinessPlanDocInput): SafeHtml {
  const s = i.deal.propertySnapshot;
  const unit = i.calc.kindBase === "unit";
  const built = s.builtYear ? `${s.builtYear}年${s.builtMonth ? `${s.builtMonth}月` : ""}` : DASH;
  return html`<h2>物件概要</h2><table>
<tr><th style="width:30%">物件名</th><td>${[s.buildingName, s.roomNo].filter(Boolean).join(" ") || DASH}</td></tr>
<tr><th>所在</th><td>${s.address ?? DASH}</td></tr>
<tr><th>種別</th><td>${i.kindLabel ?? DASH}</td></tr>
<tr><th>${unit ? "専有面積" : "土地面積"}</th><td>${area(unit ? s.floorArea : s.landArea)}</td></tr>
${!unit && s.floorArea !== null ? html`<tr><th>延床面積</th><td>${area(s.floorArea)}</td></tr>` : null}
<tr><th>築年</th><td>${built}</td></tr>
<tr><th>交通</th><td>${s.access ?? DASH}</td></tr>
<tr><th>坪単価(仕入)</th><td>${money(i.calc.profit.purchaseTsuboPrice)}</td></tr>
</table>`;
}

const SECTION_HTML: Record<BusinessSectionKey, (i: BusinessPlanDocInput) => SafeHtml> = {
  overview,
  purchase: ({ calc: c }) => html`<h2>仕入</h2><table>
${row("仕入価格(税込)", money(c.purchase.priceIncl))}
${row("うち建物消費税", money(c.purchase.buildingTax))}
${row("仕入価格(税抜)", money(c.purchase.priceExcl))}
</table>`,
  acquisition: ({ calc: c }) => html`<h2>取得経費</h2><table>${lineRows(c.acquisition.lines)}${row("取得経費の合計", money(c.acquisition.total), true)}</table>`,
  renovation: ({ calc: c }) => html`<h2>改装・工事</h2><table>${lineRows(c.renovation.lines)}${row("改装・工事の合計", money(c.renovation.total), true)}</table>`,
  holding: ({ calc: c, inputs }) => html`<h2>保有コスト</h2><table>
${row("事業期間", c.holding.days === null ? DASH : `${c.holding.days}日`)}
${row(`借入金利息(年${(inputs.loanRateBp / 100).toFixed(2)}%)`, money(c.holding.interest))}
${row("固都税", money(c.holding.propertyTax))}
${c.holding.management ? row("管理費・修繕積立金など", money(c.holding.management)) : null}
${c.holding.loanFee !== null ? row("借入の手数料", money(c.holding.loanFee)) : null}
${row("保有コストの合計", money(c.holding.total), true)}
</table>`,
  sale: ({ calc: c }) => html`<h2>販売</h2><table>
${row("売却価格(税込)", money(c.sale.priceIncl))}
${row("うち建物消費税", money(c.sale.buildingTax))}
${row("売却価格(税抜)", money(c.sale.priceExcl))}
${lineRows(c.sale.lines)}
${row("販売の費用の合計", money(c.sale.total), true)}
</table>`,
  profit: ({ calc: c }) => html`<h2>収支</h2><table>
${row("売上", money(c.profit.revenue))}
${row("経費合計", money(c.profit.costTotal))}
${row("粗利", money(c.profit.gross), true)}
${row("利益率", percent(c.profit.marginBp), true)}
${row("損益分岐の販売価格", money(c.profit.breakEven))}
${row("坪単価(仕入)", money(c.profit.purchaseTsuboPrice))}
${row("坪単価(販売)", money(c.profit.saleTsuboPrice))}
${row("自己資金(経費合計−借入額)", money(c.ownFundsReturn.derivedOwnFunds))}
${c.ownFundsReturn.manual ? row("自己資金(入れた額)", money(c.ownFundsReturn.ownFundsUsed)) : null}
${row("自己資金に対する利益の割合", percent(c.ownFundsReturn.returnBp))}
${row("年あたりにした割合", percent(c.ownFundsReturn.annualReturnBp))}
</table>
<ul class="notes"><li>損益分岐の販売価格は、販売の費用を今の売却価格のときの額で計算しています。</li>
<li>${OWN_FUNDS_NOTE}</li></ul>`,
  financing: ({ calc: c }) => html`<h2>資金計画</h2><table>
${row("自己資金", money(c.financing.ownFunds))}
${row("借入額", money(c.financing.loanAmount))}
${row("借入期間", c.financing.loanMonths === null ? DASH : `${c.financing.loanMonths}か月`)}
${row("返済方法", REPAYMENT_LABELS[c.financing.repayment])}
</table>`,
  oc: ({ calc: c }) => {
    const o = c.oc;
    if (!o) return html``;
    return html`<h2>OC収支</h2><table>
${row("年間の賃料収入", money(o.annualIncome))}
${row("表面利回り", percent(o.grossYieldBp))}
${row("年間の運営費", money(o.annualExpenses))}
${row("NOI", money(o.noi))}
${row("NET利回り", percent(o.netYieldBp))}
${row("入居者の状況", `${o.rooms}室中 ${o.occupied}室入居${o.arrearsRooms ? `・滞納 ${o.arrearsRooms}室(${yen(o.arrearsAmount)}円)` : ""}`)}
</table>`;
  },
  evidence: ({ inputs }) => html`<h2>販売価格の根拠</h2>${inputs.comparables.length ? html`<table>
<tr><th>区分</th><th>物件</th><th class="num">面積</th><th class="num">価格</th><th>時期</th><th>メモ</th></tr>
${inputs.comparables.map((r) => html`<tr><td>${COMPARABLE_KIND_LABELS[r.kind]}</td><td>${r.name ?? DASH}</td><td class="num">${area(r.area)}</td><td class="num">${money(r.price)}</td><td>${r.period ?? DASH}</td><td>${r.note ?? ""}</td></tr>`)}
</table>` : html`<p>${DASH}</p>`}`,
};

const ymJa = (ym: string) => `${Number(ym.slice(0, 4))}年${Number(ym.slice(5, 7))}月`;

/**
 * 月ごとの資金繰り(ひな形の「月ごとの資金繰り」と同じ行)。A4 縦に入るよう、月を行・項目を列にした表で2ページ目に出す。
 * 列の幅は固定して本文の幅に収める(CASH_FLOW_CSS。成り行きの幅だと右端の「累計」が紙の外に切れた・2027-01-02 実機確認)。
 * 決済日・販売予定日が無ければ、表の代わりに短い案内を出す。
 */
function cashFlowHtml(c: BusinessPlanCalc): SafeHtml {
  const cf = c.cashFlow;
  if (!cf) return html`<h2>月ごとの資金繰り</h2><p class="remarks">${c.cashFlowOffBySections ? CASH_FLOW_SECTIONS_NOTE : CASH_FLOW_MISSING_NOTE}</p>`;
  const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return html`<div style="break-before:page;page-break-before:always"></div>
<h2>月ごとの資金繰り</h2>
<table class="cashflow">
<tr><th>月</th>${CASH_FLOW_ROWS.map((r) => html`<th class="num">${r.label}</th>`)}<th class="num">その月の出入り</th><th class="num">累計</th></tr>
${cf.months.map((m, k) => html`<tr><th>${m.index}か月目<br>(${ymJa(m.ym)})</th>${CASH_FLOW_ROWS.map((r) => html`<td class="num">${yen(cf.rows[r.key][k])}</td>`)}<td class="num">${yen(cf.net[k])}</td><td class="num">${yen(cf.cumulative[k])}</td></tr>`)}
<tr class="total"><th>合計</th>${CASH_FLOW_ROWS.map((r) => html`<td class="num">${yen(total(cf.rows[r.key]))}</td>`)}<td class="num">${yen(total(cf.net))}</td><td class="num"></td></tr>
</table>
<ul class="notes">
<li>単位は円。入金は+、出金は−です。購入は1か月目、改修の費用は${cf.renovationRange.start === cf.renovationRange.end ? `${cf.renovationRange.start}か月目` : `${cf.renovationRange.start}〜${cf.renovationRange.end}か月目に割って`}、持っている間の費用は全部の月に割って入れ、売却の入金・販売の費用・借入の返済は最後の月(${cf.monthCount}か月目)に入れています。割った端数は、割った最後の月に足しています。</li>
<li>取得の費用には購入価格を含みます。</li>
${cf.overflow ? html`<li>${CASH_FLOW_OVERFLOW_NOTE}</li>` : null}
</ul>`;
}

/**
 * この書類だけの CSS(固定の文字だけ)。
 * - 会社欄は頭の「作成日」の下(本文の最後に置くと、会社欄だけが次のページに落ちることがあった・2027-01-02 発注者「頭の作成日の下へ」)。
 *   承認欄は会社欄の左に並べる(縦に積むと頭が高くなり、本文が1行あふれて余計なページができる)。
 * - 資金繰りの表は列の幅を固定(月の列 17mm・残りは等分)。見出しは折り返し、数字は 7pt で1行に収める。月は「nか月目」と年月の2行。
 */
const BUSINESS_PLAN_CSS = `
.meta { align-items: flex-start; }
.meta .company { margin-top: 1mm; }
.meta > div:first-child { flex: none; white-space: nowrap; }
.meta .approvals { flex: none; margin-right: 6mm; }
.cashflow { table-layout: fixed; font-size: 7pt; }
.cashflow th { white-space: normal; overflow-wrap: anywhere; }
.cashflow th, .cashflow td { padding: 1mm 0.6mm; }
.cashflow th:first-child { width: 17mm; white-space: nowrap; }
`;

/** 承認欄(社内用だけ)。押印のため空欄の枠。 */
const approvals = () => html`<table class="approvals" style="width:auto;margin-left:auto">
<tr><th>担当</th><th>上長</th><th>決裁者</th></tr>
<tr><td style="width:22mm;height:18mm"></td><td style="width:22mm"></td><td style="width:22mm"></td></tr>
</table>`;

/** 事業計画書(依頼書 4.2)の HTML。画面のプレビューと PDF で同じものを使う。 */
export function renderBusinessPlanHtml(i: BusinessPlanDocInput): string {
  const internal = i.inputs.variant === "internal";
  const title = `事業計画書(${BUSINESS_VARIANT_LABELS[i.inputs.variant]})`;
  return documentHtml({
    title,
    css: BUSINESS_PLAN_CSS,
    body: html`
<h1>${title}</h1>
<div class="meta">
<div>取引番号 ${i.deal.dealNo}${i.assigneeName ? html`<br>担当 ${i.assigneeName}` : null}</div>
${internal ? approvals() : null}
<div class="right">作成日 ${dateJa(i.issuedOn)}${companyBlock(i.company, i.logo)}</div>
</div>
${i.sections.map((s) => SECTION_HTML[s](i))}
${internal && i.inputs.memo ? html`<h2>社内メモ</h2><p class="remarks">${i.inputs.memo}</p>` : null}
${cashFlowHtml(i.calc)}`,
  });
}

/** 取引・税率の表・設定・入力から、事業計画書の計算・出すセクション・HTML をまとめて作る(プレビュー・PDF・Excel で共通)。 */
export function buildBusinessPlan(a: {
  deal: DealView; rateRows: RateTableRow[]; kinds: PropertyKindDef[]; matrix: SectionMatrix; inputs: BusinessInputs;
  company: CompanyProfile; today: string; logo: string | null;
  /** 取引の担当者の名前(書類の頭に「担当」として出す)。 */
  assigneeName?: string | null;
}): { calc: BusinessPlanCalc; sections: BusinessSectionKey[]; html: string } {
  const sections = businessPlanSections(a.deal.propertyKind, a.kinds, a.deal.hasOc, a.inputs.variant, a.matrix);
  const calc = businessPlanCalc(a.deal, computeDealCalc(a.deal, a.rateRows, a.kinds, a.today), a.inputs, a.rateRows, sections);
  const kindLabel = a.kinds.find((k) => k.key === a.deal.propertyKind)?.label ?? null;
  return {
    calc, sections,
    html: renderBusinessPlanHtml({
      deal: a.deal, inputs: a.inputs, calc, sections, kindLabel, company: a.company, issuedOn: a.today, logo: a.logo,
      assigneeName: a.assigneeName ?? null,
    }),
  };
}
