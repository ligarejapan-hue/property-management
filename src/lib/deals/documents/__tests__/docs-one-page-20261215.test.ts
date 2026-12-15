import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { documentHtml, fitDocumentHtml, fitLevelsOf } from "../layout";
import { renderFormHtml } from "../forms/render";
import { SELLER_SURVEY_FORM } from "../forms/seller-survey";
import { emptyFormValues } from "../forms/values";
import { html } from "../html";
import { BUSINESS_DOCS } from "../registry";
import { BREAKDOWN_MAX, BREAKDOWN_SEE_STATEMENT, breakdownShown } from "../business/receipts";

const src = (f: string) => readFileSync(join(process.cwd(), "src/lib/deals/documents/business", f), "utf8");

describe("2ページになるときだけ字を小さくする段(2026-12-15 発注者)", () => {
  it("普通の形はそのまま・段1=9pt・段2=8.5pt(.doc に class を足すだけ)", () => {
    const doc = documentHtml({ title: "t", body: html`<p>x</p>` });
    expect(fitDocumentHtml(doc, 0)).toBe(doc);
    expect(fitDocumentHtml(doc, 1)).toBe(doc.replace('<body><div class="doc">', '<body><div class="doc fit1">'));
    expect(fitDocumentHtml(doc, 2)).toContain('<body><div class="doc fit2">');
    expect(doc).toContain(".doc.fit1 { font-size: 9pt;");
    expect(doc).toContain(".doc.fit2 { font-size: 8.5pt;");
  });
  it("お客様に渡す書類は 9pt まで・社内用は 8.5pt まで", () => {
    expect(fitLevelsOf(false)).toEqual([0, 1]);
    expect(fitLevelsOf(true)).toEqual([0, 1, 2]);
  });
  it("1枚にする書類と、社内用(8.5pt まで)の書類", () => {
    const one = BUSINESS_DOCS.filter((d) => d.onePage).map((d) => d.key).sort();
    expect(one).toEqual([
      "balance_receipt", "buyer_survey", "checklist_contract", "checklist_settlement", "completion_confirmation", "deposit_receipt", "key_receipt",
      "power_of_attorney", "seller_survey", "settlement_guide", "settlement_guide_parties", "settlement_guide_seller", "settlement_receipt", "settlement_statement",
    ]);
    const internal = BUSINESS_DOCS.filter((d) => d.onePage?.internal).map((d) => d.key).sort();
    expect(internal).toEqual(["buyer_survey", "checklist_contract", "checklist_settlement", "seller_survey"]);
    for (const d of BUSINESS_DOCS.filter((x) => x.onePage)) expect(d.onePage!.message).toMatch(/^1ページに入りません。.+を短くしてから、もう一度出してください$/);
  });
});

describe("属性調査書の詰めた並べ方(2026-12-15 発注者「下線は注意事項以外いらない」)", () => {
  const out = String(renderFormHtml(SELLER_SURVEY_FORM, emptyFormValues(SELLER_SURVEY_FORM), { compact: true, aside: { key: "remarks", html: html`<table class="stamps"></table>` } }));
  it("書き込み欄は下線なし・注意事項だけ枠いっぱいの下線(行の数だけ)", () => {
    expect(out).toContain(".fc .form-blank{border-bottom:none;min-width:30mm}");
    expect(out).toContain(".fc .form-lines .first .form-blank,.fc .form-lines>.form-blank{flex:1;display:block;min-width:0;border-bottom:1px solid #333;height:1.5em}");
    const remarks = out.split('<div class="form-field form-lines">')[1];
    expect(remarks.match(/class="form-blank"/g)?.length).toBe(4);
    expect(out.match(/form-lines/g)?.length).toBeGreaterThanOrEqual(1);
  });
  it("注意事項の右に印の枠(枠のまま)", () => {
    expect(out).toMatch(/<div class="fc-aside"><table class="fc">[\s\S]*注意事項[\s\S]*<\/table><div class="aside"><table class="stamps"><\/table><\/div><\/div>/);
  });
  it("書き込み欄の無い短い項目は2つで1行(個人・法人と共有者)", () => {
    expect(out).toMatch(/<tr><th>個人・法人<\/th><td>[\s\S]*?<\/td><th>共有者<\/th><td>/);
  });
  it("詰めない並べ方(告知書など)は今までどおり", () => {
    const plain = String(renderFormHtml(SELLER_SURVEY_FORM, emptyFormValues(SELLER_SURVEY_FORM)));
    expect(plain).not.toContain('class="fc"');
    expect(plain).toContain('<th style="width:30%">');
  });
});

describe("署名・押印の欄は箱ではなく下線(2026-12-15 発注者「全部の書類」)", () => {
  it("告知書・付帯設備表: 氏名の欄に下線だけ(枠を消す)", () => {
    for (const f of ["disclosure.ts", "equipment.ts"]) expect(src(f)).toContain(".sign th,.sign td{border:none;background:none}.sign td:nth-child(2){border-bottom:1px solid #333}");
  });
  it("媒介契約書: 依頼者・宅建業者の欄は下線だけ", () => {
    expect(src("mediation.ts")).toContain("table.signers th,table.signers td{border:none;border-bottom:1px solid #333;background:none;padding-top:3mm}");
    expect(src("mediation.ts")).toContain('<table class="signers">');
  });
  it("領収書: 署名・押印は下線(箱の rc-sign は無い)", () => {
    expect(src("receipts.ts")).toContain(".rc-sign { display: flex; align-items: flex-end;");
    expect(src("receipts.ts")).not.toContain(".rc-sign { border:");
  });
});

describe("精算金領収書の内訳が長いとき(@codex: 枠の位置が決まった形ははみ出しても2ページにならない)", () => {
  it(`${BREAKDOWN_MAX} 字までは全部・超えたら「精算書のとおり」`, () => {
    expect(breakdownShown(null)).toBeNull();
    expect(breakdownShown("あ".repeat(BREAKDOWN_MAX))).toBe("あ".repeat(BREAKDOWN_MAX));
    expect(breakdownShown("あ".repeat(BREAKDOWN_MAX + 1))).toBe(BREAKDOWN_SEE_STATEMENT);
  });
  it("ひな形は入りきらないと隠さずに伸ばす(overflow:hidden と高さの固定をやめた)", () => {
    expect(src("receipts.ts")).not.toContain("overflow: hidden");
    expect(src("receipts.ts")).toContain(".doc { position: relative; width: 210mm; min-height: 296mm;");
  });
});
