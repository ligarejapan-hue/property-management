import { z } from "zod";
import { text } from "../../schema-parts";
import { html } from "../html";
import { companyBlock, documentHtml } from "../layout";
import { defaultCancellationNotice } from "./settlement-guide";
import { DASH, dateJa, dateTimeJa, headTable, honorNamesOf, money, partiesOf, propertyLabel, type BusinessDocContext, type ValueRow } from "./common";

/**
 * 残金決済のご案内(他関係者用・2026-12-07 発注者)。司法書士・金融機関・相手方の仲介会社など、当事者以外へ渡す版。
 * 載せる: 日時・場所・物件・当事者の名前(様を付けた名前だけ=今の書類の決まり)・関係者の一覧・当日の流れ。
 * 載せない: 精算の内訳(手付金・残代金・精算金・諸費用・お支払額・お受取額)・振込先/お受け取りの口座・当事者の住所や連絡先。
 * 売買価格は、発行のときに「売買価格を載せる」を選んだときだけ載せる(初めは載せない)。
 */
export const partiesGuideOptionsSchema = z.object({
  /** 宛名(空なら「関係者各位」)。 */
  addressee: text(200),
  showPrice: z.boolean(),
  /** 一覧に足す関係者(金融機関など・1行に1つ)。取引のデータに入る所が無いもの。 */
  others: text(500),
  /** 当日の流れ(1行に1つ)。 */
  flow: text(1000),
  notes: text(500),
}).strict();
export type PartiesGuideOptions = z.output<typeof partiesGuideOptionsSchema>;

// 精算の言葉(残代金・精算金など)は流れにも入れない(この版は金額の内訳を載せない)。
const FLOW_BASE = ["ご集合・ご本人確認", "登記書類の確認(司法書士)", "代金のお支払い・着金の確認"];
const FLOW_CANCEL = "抵当権などの抹消書類の受け渡し";
const FLOW_END = ["鍵・書類のお引渡し", "領収書の受け渡し"];

/** 当日の流れの初めの値。抹消があるとき(謄本の担保・取引の抹消費用)だけ抹消の行を入れる。 */
export function defaultPartiesFlow(c: BusinessDocContext): string {
  return [...FLOW_BASE, ...(defaultCancellationNotice(c) ? [FLOW_CANCEL] : []), ...FLOW_END].join("\n");
}

export function partiesGuideDefaults(c: BusinessDocContext): PartiesGuideOptions {
  return { addressee: null, showPrice: false, others: null, flow: defaultPartiesFlow(c), notes: null };
}

const lines = (s: string | null) => (s ?? "").split("\n").map((x) => x.trim()).filter(Boolean);
const join = (xs: (string | null | undefined)[]) => xs.filter(Boolean).join(" / ") || null;

/** 関係者の一覧(役割と名前・会社の連絡先)。当事者は名前だけ(住所・電話は載せない)。空の行は出さない。 */
function partyRows(c: BusinessDocContext, o: PartiesGuideOptions): [string, string][] {
  const d = c.deal;
  const s = d.costs.scrivener;
  const b = d.counterpartyBroker;
  const rows: [string, string | null][] = [
    ["売主", honorNamesOf(partiesOf(d, "seller"))],
    ["買主", honorNamesOf(partiesOf(d, "buyer"))],
    ["司法書士", join([s.name, s.staff && `担当 ${s.staff}`, s.tel && `TEL ${s.tel}`])],
    ["相手方の仲介会社", join([b.company, b.staff && `担当 ${b.staff}`, b.tel && `TEL ${b.tel}`])],
    ["当社", join([c.company.nameJa, c.staff?.sales && `担当 ${c.staff.sales}`, c.company.tel && `TEL ${c.company.tel}`])],
    ...lines(o.others).map((x): [string, string] => ["そのほか", x]),
  ];
  return rows.filter((r): r is [string, string] => r[1] !== null);
}

export function buildPartiesSettlementGuide(c: BusinessDocContext, o: PartiesGuideOptions): { html: string; rows: ValueRow[] } {
  const d = c.deal;
  const title = "残金決済のご案内";
  const head: [string, string | null][] = [
    ["物件", propertyLabel(d)], ["決済日時", dateTimeJa(d.settlementAt)], ["決済場所", d.settlementPlace],
    ...(o.showPrice ? [["売買価格", money(d.price)] as [string, string]] : []),
  ];
  const people = partyRows(c, o);
  const flow = lines(o.flow);
  const body = html`
<h1>${title}</h1>
<p class="right" style="font-size:9pt">(関係者の皆様へ)</p>
<div class="meta"><div class="customer">${o.addressee ?? "関係者各位"}</div><div class="right">${dateJa(c.today)}</div></div>
<p>平素より大変お世話になっております。下記の物件の残金決済について、次のとおりご案内いたします。</p>
${headTable(head)}
<h2>関係者</h2>
<table>${people.map(([k, v]) => html`<tr><th style="width:28%">${k}</th><td>${v}</td></tr>`)}</table>
<h2>当日の流れ</h2>
${flow.length ? html`<ol>${flow.map((x) => html`<li>${x}</li>`)}</ol>` : html`<p>${DASH}</p>`}
${o.notes ? html`<h2>備考</h2><p class="remarks">${o.notes}</p>` : null}
${companyBlock(c.company, c.logo)}`;
  return {
    html: documentHtml({ title, font: "mincho", body }),
    rows: [
      { label: "書類", value: `${title}(他関係者用)` }, { label: "宛先", value: o.addressee ?? "関係者各位" },
      ...head.map(([label, value]) => ({ label, value: value ?? DASH })),
      { label: "関係者", heading: true }, ...people.map(([label, value]) => ({ label, value })),
      { label: "当日の流れ", heading: true }, ...flow.map((x, i) => ({ label: `${i + 1}`, value: x })),
      ...(o.notes ? [{ label: "備考", value: o.notes }] : []),
    ],
  };
}
