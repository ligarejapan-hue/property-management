import { yen } from "../../calc/format";
import type { SettlementRow } from "../../calc/settlement";
import { settlementRooms, type SettlementRoom } from "../../calc/settlement-rooms";
import { html, type SafeHtml } from "../html";
import { companyBlock, documentHtml } from "../layout";
import { honorNamesOf, dateJa, dateTimeJa, headTable, money, partiesOf, propertyLabel, type BusinessDocContext, type ValueRow } from "./common";

const cell = (n: number) => (n ? `${yen(n)}円` : "");
/** 計算式の欄。手で直した行は、元の計算式を金額の根拠に見せない(@codex)。 */
const formulaOf = (r: SettlementRow) => (r.overridden ? `手で直した金額${r.formula ? `(元の計算: ${r.formula})` : ""}` : r.formula);
const labelOf = (r: SettlementRow) => (r.overridden ? `${r.label}・手で直した金額` : r.label);

/** 精算の行(当てはまらない行は段2の計算が出さない=管理費は区分だけ・賃料と敷金は OC だけ)。敷金の承継は合計に入らないので別に出す。 */
const rowsOf = (c: BusinessDocContext): SettlementRow[] => c.calc.settlement.rows;

/** 預り敷金の承継(OC だけ)。合計の行のあとに出す(合計に入らない・最終レビュー)。 */
function depositLine(c: BusinessDocContext, cols: number): SafeHtml | null {
  const d = c.calc.settlement.depositRow;
  return d ? html`<tr><td colspan="${cols}">${d.label}(${d.note ?? ""}・合計には含みません)</td><td class="num">${cell(d.sellerToBuyer)}</td><td class="num"></td></tr>` : null;
}

function head(c: BusinessDocContext): SafeHtml {
  const d = c.deal;
  return headTable([
    ["物件", propertyLabel(d)],
    ["売買価格", money(d.price)],
    ["決済日時", dateTimeJa(d.settlementAt)],
    ["決済場所", d.settlementPlace],
    ["売主", honorNamesOf(partiesOf(d, "seller"))],
    ["買主", honorNamesOf(partiesOf(d, "buyer"))],
  ]);
}

function totals(c: BusinessDocContext, cols: number): SafeHtml {
  const s = c.calc.settlement;
  return html`<tr class="total"><th colspan="${cols}">合計</th><td class="num">${cell(s.totalSellerToBuyer)}</td><td class="num">${cell(s.totalBuyerToSeller)}</td></tr>`;
}

/** 差引の1行と、残代金との関係(設計 §4.4)。 */
function summary(c: BusinessDocContext): SafeHtml {
  const s = c.calc.settlement;
  return html`<p style="font-size:12pt;font-weight:bold;margin:4mm 0 2mm">差引: ${s.netLine}</p>
${s.paymentAtSettlement !== null ? html`<p>残代金 ${money(s.remaining)} ${s.net.direction === "sellerToBuyer" ? "−" : "+"} 精算金 ${money(s.net.amount)}${s.depositOffset ? html` − 敷金の承継 ${money(s.depositOffset)}` : null} = <b>決済時のお支払額 ${money(s.paymentAtSettlement)}</b></p>` : null}
${s.warnings.length ? html`<ul class="notes">${s.warnings.map((w) => html`<li>${w}</li>`)}</ul>` : null}`;
}

/** 計算の過程を入れた1枚の形。 */
function fullTable(c: BusinessDocContext): SafeHtml {
  return html`<table>
<tr><th>項目</th><th>計算期間</th><th>計算式</th><th class="num">売主→買主</th><th class="num">買主→売主</th></tr>
${rowsOf(c).map((r) => html`<tr><td>${r.label}${r.note ? html`(${r.note})` : null}</td><td>${r.period ?? ""}</td><td>${formulaOf(r) ?? ""}</td><td class="num">${cell(r.sellerToBuyer)}</td><td class="num">${cell(r.buyerToSeller)}</td></tr>`)}
${totals(c, 3)}
${depositLine(c, 3)}
</table>`;
}

/**
 * PDF に部屋ごとの内訳を出す部屋の数の上限(これより多いと字を小さくしても1ページに入らない=初めから出さない)。
 * 上限までで入らなかったときは、発行の道が内訳を外した形(htmlWithoutDetails)で作り直す。Excel にはいつも全部入れる。
 */
export const STATEMENT_ROOMS_MAX = 30;

