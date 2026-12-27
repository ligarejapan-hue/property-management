import { z } from "zod";
import { isoDate, text } from "../../schema-parts";
import { depositSuccession } from "../../calc/deposit";
import { leaseMonthly, rentRollTotals, vacantMonthly } from "../../calc/rent-roll";
import { jstDateString } from "../../datetime";
import type { Lease } from "../../schemas";
import { html, type SafeHtml } from "../html";
import { companyBlock, documentHtml } from "../layout";
import {
  DASH, LEASE_CONTRACT_LABELS, dateJa, headTable, honorNamesOf, money, namesOf, partiesOf, propertyLabel, signLine,
  type BusinessDocContext, type ValueRow, type ValueTable,
} from "./common";

/** OC ありの取引の、レントロール・管理会社への通知・敷金の引継ぎ確認書(2026-12-27 発注者の了承)。 */

const roomOf = (l: Lease, i: number) => l.room ?? `${i + 1}件目`;
const percent = (bp: number | null) => (bp === null ? DASH : `${(bp / 100).toFixed(2)}%`);
const roomsOf = (c: BusinessDocContext) => c.deal.leases.map((l, i) => ({ l, room: roomOf(l, i) }));
const areaText = (l: Lease) => (l.area === undefined ? null : `${l.area.toFixed(2)}㎡`);

// ---- レントロール ----

export const rentRollOptionsSchema = z.object({ showTenant: z.boolean() }).strict();
export type RentRollOptions = z.output<typeof rentRollOptionsSchema>;
/** 横向き(欄が多い)。見出しの行はページごとに繰り返す。 */
const LANDSCAPE_CSS = "@page { size: A4 landscape; margin: 12mm 12mm 14mm; } .doc { width: 273mm; } .roll { font-size: 8.5pt; } .roll th, .roll td { padding: 0.8mm 1.2mm; } .roll th, .roll td.nw { white-space: nowrap; } @media screen { .doc { width: 297mm; min-height: 210mm; } }";

