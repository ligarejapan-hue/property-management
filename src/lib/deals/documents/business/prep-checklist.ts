import { z } from "zod";
import { CHECKLIST_GROUPS, type ChecklistGroup, type ChecklistItem, type ChecklistPhase } from "../../checklist";
import { html } from "../html";
import { documentHtml } from "../layout";
import { checklistItemsOf } from "./checklist-doc";
import { ymdJa } from "./contract-guide";
import { honorNamesOf, DASH, dateJa, headTable2, partiesOf, propertyLabel, type BusinessDocContext, type Choice, type ValueRow } from "./common";

/** 準備チェックリストの種類(設計 第2段階 §2 の 4・5)。 */
export const PREP_KINDS = { land: "土地建物用", unit: "マンション用" } as const;
export type PrepKind = keyof typeof PREP_KINDS;
export const prepChecklistOptionsSchema = z.object({ kind: z.enum(["land", "unit"]) }).strict();
export type PrepChecklistOptions = z.output<typeof prepChecklistOptionsSchema>;

/** 種類の初期値: 元の種別が区分ならマンション用、戸建・土地・一棟なら土地建物用。決まらなければ null(発行のときに選ぶ)。 */
export function defaultPrepKind(c: BusinessDocContext): PrepKind | null {
  const base = c.settings.propertyKinds.find((k) => k.key === c.deal.propertyKind)?.base ?? null;
  return base === "unit" ? "unit" : base ? "land" : null;
}

export const prepKindChoices = (): Choice[] => (Object.keys(PREP_KINDS) as PrepKind[]).map((k) => ({ value: k, label: PREP_KINDS[k] }));

export function prepChecklistMissing(c: BusinessDocContext): string[] {
  const out: string[] = [];
  if (!defaultPrepKind(c)) out.push("物件の種別");
  if (!c.deal.contractAt) out.push("契約日");
  if (!c.deal.settlementAt) out.push("決済日");
  return out;
}

/** 並び(設計 §4.4): 契約前 → 契約日 → 決済前 → 決済日。 */
const STAGES: { title: string; phase: ChecklistPhase; groups: ChecklistGroup[] }[] = [
  { title: "契約前", phase: "contract", groups: ["prepare"] },
  { title: "契約日", phase: "contract", groups: ["bring", "receive"] },
  { title: "決済前", phase: "settlement", groups: ["prepare"] },
  { title: "決済日", phase: "settlement", groups: ["bring", "receive"] },
];

/** 時点ごとの項目。種類で項目を絞る(土地建物用=土地のある物件・マンション用=区分)。謄本の抹消の自動の行も同じ決まりで入る。 */
export function prepStagesOf(
  c: BusinessDocContext, kind: PrepKind,
): { title: string; phase: ChecklistPhase; groups: { group: ChecklistGroup; items: ChecklistItem[] }[] }[] {
  const base = kind === "unit" ? "unit" : "house";
  return STAGES.map((s) => {
    const items = checklistItemsOf(s.phase, c, { use: "prep", base });
    return { title: s.title, phase: s.phase, groups: s.groups.map((g) => ({ group: g, items: items.filter((i) => i.group === g) })) };
  });
}

/** 載る項目が1つも無いとき(全部「書類確認書だけ」など)に、頭の表の後ろに出す1行(2026-10-30)。 */
export const PREP_EMPTY_TEXT = "この取引の準備チェックリストに載る項目はありません(「取引の設定」の書類確認書・準備チェックリストの項目の「使う書類」を見直してください)。";

/** 準備チェックリスト(設計 第2段階 §4.4)。済・担当の欄は空欄(紙に手で書く)。 */
export function buildPrepChecklist(c: BusinessDocContext, o: PrepChecklistOptions): { html: string; rows: ValueRow[] } {
  const d = c.deal;
  const title = `準備チェックリスト(${PREP_KINDS[o.kind]})`;
  const due: Record<ChecklistPhase, string | null> = { contract: ymdJa(d.contractAt), settlement: ymdJa(d.settlementAt) };
  const head: [string, string | null][] = [
    ["取引番号", d.dealNo], ["物件", propertyLabel(d)],
    ["売主", honorNamesOf(partiesOf(d, "seller"))], ["買主", honorNamesOf(partiesOf(d, "buyer"))],
    ["契約日", due.contract], ["決済日", due.settlement],
    ["営業担当", c.staff?.sales ?? null], ["業務担当", c.staff?.ops ?? null],
  ];
  // 項目の無い時点は見出しも出さない(PDF・Excel とも)。全部無ければ「載る項目はありません」の1行(2026-10-30)
  const stages = prepStagesOf(c, o.kind).filter((s) => s.groups.some((g) => g.items.length));
  const body = html`
<h1>${title}</h1>
<div class="right">${dateJa(c.today)}</div>
${headTable2(head, ["物件"])}
${stages.length ? null : html`<p>${PREP_EMPTY_TEXT}</p>`}
${stages.map((s) => (s.groups.some((g) => g.items.length) ? html`<h2>${s.title}${due[s.phase] ? html`<span class="due">期日 ${due[s.phase]}</span>` : null}</h2>
<table><tr><th>済</th><th>項目</th><th>メモ</th><th>担当</th></tr>
${s.groups.map((g) => (g.items.length ? html`${s.groups.length > 1 ? html`<tr><th colspan="4">${CHECKLIST_GROUPS[g.group]}</th></tr>` : null}
${g.items.map((i) => html`<tr><td style="text-align:center;width:10mm">□</td><td>${i.label}</td><td style="width:34%">${i.note ?? ""}</td><td style="width:20mm"></td></tr>`)}` : null))}
</table>` : null))}`;
  return {
    // 期日は時点ごとに同じなので、表の列でなく見出しの右に(1枚に収める・2026-12-15 発注者「A4で1枚に」)。
    html: documentHtml({ title, body, css: ".due { font-weight: normal; font-size: .9em; margin-left: 4mm; }" }),
    rows: [
      { label: "書類", value: title },
      ...head.map(([label, value]) => ({ label, value: value ?? DASH })),
      ...(stages.length ? [] : [{ label: "項目", value: PREP_EMPTY_TEXT }]),
      ...stages.flatMap((s) => [
        { label: s.title, heading: true },
        ...s.groups.flatMap((g) => g.items.map((i): ValueRow => ({ label: i.label, value: [i.note, due[s.phase]].filter(Boolean).join(" / ") || null }))),
      ]),
    ],
  };
}
