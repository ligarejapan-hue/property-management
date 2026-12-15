import { z } from "zod";
import { isoDate } from "../../schema-parts";
import { yen } from "../../calc/format";
import { pickRateContent } from "../../calc/deal-calc";
import { receiptStamp } from "../../calc/stamp";
import type { DealPartyView } from "../../view";
import { html } from "../html";
import { documentHtml } from "../layout";
import { jstDateString } from "../../datetime";
import { namesOf, partiesOf, type BusinessDocContext, type ValueRow } from "./common";
import { NEEDS_SELLER_PARTY } from "./receipt-issuer";

export const RECEIPT_KINDS = {
  deposit_receipt: { label: "手付金領収書", purpose: "手付金" },
  balance_receipt: { label: "残金領収書", purpose: "残代金" },
  settlement_receipt: { label: "精算金領収書", purpose: "精算金" },
} as const;
export type ReceiptKind = keyof typeof RECEIPT_KINDS;

/** 発行のときに選ぶもの(計画の読み替え 2・4・5)。issuer = "self"(自社)か当事者の ID。 */
export const receiptOptionsSchema = z.object({
  issuer: z.string().min(1).max(40),
  /** 個人の発行者のときだけ必ず選ぶ(yes=非課税・no=課税)。 */
  exempt: z.enum(["yes", "no"]).nullable(),
  receivedOn: isoDate.nullable(),
}).strict();
export type ReceiptOptions = z.output<typeof receiptOptionsSchema>;

/** 選んだもので組み立てられないとき(発行の道は 422 にする)。 */
export class DocOptionError extends Error {
  constructor(message: string, readonly code = "DOC_OPTION_INVALID") {
    super(message);
  }
}

/** 金額: 手付金=手付金・残金=売買価格−手付金・精算金=精算書の差引(計画の読み替え 8)。無い・0 なら null。 */
export function receiptAmount(kind: ReceiptKind, c: BusinessDocContext): number | null {
  const s = c.calc.settlement;
  const n = kind === "deposit_receipt" ? c.deal.deposit : kind === "balance_receipt" ? s.remaining : s.ready ? s.net.amount : null;
  return n && n > 0 ? n : null;
}

/** 受け取る側(=領収書を出す側)と払う側。精算金は差引の向きで決まる。 */
export function receiptSides(kind: ReceiptKind, c: BusinessDocContext): { receiver: "seller" | "buyer"; payer: "seller" | "buyer" } | null {
  if (kind !== "settlement_receipt") return { receiver: "seller", payer: "buyer" };
  const dir = c.calc.settlement.net.direction;
  if (dir === "buyerToSeller") return { receiver: "seller", payer: "buyer" };
  if (dir === "sellerToBuyer") return { receiver: "buyer", payer: "seller" };
  return null;
}

export interface IssuerChoice { value: string; label: string; individual: boolean }

/** 自社を発行者に選べるか。手付金・残金は自社では出さない(別の会計システム・2026-11-06 発注者)。精算金は今のまま。 */
const selfIssuerAllowed = (kind: ReceiptKind) => kind === "settlement_receipt";

/**
 * 選べる発行者: 受け取る側の当事者(自社の当事者は除く)。精算金だけ自社も選べる(自社の当事者は「自社」にまとめる)。
 * 初期値: 精算金は自社の当事者があれば自社・それ以外は最初の当事者。手付金・残金で選べる人がいなければ ""(発行は止める)。
 */
export function issuerChoices(kind: ReceiptKind, c: BusinessDocContext): { choices: IssuerChoice[]; initial: string } {
  const sides = receiptSides(kind, c);
  const receivers = sides ? partiesOf(c.deal, sides.receiver) : [];
  const parties = receivers.filter((p) => !p.isSelf).map((p) => ({ value: p.id, label: p.name, individual: p.partyType === "individual" }));
  if (!selfIssuerAllowed(kind)) return { choices: parties, initial: parties[0]?.value ?? "" };
  const choices: IssuerChoice[] = [{ value: "self", label: `${c.company.nameJa}(自社)`, individual: false }, ...parties];
  const initial = receivers.some((p) => p.isSelf) || !receivers.length ? "self" : receivers[0].id;
  return { choices, initial };
}

