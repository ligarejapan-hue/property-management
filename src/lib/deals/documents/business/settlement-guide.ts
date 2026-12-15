import { z } from "zod";
import { text, yenInt } from "../../schema-parts";
import { html } from "../html";
import { companyBlock, documentHtml } from "../layout";
import { BROKERAGE_PAYEE_UNDECIDED, balancePayeeText, brokeragePayeeText, isOtherKey, paymentRows, sellerReceiveText } from "../../payments";
import { brokerageDueOf, type BrokerageSide } from "../../brokerage-paid";
import { BELONGINGS_LINES_MAX, SELLER_COST_ROWS_MAX, lineCount } from "./settlement-guide-limits";
import { DASH, addresseeOf, bankAccountText, dateJa, dateTimeJa, money, namesOf, partiesOf, propertyLabel, type BusinessDocContext, type ValueRow } from "./common";

/**
 * 1ページに収める(2026-12-15 発注者「残金決済の案内は１ページにまとめて」「2ページにはしない」)。
 * この2種類(買主様・売主様)だけに効く class `sg`(layout.ts の共通の値は変えない)。本文 9.5pt・振込先と持ち物 9pt・注記は共通の 8.5pt。
 * tight=入らないときの1段だけ詰めた形(本文も 9pt・9pt 未満にはしない)。それでも入らなければ発行しない(発行の道)。
 */
const SG_CSS = `
.sg { font-size: 9.5pt; line-height: 1.4; }
.sg h1 { margin-bottom: 2.5mm; }
.sg .meta { margin-bottom: 2mm; }
.sg > p { margin: 1.5mm 0; }
.sg h2 { font-size: 10.5pt; margin: 3mm 0 1mm; }
.sg th, .sg td { padding: 0.7mm 2mm; }
.sg .notes { margin-top: 1mm; }
.sg .remarks { margin: 1mm 0; font-size: 9pt; }
.sg .cols { display: flex; gap: 5mm; align-items: flex-start; }
.sg .cols > div { flex: 1 1 0; min-width: 0; }
.sg .company { margin-top: 4mm; line-height: 1.45; }
.sg td.payee { white-space: pre-wrap; }
.sg ul.items { margin: 1mm 0; padding: 0; list-style: none; columns: 2; column-gap: 5mm; font-size: 9pt; }
.sg ul.items.one { columns: 1; }
.sg ul.items li { break-inside: avoid; padding-left: 1em; text-indent: -1em; }
.sg ul.items li::before { content: "・"; }
.sg.tight { font-size: 9pt; line-height: 1.35; }
.sg.tight h2 { font-size: 10pt; margin: 2mm 0 0.8mm; }
.sg.tight th, .sg.tight td { padding: 0.5mm 1.5mm; }
.sg.tight .company { margin-top: 3mm; }
`;

