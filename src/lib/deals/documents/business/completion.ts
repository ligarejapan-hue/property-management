import { z } from "zod";
import { text } from "../../schema-parts";
import type { DealPartyView } from "../../view";
import { html, type SafeHtml } from "../html";
import { documentHtml } from "../layout";
import { checklistItemsOf } from "./checklist-doc";
import { CHECKLIST_TEXT_MAX, ymdJa } from "./contract-guide";
import { honorNamesOf, namesOf, partiesOf, propertyLabel, type BusinessDocContext, type ValueRow } from "./common";

/** 発行のときに直すもの: お引き渡し完了したもの(1行に1つ・設計 第2段階 §4.3)。 */
export const completionOptionsSchema = z.object({ handover: text(CHECKLIST_TEXT_MAX) }).strict();
export type CompletionOptions = z.output<typeof completionOptionsSchema>;

/** 初期値: 書類確認書(決済時)の「受け取るもの」(この取引に当てはまる項目)。 */
export function defaultHandover(c: BusinessDocContext): string | null {
  const labels = checklistItemsOf("settlement", c).filter((i) => i.group === "receive").map((i) => i.label);
  return labels.length ? labels.join("\n") : null;
}

export function completionMissing(c: BusinessDocContext): string[] {
  const d = c.deal;
  const out: string[] = [];
  if (!d.contractAt) out.push("契約日");
  if (!partiesOf(d, "seller").length) out.push("売主");
  if (!partiesOf(d, "buyer").length) out.push("買主");
  return out;
}

const BLANK_DATE = "　　年　　月　　日";
const lines = (s: string | null) => (s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
// 登録した住所・氏名とは別に、手書きの署名の欄を空けて出す(設計 第2段階 §3.4)。
// 2026-12-15 発注者「署名押印欄も箱ではなく下線に統一」: 箱をやめて下線に。線の上は高さ19mm・幅88mm を空け、
// 横判(社名・住所の横長のゴム印)も押せるようにする(2026-11-24 の 75×28mm の箱の代わり)。
const SIGN = html`<td class="sign-line" colspan="2"><div><span class="lab">署名</span><span class="ln"></span><span>印</span></div></td>`;
const signRow = (role: string, p: DealPartyView): SafeHtml =>
  html`<tr><th style="width:12%">${role}</th><td>住所 ${p.address ?? ""}<br>氏名 ${p.name}</td>${SIGN}</tr>`;
const blankSignRow = (role: string): SafeHtml =>
  html`<tr><th style="width:12%">${role}</th><td>住所<br>氏名</td>${SIGN}</tr>`;

/** 取引完了確認書(仲介用・設計 第2段階 §4.3)。署名・押印の欄は空欄。角印は付けない。
 * 仲介業者は署名・押印の欄に入れず、司法書士と同じ下の表に載せるだけ(2026-12-15 発注者「仲介業者の署名捺印欄は不要」)。 */
export function buildCompletion(c: BusinessDocContext, o: CompletionOptions): { html: string; rows: ValueRow[] } {
  const d = c.deal;
  const sellers = partiesOf(d, "seller");
  const buyers = partiesOf(d, "buyer");
  const contractOn = ymdJa(d.contractAt);
  const settledOn = ymdJa(d.settlementAt);
  const items = lines(o.handover);
  const sc = d.costs.scrivener;
  const scrivener = [sc.name, sc.staff && `担当 ${sc.staff}`].filter(Boolean).join(" ") || null;
  const brokerage = d.businessType === "brokerage";
  const title = "取引完了確認書";
  const body = html`
<style>table.signs th,table.signs td{border:none;border-bottom:1px solid #ddd}table.signs td.sign-line{width:88mm;padding-bottom:1.5mm}.sign-line div{display:flex;align-items:flex-end;gap:2mm;height:19mm}.sign-line .lab{font-size:8pt;color:#666}.sign-line .ln{flex:1;border-bottom:1px solid #333}</style>
<h1>${title}</h1>
<div class="right">${settledOn ?? BLANK_DATE}</div>
<p class="greeting">売主 ${honorNamesOf(sellers) ?? "　　　　　　 様"} と買主 ${honorNamesOf(buyers) ?? "　　　　　　 様"} との間で${contractOn ?? BLANK_DATE}付で締結した下記不動産の売買契約について、残代金及び精算金の授受、物件の引渡し及び所有権移転登記の申請手続きが本日完了したことを確認します。</p>
<h2>対象の不動産</h2>
<table><tr><th style="width:28%">物件</th><td>${propertyLabel(d)}</td></tr></table>
<h2>お引き渡し完了したもの</h2>
${items.length ? html`<table>${items.map((i) => html`<tr><td>□ ${i}</td></tr>`)}</table>` : null}
<h2>署名・押印</h2>
<table class="signs">
${sellers.length ? sellers.map((p) => signRow("売主", p)) : blankSignRow("売主")}
${buyers.length ? buyers.map((p) => signRow("買主", p)) : blankSignRow("買主")}
</table>
<table style="margin-top:3mm">
${brokerage ? html`<tr><th style="width:16%">仲介業者</th><td>${[c.company.address, c.company.nameJa].filter(Boolean).join(" ")}${c.company.license ? html`<br>${c.company.license}` : null}</td></tr>` : null}
<tr><th style="width:16%">司法書士</th><td>${scrivener ?? ""}</td></tr></table>`;
  return {
    html: documentHtml({ title, font: "mincho", body }),
    rows: [
      { label: "売主", value: namesOf(sellers) }, { label: "買主", value: namesOf(buyers) },
      { label: "契約日", value: contractOn }, { label: "決済日", value: settledOn }, { label: "物件", value: propertyLabel(d) },
      { label: "お引き渡し完了したもの", value: o.handover }, { label: "司法書士", value: scrivener },
    ],
  };
}