/** 発行を止める項目: 手付金・残金で売主の当事者(自社を除く)がいない。 */
export function receiptIssuerBlocking(kind: ReceiptKind, c: BusinessDocContext): string[] {
  return !selfIssuerAllowed(kind) && !issuerChoices(kind, c).choices.length ? [NEEDS_SELLER_PARTY] : [];
}

type Issuer = { kind: "self" } | { kind: "party"; party: DealPartyView };
function resolveIssuer(kind: ReceiptKind, c: BusinessDocContext, o: ReceiptOptions): Issuer {
  if (o.issuer === "self") {
    if (!selfIssuerAllowed(kind)) throw new DocOptionError(`${RECEIPT_KINDS[kind].label}は自社では発行できません。売主の当事者を選んでください`);
    return { kind: "self" };
  }
  const sides = receiptSides(kind, c);
  const party = sides ? partiesOf(c.deal, sides.receiver).find((p) => p.id === o.issuer && !p.isSelf) : undefined;
  if (!party) throw new DocOptionError("発行者を選び直してください");
  return { kind: "party", party };
}

/** 個人の発行者(=非課税の判断が要る)か。 */
export function needsExemptDecision(kind: ReceiptKind, c: BusinessDocContext, issuer: string): boolean {
  if (issuer === "self") return false;
  const sides = receiptSides(kind, c);
  return sides ? partiesOf(c.deal, sides.receiver).some((p) => p.id === issuer && !p.isSelf && p.partyType === "individual") : false;
}

/**
 * 紙面に出す内訳。ひな形は枠の位置が決まっていて、長い内訳ははみ出しても2ページにならない(発行の道のページ数では気づけない・@codex)。
 * BREAKDOWN_MAX 字を超えたら「精算書のとおり」だけにする(Excel の行には全部の名前を入れる)。
 */
export const BREAKDOWN_MAX = 120;
export const BREAKDOWN_SEE_STATEMENT = "精算書のとおり";
export const breakdownShown = (b: string | null): string | null => (b && b.length > BREAKDOWN_MAX ? BREAKDOWN_SEE_STATEMENT : b);

/** 西暦の YYYY-MM-DD → 和暦(令和・平成・昭和。1年は「元年」)。 */
export function warekiJa(ymd: string): string {
  const y = Number(ymd.slice(0, 4));
  const [era, n] = ymd >= "2019-05-01" ? ["令和", y - 2018] : ymd >= "1989-01-08" ? ["平成", y - 1988] : ["昭和", y - 1925];
  return `${era}${n === 1 ? "元" : n}年${Number(ymd.slice(5, 7))}月${Number(ymd.slice(8, 10))}日`;
}

const BLANK_DATE = "　　年　　月　　日";
/** 手で書き入れる空欄(全角の空白5つ)。 */
const BLANK = "　　　　　";

/** 新しいひな形の物件の表示。区分=マンション名と部屋番号・それ以外(種類が未選択も)=所在地と地番。 */
function partyReceiptProperty(c: BusinessDocContext) {
  const s = c.deal.propertySnapshot;
  if (c.calc.kindBase === "unit") {
    return { label: "物件", sep: "　", parts: [["マンション名", s.buildingName], ["部屋番号", s.roomNo]] as const };
  }
  return { label: "所在地", sep: " ", parts: [["所在地", s.address], ["地番", s.lotNumber]] as const };
}

/**
 * 領収書で空欄で出る部分の知らせ(発行は止めない)。手付金・残金・精算金とも同じひな形(2026-12-15 発注者「精算金もそろえる」)。
 */
export function partyReceiptNotes(_kind: ReceiptKind, c: BusinessDocContext): string[] {
  const out = c.deal.contractAt ? [] : ["契約日が未入力のため、日付は空欄で出ます"];
  for (const [name, v] of partyReceiptProperty(c).parts) if (!v) out.push(`${name}が未入力のため、空欄で出ます`);
  return out;
}

