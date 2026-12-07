import type { z } from "zod";
import { html } from "../html";
import { documentHtml } from "../layout";
import { SELLER_SURVEY_FORM } from "../forms/seller-survey";
import { BUYER_SURVEY_FORM } from "../forms/buyer-survey";
import { formValuesSchema } from "../forms/schema";
import { dropHiddenValues, emptyFormValues } from "../forms/values";
import { formValueRows, renderFormHtml } from "../forms/render";
import type { FormDef, FormValues } from "../forms/types";
import { DASH, dateJa, headTable, partiesOf, propertyLabel, type BusinessDocContext, type ValueRow } from "./common";

export const SELLER_SURVEY_TITLE = "売主属性調査書(社内用)";
export const BUYER_SURVEY_TITLE = "買主属性調査書(社内用)";

/**
 * 入力の形。法人を選んでいないときの法人の欄(実質的支配者の氏名・住所など)は、ここで空にしてから組み立て・保存する
 * (個人の調査書の控えに残さない・2026-12-07)。
 */
const surveySchema = (f: FormDef): z.ZodType<FormValues> => formValuesSchema(f).transform((v) => dropHiddenValues(f, v)) as unknown as z.ZodType<FormValues>;
export const sellerSurveyOptionsSchema = surveySchema(SELLER_SURVEY_FORM);
export const buyerSurveyOptionsSchema = surveySchema(BUYER_SURVEY_FORM);

/** 初期値: 個人・法人と共有者だけ取引の当事者から(設計 §4.2)。 */
function partyDefaults(c: BusinessDocContext, role: "seller" | "buyer", f: FormDef, typeKey: string): FormValues {
  const ps = partiesOf(c.deal, role);
  const types = new Set(ps.map((p) => p.partyType));
  return {
    ...emptyFormValues(f),
    [typeKey]: types.size === 1 ? [...types][0] : null,
    coOwners: ps.length > 1 ? "yes" : ps.length === 1 ? "no" : null,
  };
}

/** 抵当権などは謄本の件数と意味がずれうるので入れない。 */
export const sellerSurveyDefaults = (c: BusinessDocContext): FormValues => partyDefaults(c, "seller", SELLER_SURVEY_FORM, "sellerType");
export const buyerSurveyDefaults = (c: BusinessDocContext): FormValues => partyDefaults(c, "buyer", BUYER_SURVEY_FORM, "buyerType");

function partyMissing(c: BusinessDocContext, role: "seller" | "buyer", label: string): string[] {
  const out: string[] = [];
  if (partiesOf(c.deal, role).some((p) => !p.address)) out.push(`${label}の住所`);
  if (!c.staff?.sales) out.push("営業担当");
  return out;
}
export const sellerSurveyMissing = (c: BusinessDocContext) => partyMissing(c, "seller", "売主");
export const buyerSurveyMissing = (c: BusinessDocContext) => partyMissing(c, "buyer", "買主");

/**
 * 謄本の登記の状況(書類確認書と同じ読み方・名前は入れない)。
 * 権利の件数が 0 でも、謄本が無い・読めない・見る権限が無いことがあるので「無い」とは書かない。
 */
export function registryStatusText(c: BusinessDocContext): string {
  const n = c.registry?.activeRights ?? 0;
  return [n > 0 ? `抹消の手続きが要る権利 ${n}件` : "謄本で確かめてください", c.registry?.caution ?? null].filter(Boolean).join(" / ");
}

const share = (n: number | null, d: number | null) => (n && d ? `${n}/${d}` : "");

/** 属性調査書の組み立て(売主・買主で共通)。項目は項目の表から(選ばなければ □ の空欄・法人の欄は法人のときだけ)。 */
function buildPartySurvey(
  c: BusinessDocContext, o: FormValues,
  p: { title: string; role: "seller" | "buyer"; label: string; form: FormDef; registry: boolean },
): { html: string; rows: ValueRow[] } {
  const d = c.deal;
  const parties = partiesOf(d, p.role);
  const head: [string, string | null][] = [
    ["取引番号", d.dealNo], ["物件", propertyLabel(d)], ["記入日", dateJa(c.today)], ["営業担当", c.staff?.sales ?? null],
    ...(p.registry ? [["謄本の登記の状況", registryStatusText(c)] as [string, string]] : []),
  ];
  const body = html`
<h1>${p.title}</h1>
<p class="right" style="font-size:8.5pt">社内用の書類です(お客様にはお渡ししません)</p>
${headTable(head)}
<h2>${p.label}</h2>
<table><tr><th style="width:30%">名前</th><th>住所</th><th style="width:14%">持分</th></tr>
${parties.map((x) => html`<tr><td>${x.name} 様</td><td>${x.address ?? ""}</td><td>${share(x.shareNum, x.shareDen)}</td></tr>`)}</table>
${renderFormHtml(p.form, o)}
<table style="margin-top:6mm"><tr><th style="width:33%">営業担当</th><th style="width:33%">業務担当</th><th>承認</th></tr>
<tr><td style="height:16mm"></td><td></td><td></td></tr></table>`;
  return {
    html: documentHtml({ title: p.title, font: "gothic", body }),
    rows: [
      { label: "書類", value: p.title },
      ...head.map(([label, value]) => ({ label, value: value ?? DASH })),
      { label: p.label, heading: true },
      ...parties.map((x, i) => ({ label: `${p.label}${i + 1}`, value: [x.name, x.address, share(x.shareNum, x.shareDen)].filter(Boolean).join(" / ") })),
      ...formValueRows(p.form, o),
    ],
  };
}

/** 売主属性調査書(社内用・設計 第2段階 §4.2)。 */
export function buildSellerSurvey(c: BusinessDocContext, o: FormValues): { html: string; rows: ValueRow[] } {
  return buildPartySurvey(c, o, { title: SELLER_SURVEY_TITLE, role: "seller", label: "売主", form: SELLER_SURVEY_FORM, registry: true });
}

/** 買主属性調査書(社内用・2026-12-07)。謄本の状況は売主の話なので載せない。 */
export function buildBuyerSurvey(c: BusinessDocContext, o: FormValues): { html: string; rows: ValueRow[] } {
  return buildPartySurvey(c, o, { title: BUYER_SURVEY_TITLE, role: "buyer", label: "買主", form: BUYER_SURVEY_FORM, registry: false });
}