export { BELONGINGS_LINES_MAX, SELLER_COST_ROWS_MAX };
const linesOf = (s: string | null | undefined) => (s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
const belongingsSchema = text(500).refine((v) => lineCount(v) <= BELONGINGS_LINES_MAX, `お持ちいただくものは${BELONGINGS_LINES_MAX}行までにしてください(1ページに収めるため)`);

/** 発行のときに選ぶもの(計画の読み替え 2・7)。 */
export const settlementGuideOptionsSchema = z.object({
  payee: text(300), belongings: belongingsSchema,
  /** 司法書士へ払う登記費用(初期値は取引の費用・空なら「司法書士よりご案内」)。前の版の控えには無い=省略可。 */
  registrationFee: yenInt.nullable().optional(),
  /** 仲介手数料のお支払い先(初期値は「お金の受け渡し」の仲介手数料の行・2026-12-15)。前の版の控えには無い=省略可(そのときは初期値)。 */
  brokeragePayee: text(300).optional(),
}).strict();
export type SettlementGuideOptions = z.output<typeof settlementGuideOptionsSchema>;

/** 持ち物の初期値(どの会社でも使える一般的なもの)。 */
export const DEFAULT_BELONGINGS = ["ご本人確認書類(運転免許証など)", "ご印鑑(登記にお使いのもの)", "住民票(登記に必要な場合)", "通帳・お届け印(お振込みの場合)"].join("\n");

/** 決済日時と決済場所を1行に並べた頭の表(物件は1行のまま)。 */
function headOf(c: BusinessDocContext) {
  const d = c.deal;
  return html`<table><tr><th style="width:16%">物件</th><td colspan="3">${propertyLabel(d)}</td></tr>
<tr><th style="width:16%">決済日時</th><td style="width:30%">${dateTimeJa(d.settlementAt)}</td><th style="width:16%">決済場所</th><td>${d.settlementPlace ?? DASH}</td></tr></table>`;
}

/** 持ち物を「・」付きの箇条に(one=1列)。空なら何も出さない。 */
function belongingsList(s: string | null, one: boolean) {
  const xs = linesOf(s);
  return xs.length ? html`<ul class="items${one ? " one" : ""}">${xs.map((x) => html`<li>${x}</li>`)}</ul>` : null;
}

/** 仲介手数料のお支払い先: 控えに無い(前の版)なら初期値・空にしたなら「当日までにご案内」。 */
function brokeragePayeeOf(c: BusinessDocContext, o: { brokeragePayee?: string | null }, side: BrokerageSide): string {
  if (o.brokeragePayee === undefined) return defaultBrokeragePayee(c, side) ?? BROKERAGE_PAYEE_UNDECIDED;
  return o.brokeragePayee ?? BROKERAGE_PAYEE_UNDECIDED;
}

/** 仲介手数料のお支払い先の初期値。当社がこの相手から受け取らないなら null(欄を出さない)。 */
export function defaultBrokeragePayee(c: BusinessDocContext, side: BrokerageSide): string | null {
  return brokeragePayeeText(c.deal, c.calc, c.settings.bankAccount, side);
}

/** 1つの書類の HTML(普通の形と、1段だけ詰めた形)。 */
function pages(title: string, body: (tight: boolean) => ReturnType<typeof html>) {
  const one = (tight: boolean) => documentHtml({ title, font: "mincho", css: SG_CSS, body: html`<div class="sg${tight ? " tight" : ""}">${body(tight)}</div>` });
  return { html: one(false), compactHtml: one(true) };
}

/**
 * ご案内の初めの「売買代金」の表(2026-11-14 発注者「初めに売買価格と支払い済みの金額を出してほしい」)。
 * 残代金は決済の計算と同じ値(手付金が無い取引は 0 円=残代金は売買価格)。
 */
function priceTable(c: BusinessDocContext, paidLabel: string) {
  const d = c.deal;
  return html`<h2>売買代金</h2>
<table>
<tr><th style="width:58%">売買価格</th><td class="num">${money(d.price)}</td></tr>
<tr><th>${paidLabel}</th><td class="num">${money(d.deposit ?? 0)}</td></tr>
<tr class="total"><th>残代金(売買価格−手付金)</th><td class="num">${money(c.calc.settlement.remaining)}</td></tr>
</table>`;
}
const PAID_BY_BUYER = "手付金(お支払い済み)";
const RECEIVED_BY_SELLER = "手付金(お受け取り済み)";

/**
 * 振込先の初期値: 取引の「お金の受け渡し」で残金の払い方が決まっていればそれ(src/lib/deals/payments.ts・2026-11-16)。
 * 未定なら今までどおり、売主が自社なら取引の設定の口座、それ以外は空(計画の読み替え 7)。
 */
export function defaultPayee(c: BusinessDocContext): string | null {
  return balancePayeeText(c.deal, c.calc, c.settings.bankAccount)
    ?? (partiesOf(c.deal, "seller").some((p) => p.isSelf) ? bankAccountText(c) : null);
}

/** お受け取りの口座の初期値(売主様): 取引の「お金の受け渡し」の残金の口座。未定なら空。 */
export function defaultReceiveTo(c: BusinessDocContext): string | null {
  return sellerReceiveText(c.deal, c.calc, c.settings.bankAccount);
}

/**
 * 残金決済のご案内(依頼書 4.3)。宛先は買主。金種明細は精算書と同じ「残代金+精算金−敷金承継=決済時のお支払額」(計画の読み替え 7)。
 * 登記費用は司法書士へ払うので「決済時のお支払額」には入れず、別の表で出す。
 * 仲介手数料(当社が買主から受け取る取引だけ・2026-12-15): 税込の総額・契約時に受け取った額・当日お支払いいただく額とお支払い先。
 * 「当日ご用意いただく金額の合計」=決済時のお支払額+登記費用+仲介手数料の当日分(出せる額だけ足し、名前に足したものを書く)。
 */
export function buildSettlementGuide(c: BusinessDocContext, o: SettlementGuideOptions): { html: string; compactHtml: string; rows: ValueRow[] } {
  const s = c.calc.settlement;
  const d = c.deal;
  const buyer = addresseeOf(partiesOf(d, "buyer"));
  const netSigned = s.net.direction === "sellerToBuyer" ? -s.net.amount : s.net.amount;
  const fee = o.registrationFee ?? null;
  const brokerage = brokerageDueOf(d, c.calc, "buyer");
  const brokeragePayee = brokerage ? brokeragePayeeOf(c, o, "buyer") : null;
  const adds: [string, number][] = [
    ...(fee === null ? [] : [["登記費用", fee] as [string, number]]),
    ...(brokerage?.due == null ? [] : [["仲介手数料の当日分", brokerage.due] as [string, number]]),
  ];
  const prepare = s.paymentAtSettlement === null || !adds.length ? null : adds.reduce((a, [, v]) => a + v, s.paymentAtSettlement);
  const prepareLabel = `当日ご用意いただく金額の合計(決済時のお支払額+${adds.map(([k]) => k).join("+")})`;
  const title = "残金決済のご案内";
  const scrivenerTable = html`<h2>司法書士へお支払いいただく費用</h2>
<table>
<tr><th style="width:58%">登記費用(所有権の移転など)</th><td class="num">${fee === null ? "司法書士よりご案内いたします" : money(fee)}</td></tr>
</table>
<ul class="notes"><li>登記費用は、当日に司法書士へお支払いください。「決済時のお支払額」には含んでいません。</li></ul>`;
  const brokerageTable = brokerage ? html`<h2>仲介手数料のお支払い</h2>
<table>
<tr><th style="width:58%">仲介手数料(税込)</th><td class="num">${money(brokerage.total)}</td></tr>
${brokerage.paid ? html`<tr><th>お支払い済み(契約時)</th><td class="num">${money(-brokerage.paid)}</td></tr>
<tr class="total"><th>当日お支払いいただく額</th><td class="num">${money(brokerage.due)}</td></tr>` : null}
</table>
<table style="margin-top:1mm"><tr><th style="width:30%">お支払い先</th><td class="payee">${brokeragePayee}</td></tr></table>
<ul class="notes"><li>当社へのお支払いです。「決済時のお支払額」には含んでいません。</li></ul>` : null;
  const body = () => html`
<h1>${title}</h1>
<div class="meta"><div class="customer">${buyer}</div><div class="right">${dateJa(c.today)}</div></div>
<p>このたびはお取引をいただき、ありがとうございます。残金のお支払い(決済)について、次のとおりご案内いたします。</p>
${headOf(c)}
<div class="cols"><div>${priceTable(c, PAID_BY_BUYER)}</div><div>
<h2>当日お支払いいただく金額</h2>
<table>
<tr><th style="width:58%">残代金</th><td class="num">${money(s.remaining)}</td></tr>
<tr><th>精算金(${s.net.direction === "sellerToBuyer" ? "売主からお受け取り" : "固都税・管理費など"})</th><td class="num">${money(netSigned)}</td></tr>
${s.depositOffset ? html`<tr><th>預り敷金の承継(相殺)</th><td class="num">${money(-s.depositOffset)}</td></tr>` : null}
<tr class="total"><th>決済時のお支払額</th><td class="num">${money(s.paymentAtSettlement)}</td></tr>
</table>
<ul class="notes"><li>精算金の内訳は「精算書」のとおりです。</li></ul></div></div>
${brokerageTable ? html`<div class="cols"><div>${scrivenerTable}</div><div>${brokerageTable}</div></div>` : scrivenerTable}
${prepare === null ? null : html`<table style="margin-top:2mm"><tr class="total"><th style="width:70%">${prepareLabel}</th><td class="num">${money(prepare)}</td></tr></table>`}
<div class="cols"><div>
<h2>お振込先(決済時のお支払額)</h2>
<p class="remarks">${o.payee ?? "(当日までにご案内いたします)"}</p></div><div>
<h2>お持ちいただくもの</h2>
${belongingsList(o.belongings, true)}</div></div>
${companyBlock(c.company, c.logo, { joinContact: true })}`;
  return {
    ...pages(title, body),
    rows: [
      { label: "宛先", value: namesOf(partiesOf(d, "buyer")) }, { label: "物件", value: propertyLabel(d) }, { label: "決済日時", value: dateTimeJa(d.settlementAt) },
      { label: "決済場所", value: d.settlementPlace }, { label: "売買価格", value: d.price }, { label: PAID_BY_BUYER, value: d.deposit ?? 0 }, { label: "残代金", value: s.remaining }, { label: "精算金", value: netSigned },
      { label: "預り敷金の承継(相殺)", value: s.depositOffset ? -s.depositOffset : null }, { label: "決済時のお支払額", value: s.paymentAtSettlement },
      { label: "登記費用(司法書士へ)", value: fee },
      ...(brokerage ? [
        { label: "仲介手数料(税込)", value: brokerage.total },
        ...(brokerage.paid ? [{ label: "仲介手数料のお支払い済み(契約時)", value: brokerage.paid }, { label: "仲介手数料の当日分", value: brokerage.due }] : []),
        { label: "仲介手数料のお支払い先", value: brokeragePayee },
      ] : []),
      ...(prepare === null ? [] : [{ label: "当日ご用意いただく金額の合計", value: prepare }]),
      { label: "お振込先", value: o.payee }, { label: "お持ちいただくもの", value: o.belongings },
    ],
  };
}

// ---- 売主様あて(依頼書 4.3 の「残代金+精算金−諸費用」・10-25 発注者の決定)----

// 諸費用の行の上限=1ページに入る数(2026-12-15 発注者「2ページにはしない」。前は30)。初めの値がこれより多い取引は、小窓でまとめるよう知らせる。
const sellerCostSchema = z.object({ label: z.string().trim().min(1, "諸費用の項目名が空の行があります").max(50), amount: yenInt }).strict();
export const sellerGuideOptionsSchema = z.object({
  /** お受取額から差し引く諸費用(初期値は取引の費用・発行のときに直す)。 */
  costs: z.array(sellerCostSchema).max(SELLER_COST_ROWS_MAX, `諸費用は${SELLER_COST_ROWS_MAX}行までにしてください(1ページに収めるため)`),
  /** お受け取りの口座(空なら「当日までにお知らせください」)。 */
  receiveTo: text(300),
  belongings: belongingsSchema,
  /** 抵当権などの抹消のご案内を入れるか(初期値は謄本の担保・取引の抹消費用から)。前の版の控えには無い=省略可。 */
  cancellationNotice: z.boolean().optional(),
  /** 仲介手数料のお支払い先(初期値は「お金の受け渡し」の仲介手数料の行・2026-12-15)。前の版の控えには無い=省略可(そのときは初期値)。 */
  brokeragePayee: text(300).optional(),
}).strict();
export type SellerGuideOptions = z.output<typeof sellerGuideOptionsSchema>;

export const DEFAULT_SELLER_BELONGINGS = [
  "ご本人確認書類(運転免許証など)", "ご実印・印鑑証明書", "登記識別情報(権利証)", "物件の鍵", "お受け取りの口座の通帳(お振込みの場合)",
].join("\n");
const CANCELLATION_BELONGING = "抵当権などの抹消に必要な書類(金融機関からお受け取りのもの)";

/**
 * 抹消のご案内を入れるかの初期値: 謄本(全部事項)に担保が残っている、または取引の費用に抹消費用が入っている。
 * 謄本が無い・読めないときは件数 0 で来る=取引の抹消費用だけで決まる(発行のときにチェックで直せる)。
 */
export function defaultCancellationNotice(c: BusinessDocContext): boolean {
  return (c.registry?.activeRights ?? 0) > 0 || !!c.deal.costs.cancellationFee;
}

/** お持ちいただくものの初期値(売主)。抹消があるときは、権利証の次に抹消の書類を足す。 */
export function defaultSellerBelongings(c: BusinessDocContext): string {
  if (!defaultCancellationNotice(c)) return DEFAULT_SELLER_BELONGINGS;
  const lines = DEFAULT_SELLER_BELONGINGS.split("\n");
  lines.splice(3, 0, CANCELLATION_BELONGING);
  return lines.join("\n");
}

const BROKERAGE_REST_LABEL = "仲介手数料(税込・残り)";

/**
 * 諸費用の初期値: 仲介手数料(売主側・両手の仲介だけ)と、取引の費用の抹消費用・測量費と、
 * 費用のその他の行のうち「お金の受け渡し」で払う人を「売主」にした行(2026-11-19 発注者「業務委託費が売主の案内に入るのはおかしい」。
 * 未定・当社などの行は入れない。同じ名前の行は1行にまとめた額)。登記費用(移転など)は買主の費用なので入れない。
 */
export function defaultSellerCosts(c: BusinessDocContext): { label: string; amount: number }[] {
  const d = c.deal;
  const rows: { label: string; amount: number }[] = [];
  // 契約時に受け取った分があれば、残りの額(2026-12-15 発注者)。
  const brokerage = brokerageDueOf(d, c.calc, "seller");
  if (brokerage?.due != null) rows.push({ label: brokerage.paid ? BROKERAGE_REST_LABEL : "仲介手数料(税込)", amount: brokerage.due });
  if (d.costs.cancellationFee) rows.push({ label: "抵当権などの抹消費用", amount: d.costs.cancellationFee });
  if (d.costs.surveyFee) rows.push({ label: "測量費", amount: d.costs.surveyFee });
  for (const r of paymentRows(d, c.calc)) {
    if (isOtherKey(r.key) && r.parties?.from.kind === "seller" && r.amount !== null) rows.push({ label: r.label, amount: r.amount });
  }
  return rows;
}

/** 残金決済のご案内(売主様)。残代金+精算金(−敷金承継)−諸費用=当日のお受取額。 */
export function buildSellerSettlementGuide(c: BusinessDocContext, o: SellerGuideOptions): { html: string; compactHtml: string; rows: ValueRow[] } {
  const s = c.calc.settlement;
  const d = c.deal;
  const seller = addresseeOf(partiesOf(d, "seller"));
  const netSigned = s.net.direction === "sellerToBuyer" ? -s.net.amount : s.net.amount;
  const costTotal = o.costs.reduce((a, r) => a + r.amount, 0);
  const receive = s.paymentAtSettlement === null ? null : s.paymentAtSettlement - costTotal;
  // 抹消のご案内: 諸費用に抹消の行があれば金額はそこ、無ければ司法書士から(お受取額には入っていないと書く)。
  const notice = o.cancellationNotice === true;
  const feeListed = o.costs.some((r) => r.label.includes("抹消"));
  // 仲介手数料(当社が売主から受け取る取引だけ): お支払い先と、契約時に受け取った分の注記(諸費用に残りの行があるとき)。
  const brokerage = brokerageDueOf(d, c.calc, "seller");
  const brokeragePayee = brokerage ? brokeragePayeeOf(c, o, "seller") : null;
  const restNote = brokerage?.paid && o.costs.some((r) => r.label === BROKERAGE_REST_LABEL)
    ? `仲介手数料 ${money(brokerage.total)}のうち、契約時にお受け取り済みの ${money(brokerage.paid)}を除いた額です。` : null;
  const title = "残金決済のご案内";
  const body = () => html`
<h1>${title}</h1>
<div class="meta"><div class="customer">${seller}</div><div class="right">${dateJa(c.today)}</div></div>
<p>このたびはお取引をいただき、ありがとうございます。残代金のお受け取り(決済)について、次のとおりご案内いたします。</p>
${headOf(c)}
<div class="cols"><div>${priceTable(c, RECEIVED_BY_SELLER)}</div><div>
<h2>当日お受け取りいただく金額</h2>
<table>
<tr><th style="width:58%">残代金</th><td class="num">${money(s.remaining)}</td></tr>
<tr><th>精算金(${s.net.direction === "sellerToBuyer" ? "買主へお支払い" : "固都税・管理費など"})</th><td class="num">${money(netSigned)}</td></tr>
${s.depositOffset ? html`<tr><th>預り敷金の承継(相殺)</th><td class="num">${money(-s.depositOffset)}</td></tr>` : null}
<tr><th>諸費用(下の内訳)</th><td class="num">${money(-costTotal)}</td></tr>
<tr class="total"><th>当日のお受取額</th><td class="num">${money(receive)}</td></tr>
</table></div></div>
<div class="cols"><div>
${o.costs.length ? html`<h2>諸費用の内訳</h2>
<table>${o.costs.map((r) => html`<tr><th style="width:58%">${r.label}</th><td class="num">${money(r.amount)}</td></tr>`)}
<tr class="total"><th>合計</th><td class="num">${money(costTotal)}</td></tr></table>` : null}
${brokeragePayee === null ? null : html`<table style="margin-top:1.5mm"><tr><th style="width:34%">仲介手数料の<br>お支払い先</th><td class="payee">${brokeragePayee}</td></tr></table>`}
<ul class="notes">${restNote ? html`<li>${restNote}</li>` : null}<li>精算金の内訳は「精算書」のとおりです。</li><li>諸費用は、お受け取りの代金から差し引いてお支払いいただく想定の金額です。</li></ul></div><div>
${notice ? html`<h2>抵当権などの抹消について</h2>
<ul class="notes"><li>物件に付いている抵当権などは、決済と同時に抹消の登記を行います。抹消費用は、司法書士へお支払いいただきます。</li>
<li>${feeListed ? "抹消費用の金額は、左の「諸費用の内訳」のとおりです。" : "抹消費用の金額は、司法書士よりご案内いたします。「当日のお受取額」には含んでいません。"}</li>
<li>お借入れの残りがある場合は、金融機関へ、決済日に完済する旨をあらかじめお申し出ください。</li></ul>` : null}
<h2>お受け取りの口座</h2>
<p class="remarks">${o.receiveTo ?? "(当日までにお知らせください)"}</p></div></div>
<h2>お持ちいただくもの</h2>
${belongingsList(o.belongings, false)}
${companyBlock(c.company, c.logo, { joinContact: true })}`;
  return {
    ...pages(title, body),
    rows: [
      { label: "宛先", value: namesOf(partiesOf(d, "seller")) }, { label: "物件", value: propertyLabel(d) }, { label: "決済日時", value: dateTimeJa(d.settlementAt) },
      { label: "決済場所", value: d.settlementPlace }, { label: "売買価格", value: d.price }, { label: RECEIVED_BY_SELLER, value: d.deposit ?? 0 }, { label: "残代金", value: s.remaining }, { label: "精算金", value: netSigned },
      { label: "預り敷金の承継(相殺)", value: s.depositOffset ? -s.depositOffset : null },
      { label: "諸費用", heading: true }, ...o.costs.map((r) => ({ label: r.label, value: r.amount })),
      { label: "諸費用の合計", value: costTotal }, { label: "当日のお受取額", value: receive },
      ...(brokerage ? [
        ...(brokerage.paid ? [{ label: "仲介手数料(税込)", value: brokerage.total }, { label: "仲介手数料のお受け取り済み(契約時)", value: brokerage.paid }] : []),
        { label: "仲介手数料のお支払い先", value: brokeragePayee },
      ] : []),
      ...(notice ? [{ label: "抵当権などの抹消のご案内", value: feeListed ? "あり(金額は諸費用の内訳)" : "あり(金額は司法書士よりご案内)" }] : []),
      { label: "お受け取りの口座", value: o.receiveTo }, { label: "お持ちいただくもの", value: o.belongings },
    ],
  };
}