/** レントロール。賃借人の名前は、発行のときに選んだときだけ出す(初めは出さない・発注者決定)。 */
export function buildRentRoll(c: BusinessDocContext, o: RentRollOptions): { html: string; rows: ValueRow[]; table: ValueTable } {
  const d = c.deal;
  const t = rentRollTotals(d.leases);
  const items = roomsOf(c);
  const sum = (f: (l: Lease) => number) => d.leases.reduce((a, l) => a + f(l), 0);
  const deposits = sum((l) => l.deposit);
  const arrears = sum((l) => (l.arrears ? l.arrearsAmount : 0));
  const notes = [
    "現況の年収は、入居中の部屋だけの合計です。",
    "満室時の年収は、入居中の部屋の月額に、空室の想定賃料(入れていなければ空室に入っている月額)を足して計算しています。",
    ...(t.noEstimate ? [`想定賃料の入っていない空室が${t.noEstimate}室あり、満室時の年収に含めていません。`] : []),
  ];
  // 空室の行は、金額の欄を空けて想定賃料だけを出す(入居中の賃料と見分ける)。
  const cells = ({ l, room }: { l: Lease; room: string }): SafeHtml => {
    const on = !!l.tenant;
    const yenCell = (n: number) => html`<td class="num">${on ? money(n) : null}</td>`;
    return html`<tr><td>${room}</td><td>${l.layout ?? DASH}</td><td class="num">${areaText(l) ?? DASH}</td>${on && o.showTenant ? html`<td>${l.tenant}</td>` : html`<td class="nw">${on ? "入居中" : "空室"}</td>`}
<td class="nw">${on ? LEASE_CONTRACT_LABELS[l.contractType] : DASH}</td><td>${on ? l.period ?? DASH : DASH}</td><td class="nw">${on && l.movedInOn ? l.movedInOn.replaceAll("-", "/") : DASH}</td>
${yenCell(l.rent)}${yenCell(l.commonFee)}${yenCell(l.parking)}${yenCell(l.other)}${yenCell(leaseMonthly(l))}<td class="num">${on ? null : money(vacantMonthly(l))}</td>
<td class="num">${on ? money(l.deposit) : l.deposit ? money(l.deposit) : null}</td><td>${on ? (l.arrears ? `あり ${money(l.arrearsAmount)}` : "なし") : DASH}</td><td>${on ? l.guarantor ?? DASH : DASH}</td></tr>`;
  };
  const occupiedSum = (f: (l: Lease) => number) => d.leases.reduce((a, l) => a + (l.tenant ? f(l) : 0), 0);
  const total = (n: number) => html`<td class="num">${money(n)}</td>`;
  const vacantTotal = d.leases.reduce((a, l) => a + (l.tenant ? 0 : vacantMonthly(l) ?? 0), 0);
  const body = html`
<h1>レントロール</h1>
<div class="right">${dateJa(c.today)} 現在</div>
${headTable([["物件", propertyLabel(d)]])}
<table class="roll" style="margin-top:3mm">
<thead><tr><th>部屋</th><th>間取り</th><th class="num">広さ</th><th>${o.showTenant ? "賃借人" : "状況"}</th><th>契約形態</th><th>契約期間</th><th>入居日</th><th class="num">賃料</th><th class="num">共益費</th><th class="num">駐車場代</th><th class="num">その他</th><th class="num">月額の計</th><th class="num">想定賃料</th><th class="num">預り敷金</th><th>滞納</th><th>保証会社</th></tr></thead>
<tbody>${items.map(cells)}
<tr class="total"><td colspan="7">合計</td>${total(occupiedSum((l) => l.rent))}${total(occupiedSum((l) => l.commonFee))}${total(occupiedSum((l) => l.parking))}${total(occupiedSum((l) => l.other))}${total(t.currentMonthly)}${total(vacantTotal)}${total(deposits)}<td>${arrears ? money(arrears) : "なし"}</td><td></td></tr></tbody>
</table>
<table style="margin-top:4mm;width:150mm;page-break-inside:avoid">
<tr><th></th><th class="num">月額</th><th class="num">年収</th></tr>
<tr><th>現況</th>${total(t.currentMonthly)}${total(t.currentAnnual)}</tr>
<tr><th>満室時</th>${total(t.fullMonthly)}${total(t.fullAnnual)}</tr>
<tr><th>入居率</th><td colspan="2" class="num">${percent(t.occupancyBp)}(${t.occupied}/${t.rooms}室)</td></tr>
</table>
<div style="page-break-inside:avoid"><ul class="notes">${notes.map((n) => html`<li>${n}</li>`)}</ul>
${companyBlock(c.company, c.logo)}</div>`;
  return {
    html: documentHtml({ title: "レントロール", body, css: LANDSCAPE_CSS }),
    rows: [
      { label: "物件", value: propertyLabel(d) },
      { label: "現況の月額", value: t.currentMonthly }, { label: "現況の年収", value: t.currentAnnual },
      { label: "満室時の月額", value: t.fullMonthly }, { label: "満室時の年収", value: t.fullAnnual },
      { label: "入居率", value: `${percent(t.occupancyBp)}(${t.occupied}/${t.rooms}室)` },
      { label: "預り敷金の合計", value: deposits }, { label: "滞納の金額", value: arrears },
      ...notes.map((n) => ({ label: "注意", value: n })),
    ],
    table: {
      name: "部屋ごと",
      head: ["部屋", "間取り", "広さ(㎡)", o.showTenant ? "賃借人" : "状況", "契約形態", "契約期間", "入居日", "賃料", "共益費", "駐車場代", "その他", "月額の計", "想定賃料", "預り敷金", "滞納の金額", "保証会社"],
      plainNumberColumns: [2],
      rows: items.map(({ l, room }) => {
        const on = !!l.tenant;
        const y = (n: number) => (on ? n : null);
        return [
          room, l.layout ?? null, l.area ?? null, on ? (o.showTenant ? l.tenant : "入居中") : "空室", on ? LEASE_CONTRACT_LABELS[l.contractType] : null,
          on ? l.period : null, on ? l.movedInOn ?? null : null, y(l.rent), y(l.commonFee), y(l.parking), y(l.other), y(leaseMonthly(l)),
          on ? null : vacantMonthly(l), on || l.deposit ? l.deposit : null, y(l.arrears ? l.arrearsAmount : 0), on ? l.guarantor ?? null : null,
        ];
      }),
    },
  };
}