const PARTY_CSS = `
@page { size: A4 portrait; margin: 0; }
/* 入りきらないときは隠さずに縦へ伸ばす=2ページになり、発行の道が断れる(@codex)。 */
.doc { position: relative; width: 210mm; min-height: 296mm; margin: 0 auto; padding: 25mm; box-sizing: border-box; }
@media screen { .doc { padding: 25mm; min-height: 296mm; } }
.rc-outer { position: absolute; inset: 12mm; border: 1mm double #000; }
.rc-inner { position: absolute; inset: 15mm; border: 0.3mm solid #000; }
.rc-body { position: relative; min-height: 246mm; display: flex; flex-direction: column; font-size: 11pt; color: #000; }
.rc-top { text-align: right; font-size: 10.5pt; }
.rc-title { font-size: 26pt; letter-spacing: .6em; text-indent: .6em; margin: 12mm 0 10mm; }
.rc-to { display: flex; justify-content: space-between; width: 110mm; border-bottom: 0.4mm solid #000; font-size: 16pt; padding: 0 2mm 1mm; }
.rc-amount { display: flex; align-items: center; justify-content: center; height: 22mm; border-top: 1.2mm solid #000; border-bottom: 1.2mm solid #000; font-size: 24pt; font-weight: bold; margin: 10mm 0 8mm; }
.rc-body p { margin: 0 0 3mm; }
.rc-ki { text-align: center; font-size: 12pt; margin: 8mm 0 4mm; }
.rc-k { display: inline-block; width: 18mm; }
.rc-bottom { margin-top: auto; padding-top: 4mm; display: flex; justify-content: space-between; align-items: flex-end; }
.rc-stamp { width: 30mm; height: 36mm; border: 0.3mm solid #000; display: flex; align-items: center; justify-content: center; text-align: center; font-size: 9pt; padding: 2mm; }
.rc-issuer { width: 95mm; position: relative; }
.rc-issuer .seal { position: absolute; right: 0; bottom: 0; max-height: 24mm; max-width: 24mm; height: auto; width: auto; }
.rc-k2 { display: flex; } .rc-k2 > span:first-child { flex: 0 0 18mm; }
.rc-issuer .name { font-size: 13pt; }
.rc-sign { display: flex; align-items: flex-end; gap: 2mm; height: 16mm; margin-top: 3mm; font-size: 9pt; }
.rc-sign .ln { flex: 1; border-bottom: 0.3mm solid #000; }
`;

/**
 * 領収書(A4縦・黒一色・2026-11-05 発注者の見本のひな形)。手付金・残金・精算金とも同じひな形(2026-12-15 発注者「精算金もそろえる」)。
 * 当事者が発行=名前・住所と署名・押印の下線(2026-12-15 発注者「署名押印欄も箱ではなく下線に」)。自社が発行=会社名・住所・代表者と角印。
 * 精算金は「記」の下に内訳(項目の名前だけ)。
 */