const roomsOf = (c: BusinessDocContext): SettlementRoom[] => (c.deal.hasOc ? settlementRooms(c.deal.leases, c.calc.settlement) : []);

/** 部屋ごとの内訳(OC だけ・賃借人の名前は出さない)。2部屋以上で、上限までのときだけ。 */
function roomsTable(rooms: SettlementRoom[]): SafeHtml | null {
  if (rooms.length < 2 || rooms.length > STATEMENT_ROOMS_MAX) return null;
  const showShare = rooms.every((r) => r.share !== null);
  const total = (f: (r: SettlementRoom) => number) => rooms.reduce((a, r) => a + f(r), 0);
  return html`<h2>部屋ごとの内訳</h2><table>
<tr><th>部屋</th><th class="num">月額(賃料・共益費・駐車場代等)</th>${showShare ? html`<th class="num">賃料等の精算額</th>` : null}<th class="num">預り敷金</th></tr>
${rooms.map((r) => html`<tr><td>${r.room}</td><td class="num">${cell(r.monthly)}</td>${showShare ? html`<td class="num">${cell(r.share ?? 0)}</td>` : null}<td class="num">${cell(r.deposit)}</td></tr>`)}
<tr class="total"><th>合計</th><td class="num">${cell(total((r) => r.monthly))}</td>${showShare ? html`<td class="num">${cell(total((r) => r.share ?? 0))}</td>` : null}<td class="num">${cell(total((r) => r.deposit))}</td></tr>
</table>`;
}

/** Excel の部屋ごとの内訳(部屋の数の上限なし)。 */
function roomRows(rooms: SettlementRoom[]): ValueRow[] {
  if (rooms.length < 2) return [];
  return [
    { label: "部屋ごとの内訳", heading: true },
    ...rooms.flatMap((r) => [
      { label: `${r.room} 月額`, value: r.monthly },
      ...(r.share !== null ? [{ label: `${r.room} 賃料等の精算額`, value: r.share }] : []),
      { label: `${r.room} 預り敷金`, value: r.deposit },
    ]),
  ];
}

/**
 * 精算書(決済で1枚にまとめる・依頼書 4.4)。計算の過程入りの1枚の形だけ。
 * 2ページになるときは、発行の道が字を小さくして作り直し、それでも入らなければ発行しない
 * (2026-12-15 発注者「精算書も必ず1ページ」。前は計算明細を2枚目に回していた)。
 */
export function buildSettlementStatement(c: BusinessDocContext): { html: string; rows: ValueRow[]; htmlWithoutDetails?: string } {
  const title = "精算書";
  const top = html`<h1>${title}</h1><div class="meta"><div></div><div class="right">作成日 ${dateJa(c.today)}</div></div>${head(c)}<h2>精算項目</h2>`;
  const tail = companyBlock(c.company, c.logo);
  const s = c.calc.settlement;
  const rooms = roomsOf(c);
  const rows: ValueRow[] = [
    { label: "物件", value: propertyLabel(c.deal) }, { label: "売買価格", value: c.deal.price },
    { label: "決済日時", value: dateTimeJa(c.deal.settlementAt) }, { label: "精算項目", heading: true },
    // 両方に金額がある行(自由行)は、向きごとに1行ずつ(最終レビュー)。
    ...rowsOf(c).flatMap((r) => [
      ...(r.sellerToBuyer ? [{ label: `${labelOf(r)}(売主→買主)`, value: r.sellerToBuyer }] : []),
      ...(r.buyerToSeller || !r.sellerToBuyer ? [{ label: `${labelOf(r)}(買主→売主)`, value: r.buyerToSeller }] : []),
    ]),
    { label: "合計(売主→買主)", value: s.totalSellerToBuyer }, { label: "合計(買主→売主)", value: s.totalBuyerToSeller },
    ...(s.depositRow ? [{ label: `${s.depositRow.label}(${s.depositRow.note ?? ""}・合計には含まない)`, value: s.depositRow.sellerToBuyer }] : []),
    { label: "差引", value: s.netLine }, { label: "決済時のお支払額", value: s.paymentAtSettlement },
    ...roomRows(rooms),
  ];
  const page = (details: SafeHtml | null) => documentHtml({ title, body: html`${top}${fullTable(c)}${summary(c)}${details}${tail}` });
  const details = roomsTable(rooms);
  return { html: page(details), rows, ...(details ? { htmlWithoutDetails: page(null) } : {}) };
}