// ---- 管理会社への通知 ----

export const managerNoticeOptionsSchema = z.object({ changeOn: isoDate.nullable(), payee: text(300) }).strict();
export type ManagerNoticeOptions = z.output<typeof managerNoticeOptionsSchema>;

/** 管理会社ごとの部屋。管理会社の空の部屋は、ほかに管理会社があれば載せない(managerNoticeMissing で知らせる)。全部空なら宛名を空けて1枚。 */
function managerGroups(c: BusinessDocContext): { manager: string | null; rooms: { l: Lease; room: string }[] }[] {
  const items = roomsOf(c);
  const names = [...new Set(items.map(({ l }) => l.manager).filter((m): m is string => !!m))];
  if (!names.length) return [{ manager: null, rooms: items }];
  return names.map((manager) => ({ manager, rooms: items.filter(({ l }) => l.manager === manager) }));
}
/** 管理会社の空の部屋(出す前の確認に出す)。 */
export function managerNoticeMissing(c: BusinessDocContext): string[] {
  const blank = roomsOf(c).filter(({ l }) => !l.manager);
  if (!blank.length) return [];
  return [blank.length === c.deal.leases.length ? "管理会社" : `管理会社(${blank.map((r) => r.room).join("・")}。この部屋は通知に載りません)`];
}

/** 管理会社への通知(所有者変更)。管理会社ごとに1枚・売主と買主の連名・押印の欄は空欄。 */
export function buildManagerChangeNotice(c: BusinessDocContext, o: ManagerNoticeOptions): { html: string; rows: ValueRow[] } {
  const d = c.deal;
  const sellers = partiesOf(d, "seller");
  const buyers = partiesOf(d, "buyer");
  const names = (ps: typeof sellers) => ps.map((p) => html`<div>${p.address ?? ""}　${p.name}</div>`);
  const changeOn = o.changeOn ? dateJa(o.changeOn) : "　　年　　月　　日";
  const groups = managerGroups(c);
  const page = ({ manager, rooms }: (typeof groups)[number], n: number): SafeHtml => html`<div${n > 0 ? html` style="page-break-before:always"` : null}>
<h1>所有者変更のお知らせ</h1>
<div class="meta"><div class="customer">${manager ?? "　"} 御中</div><div class="right">${dateJa(c.today)}</div></div>
<p>平素は格別のご高配を賜り、厚く御礼申し上げます。</p>
<p>このたび、管理をお願いしております下記の建物が売買され、所有者(賃貸人)が次のとおり変わりますので、お知らせいたします。変更日以降の賃料などは、新しい所有者へご送金くださいますようお願いいたします。</p>
${headTable([["物件", propertyLabel(d)], ["対象の部屋", rooms.map((r) => r.room).join("・")], ["変更日", changeOn], ["旧所有者(売主)", honorNamesOf(sellers)], ["新所有者(買主)", honorNamesOf(buyers)]])}
<h2>賃料などのご送金先</h2>
<p class="remarks" style="font-size:10pt">${o.payee ?? "(新しい所有者から、あらためてご案内いたします)"}</p>
<h2>お知らせいただきたいこと</h2>
<table>
<tr><th style="width:34%">管理契約</th><td>□ 今の契約のまま新しい所有者に引き継ぐ<br>□ 新しい所有者と契約を結び直す<br>□ 終了する</td></tr>
<tr><th>管理契約の手続きに要る書類</th><td>　</td></tr>
<tr><th>お預かりの敷金・家賃の精算</th><td>　</td></tr>
<tr><th>ご担当者・ご連絡先</th><td>　</td></tr>
</table>
<table style="margin-top:5mm">
<tr><th style="width:22%">旧所有者(売主)</th><td>${names(sellers)}</td><td style="width:22mm;text-align:center;color:#666">印</td></tr>
<tr><th>新所有者(買主)</th><td>${names(buyers)}</td><td style="text-align:center;color:#666">印</td></tr>
</table>
${companyBlock(c.company, c.logo)}
</div>`;
  return {
    html: documentHtml({ title: "所有者変更のお知らせ", font: "mincho", body: groups.map(page) }),
    rows: [
      { label: "物件", value: propertyLabel(d) }, { label: "変更日", value: o.changeOn },
      { label: "旧所有者(売主)", value: namesOf(sellers) }, { label: "新所有者(買主)", value: namesOf(buyers) },
      { label: "賃料などのご送金先", value: o.payee },
      { label: "宛先と対象の部屋", heading: true },
      ...groups.map((g) => ({ label: g.manager ?? "(管理会社の名前は空欄)", value: g.rooms.map((r) => r.room).join("・") })),
    ],
  };
}