function buildDecoratedReceipt(
  kind: ReceiptKind, c: BusinessDocContext, o: ReceiptOptions,
  a: { amount: number; payer: string | null; stamp: number | null; exempt: boolean; issuer: Issuer; breakdown: string | null; shownBreakdown: string | null },
): { html: string; rows: ValueRow[]; issuerLabel: string } {
  const def = RECEIPT_KINDS[kind];
  const contractOn = c.deal.contractAt ? warekiJa(jstDateString(new Date(c.deal.contractAt))) : null;
  // 受領日も和暦(但し書きの契約日とそろえる・2026-11-05 発注者)。ほかの書類の日付は西暦のまま。
  const receivedOn = o.receivedOn ? warekiJa(o.receivedOn) : null;
  const tadashi = kind === "settlement_receipt"
    ? `但し　${contractOn ?? BLANK_DATE}付下記記載の不動産売買契約に基づく${def.purpose}として`
    : `但し　${contractOn ?? BLANK_DATE}付下記記載の不動産売買契約に基づく売買代金（${def.purpose}）として`;
  const prop = partyReceiptProperty(c);
  const shown = prop.parts.map(([, v]) => v || BLANK).join(prop.sep);
  const propValue = prop.parts.map(([, v]) => v).filter(Boolean).join(prop.sep) || null;
  const stampNone = a.exempt ? "非課税（営業に関しない受取書）" : "印紙 不要";
  const rep = [c.settings.representativeTitle, c.settings.representativeName].filter(Boolean).join(" ");
  const issuerHtml = a.issuer.kind === "self"
    ? html`<div class="rc-issuer">
<div>${c.company.address ?? ""}</div>
<div class="name">${c.company.nameJa}</div>
${rep ? html`<div>${rep}</div>` : null}
${c.seal ? html`<img class="seal" src="${c.seal}" alt="">` : null}
</div>`
    : html`<div class="rc-issuer">
<div>${a.issuer.party.address ?? ""}</div>
<div class="name">${a.issuer.party.name}</div>
${a.issuer.party.partyType === "corporation" && a.issuer.party.representative ? html`<div>${a.issuer.party.representative}</div>` : null}
<div class="rc-sign"><span>署名・押印</span><span class="ln"></span><span>印</span></div>
</div>`;
  const issuerLabel = a.issuer.kind === "self" ? c.company.nameJa : a.issuer.party.name;
  const body = html`<div class="rc-outer"></div><div class="rc-inner"></div>
<div class="rc-body">
<div class="rc-top">${receivedOn ?? BLANK_DATE}</div>
<h1 class="rc-title">領 収 書</h1>
<div class="rc-to"><span>${a.payer ?? ""}</span><span>様</span></div>
<div class="rc-amount">金 ${yen(a.amount)} 円也</div>
<p>${tadashi}</p>
<p>上記の金額を正に領収いたしました。</p>
<div class="rc-ki">記</div>
${a.shownBreakdown ? html`<p class="rc-k2"><span>内訳</span><span>${a.shownBreakdown}</span></p>` : null}
<p><span class="rc-k">${prop.label}</span>${shown}</p>
<div class="rc-bottom">
<div class="rc-stamp">${a.stamp === null ? "収入印紙" : a.stamp === 0 ? stampNone : html`収入印紙<br>${yen(a.stamp)}円`}</div>
${issuerHtml}
</div>
</div>`;
  return {
    html: documentHtml({ title: def.label, font: "mincho", body, css: PARTY_CSS }),
    issuerLabel,
    rows: [
      { label: "書類", value: def.label }, { label: "宛先", value: a.payer }, { label: "金額", value: a.amount },
      { label: "但し書き", value: tadashi }, { label: "契約日", value: contractOn },
      ...(a.breakdown ? [{ label: "内訳", value: a.breakdown }] : []),
      { label: prop.label, value: propValue },
      { label: "受領日", value: receivedOn }, { label: "収入印紙", value: a.stamp === 0 ? stampNone : a.stamp },
      { label: "発行者", value: issuerLabel },
    ],
  };
}

/** 手付金・残金・精算金の領収書(依頼書 4.3・設計 §4.4)。 */
export function buildReceipt(kind: ReceiptKind, c: BusinessDocContext, o: ReceiptOptions): { html: string; rows: ValueRow[]; issuerLabel: string } {
  const def = RECEIPT_KINDS[kind];
  const amount = receiptAmount(kind, c);
  if (amount === null) throw new DocOptionError(`${def.purpose}の金額がありません`, "NO_AMOUNT");
  const issuer = resolveIssuer(kind, c, o);
  const individual = issuer.kind === "party" && issuer.party.partyType === "individual";
  if (individual && o.exempt === null) throw new DocOptionError("印紙が要るか(非課税か)を選んでください", "NEEDS_DECISION");
  const table = pickRateContent(c.rateRows, "stamp_receipt", o.receivedOn ?? c.today);
  // 非課税を選んだら、表の有無に関わらず 0(=「非課税」と出す・@codex)。
  const exempt = individual && o.exempt === "yes";
  const stamp = exempt ? 0 : table ? receiptStamp(amount, table, "no").tax : null;
  const sides = receiptSides(kind, c)!;
  const payer = namesOf(partiesOf(c.deal, sides.payer));
  // 内訳は項目の名前だけ。固都税の土地・建物の行は1つの名前にまとめる(細かい内訳は精算書・2026-11-12)。
  const breakdown = kind === "settlement_receipt"
    ? [...new Set(c.calc.settlement.rows.map((r) => (r.key === "propertyTaxLand" || r.key === "propertyTaxBuilding" ? "固定資産税・都市計画税" : r.label)))].join("・")
    : null;
  return buildDecoratedReceipt(kind, c, o, { amount, payer, stamp, exempt, issuer, breakdown, shownBreakdown: breakdownShown(breakdown) });
}