// ---- 敷金の引継ぎ確認書 ----

const MODE_TEXT = {
  offset: "引き継ぐ敷金の合計額は、決済のときに残代金から差し引く方法で精算します。",
  separate: "引き継ぐ敷金の合計額は、残代金とは別に、売主から買主へお渡しする方法で精算します。",
} as const;
const MODE_LABELS = { offset: "残代金と相殺", separate: "別途授受" } as const;

/** 敷金の引継ぎ確認書(売主・買主)。合計と精算の方法は精算書と同じ値。賃借人の名前は出さない。署名・押印の欄は空欄。 */
export function buildDepositHandover(c: BusinessDocContext): { html: string; rows: ValueRow[] } {
  const d = c.deal;
  const items = roomsOf(c).filter(({ l }) => l.tenant || l.deposit > 0);
  const { total, mode } = depositSuccession(items.map(({ l }) => l.deposit), d.settlementTerms.depositMode);
  const sellers = partiesOf(d, "seller");
  const buyers = partiesOf(d, "buyer");
  const on = d.settlementAt ? jstDateString(new Date(d.settlementAt)) : null;
  // 当事者の人数だけ署名の欄を出す(いなければ1つ)。
  const signs = (label: string, n: number) => Array.from({ length: Math.max(1, n) }, () => signLine(label));
  const body = html`
<h1>敷金の引継ぎ確認書</h1>
<div class="right">作成日 ${dateJa(c.today)}</div>
${headTable([["物件", propertyLabel(d)], ["売主", honorNamesOf(sellers)], ["買主", honorNamesOf(buyers)], ["引継ぎの日(決済日)", on ? dateJa(on) : "　　年　　月　　日"]])}
<p>売主が賃借人からお預かりしている敷金(保証金を含みます)と、それを賃借人へお返しする義務を、下記のとおり買主が引き継ぐことを、売主と買主の双方で確認します。</p>
<table>
<thead><tr><th>部屋</th><th class="num" style="width:55mm">引き継ぐ敷金</th></tr></thead>
<tbody>${items.map(({ l, room }) => html`<tr><td>${room}</td><td class="num">${money(l.deposit)}</td></tr>`)}
<tr class="total"><th>合計</th><td class="num">${money(total)}</td></tr></tbody>
</table>
<h2>精算の方法</h2>
<p>${MODE_TEXT[mode]}</p>
<div style="page-break-inside:avoid">
<p style="margin-top:6mm">確認日　　　　　年　　　月　　　日</p>
${signs("売主", sellers.length)}${signs("買主", buyers.length)}
</div>
${companyBlock(c.company, c.logo)}`;
  return {
    html: documentHtml({ title: "敷金の引継ぎ確認書", font: "mincho", body }),
    rows: [
      { label: "物件", value: propertyLabel(d) }, { label: "売主", value: namesOf(sellers) }, { label: "買主", value: namesOf(buyers) },
      { label: "引継ぎの日(決済日)", value: on },
      { label: "部屋ごとの敷金", heading: true }, ...items.map(({ l, room }) => ({ label: room, value: l.deposit })),
      { label: "合計", value: total }, { label: "精算の方法", value: MODE_LABELS[mode] },
    ],
  };
}
