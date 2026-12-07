import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { computeDealCalc } from "../../calc/deal-calc";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_SNAPSHOT } from "../../schemas";
import { DEFAULT_PROPERTY_KINDS } from "../../constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "../../rate-tables";
import { DEFAULT_FUNDING_INPUTS } from "../../funding-schema";
import { DEFAULT_BUSINESS_INPUTS } from "../../business-schema";
import { resolveDealSettings } from "../../settings";
import type { DealPartyView, DealView } from "../../view";
import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import type { BusinessDocContext } from "../business/common";
import { BUYER_SURVEY_FORM } from "../forms/buyer-survey";
import { SELLER_SURVEY_FORM } from "../forms/seller-survey";
import { BENEFICIAL_OWNER_HINT, BENEFICIAL_OWNER_PII_KEYS } from "../forms/corporate";
import { dropHiddenValues, emptyFormValues, formItems, visibleEntries } from "../forms/values";
import { buyerSurveyOptionsSchema, sellerSurveyOptionsSchema } from "../business/seller-survey";
import { PURCHASE_GUIDE } from "../texts/purchase-guide";
import { SALE_GUIDE } from "../texts/sale-guide";
import { defaultMediationGuides } from "../mediation-guides";
import { keepsAllVersions } from "../prune-old-versions";
import { BUSINESS_DOCS, businessDocOf, receiptGroupOf } from "../registry";
import { DEAL_DOC_TYPE_KEYS, dealDocumentTitle } from "../issue";

const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const party = (p: Partial<DealPartyView> & Pick<DealPartyView, "id" | "role" | "name">): DealPartyView => ({
  partyType: "individual", representative: null, address: null, phone: null, shareNum: null, shareDen: null, isSelf: false, sortOrder: 0, version: 1, ...p,
});
const SELLER = party({ id: "p-s", role: "seller", name: "架空 一郎", address: "架空県架空市売主1-1", phone: "090-0000-1111" });
const BUYER = party({ id: "p-b", role: "buyer", name: "架空 花子", address: "架空県架空市買主2-2", phone: "090-0000-2222" });
const CORP_BUYER = party({ id: "p-cb", role: "buyer", name: "架空商事株式会社", partyType: "corporation", address: "架空県架空市本店3-3" });
const BANK = { bankName: "架空銀行", branchName: "架空支店", accountType: "ordinary" as const, accountNumber: "1234567", accountHolder: "カクウ イチロウ" };
const deal: DealView = {
  id: "d", dealNo: "2026-0099", name: "試験", businessType: "brokerage", tradeSide: "both", status: "contracted",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: "prop-1", propertyKind: "building", hasOc: false,
  contractAt: null, contractPlace: null, settlementAt: "2026-12-20T01:00:00.000Z", settlementPlace: "架空銀行 架空支店",
  price: 50_000_000, buildingTax: null, deposit: 3_000_000, taxRateBp: 1000,
  propertySnapshot: { ...EMPTY_SNAPSHOT, buildingName: "試験ハイツ", address: "架空県架空市物件4-4" },
  counterpartyBroker: { company: "架空ホーム株式会社", staff: "架空 仲介", tel: "03-1111-1111" },
  assessments: { rows: [], landRatioBp: 10000 },
  costs: { ...DEFAULT_COSTS, scrivener: { name: "架空司法書士事務所", address: "架空県架空市5-5", tel: "03-2222-2222", staff: "架空 司法" }, registrationFee: 300_000 },
  settlementTerms: DEFAULT_TERMS, leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "", parties: [SELLER, BUYER],
  fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
const company: CompanyProfile = { nameJa: "架空不動産株式会社", license: "架空県知事(1)第00000号", tel: "03-0000-0000", fax: "", email: "", hp: "", address: "架空県架空市3-3" };
const ctx = (d: DealView = deal): BusinessDocContext => {
  const settings = resolveDealSettings(null);
  return {
    deal: d, calc: computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-12-07"),
    settings: { ...settings, bankAccount: BANK as typeof settings.bankAccount }, company, rateRows, today: "2026-12-07", logo: null, seal: null,
    staff: { sales: "架空 営業", ops: null }, registry: { activeRights: 0, caution: null },
  };
};
const doc = (k: string) => businessDocOf(k)!;
const build = (k: string, c: BusinessDocContext, o: Record<string, unknown>) => doc(k).build(c, doc(k).options.parse(o));
const keys = () => BUSINESS_DOCS.map((d) => d.key);

describe("残金決済のご案内を3種類に(2026-12-07)", () => {
  it("売主様・買主様・他関係者用の3つ。key は前のまま(買主様は名前だけ変える)", () => {
    expect(doc("settlement_guide_seller").label).toBe("残金決済のご案内(売主様)");
    expect(doc("settlement_guide").label).toBe("残金決済のご案内(買主様)");
    expect(doc("settlement_guide_parties").label).toBe("残金決済のご案内(他関係者用)");
    for (const k of ["settlement_guide", "settlement_guide_seller", "settlement_guide_parties"]) {
      expect(doc(k).group).toBe("settlement");
      expect(DEAL_DOC_TYPE_KEYS).toContain(k);
    }
    // 発行済みの版の題名も新しい名前で出る(key で結び付く)
    expect(dealDocumentTitle("settlement_guide", "default")).toBe("残金決済のご案内(買主様)");
    expect(dealDocumentTitle("settlement_guide_parties", "default")).toBe("残金決済のご案内(他関係者用)");
  });

  it("他関係者用: 日時・場所・物件・当事者の名前・関係者・当日の流れを載せる", () => {
    const c = ctx();
    const { html } = build("settlement_guide_parties", c, doc("settlement_guide_parties").defaults(c).values);
    for (const w of ["残金決済のご案内", "関係者各位", "試験ハイツ", "架空銀行 架空支店", "架空 一郎 様", "架空 花子 様",
      "架空司法書士事務所", "架空ホーム株式会社", "架空不動産株式会社", "当日の流れ", "ご集合・ご本人確認"]) expect(html).toContain(w);
  });

  it("他関係者用: 口座・精算の内訳・手付金・残代金・当事者の住所や電話は、売買価格のチェックにかかわらず載せない", () => {
    const c = ctx();
    for (const showPrice of [false, true]) {
      const { html, rows } = build("settlement_guide_parties", c, { ...doc("settlement_guide_parties").defaults(c).values, showPrice });
      const text = html + JSON.stringify(rows);
      for (const w of ["1234567", "架空支店 普通", "お振込先", "お受け取りの口座", "手付金", "残代金", "精算金", "諸費用", "お支払額", "お受取額", "登記費用",
        "3,000,000", "300,000", "架空県架空市売主1-1", "架空県架空市買主2-2", "090-0000-1111", "090-0000-2222"]) {
        expect(text).not.toContain(w);
      }
    }
    // 買主様あて(今のまま)には口座と内訳が出る=比べるための確認
    const buyer = build("settlement_guide", c, doc("settlement_guide").defaults(c).values).html;
    expect(buyer).toContain("残代金");
  });

  it("他関係者用: 売買価格はチェックを付けたときだけ載せる(初めは付いていない)", () => {
    const c = ctx();
    const defaults = doc("settlement_guide_parties").defaults(c).values;
    expect(defaults.showPrice).toBe(false);
    expect(build("settlement_guide_parties", c, defaults).html).not.toContain("50,000,000");
    const withPrice = build("settlement_guide_parties", c, { ...defaults, showPrice: true });
    expect(withPrice.html).toContain("売買価格");
    expect(withPrice.html).toContain("50,000,000円");
  });

  it("他関係者用: 宛名・足した関係者・備考は入れたものを出す/当事者以外の住所は司法書士でも載せない", () => {
    const c = ctx();
    const { html } = build("settlement_guide_parties", c, {
      ...doc("settlement_guide_parties").defaults(c).values, addressee: "架空司法書士事務所 御中", others: "架空信用金庫 本店 ご担当 架空様", notes: "駐車場はありません",
    });
    expect(html).toContain("架空司法書士事務所 御中");
    expect(html).toContain("架空信用金庫 本店");
    expect(html).toContain("駐車場はありません");
    expect(html).not.toContain("架空県架空市5-5");
  });
});

describe("手付金の領収書の置き場所(2026-12-07)", () => {
  it("手付金は契約・媒介の書類、残金・精算金は決済の書類", () => {
    expect(doc("deposit_receipt").group).toBe("contract");
    expect(receiptGroupOf("deposit_receipt")).toBe("contract");
    expect(doc("balance_receipt").group).toBe("settlement");
    expect(receiptGroupOf("settlement_receipt")).toBe("settlement");
  });
  it("契約・媒介の書類の並び", () => {
    expect(BUSINESS_DOCS.filter((d) => d.group === "contract").map((d) => d.key)).toEqual([
      "contract_guide", "seller_survey", "buyer_survey", "mediation", "sale_guide", "purchase_guide", "deposit_receipt",
    ]);
  });
  it("発行済みの版の題名は変わらない・全部の版を残す扱いもそのまま", () => {
    expect(dealDocumentTitle("deposit_receipt", "default")).toBe("手付金領収書");
    expect(keepsAllVersions("deposit_receipt")).toBe(true);
  });
});

describe("買主属性調査書(社内用・2026-12-07)", () => {
  it("買主がいる取引だけ・売主の次・前回の入力を引き継ぐ・謄本は読まない", () => {
    expect(keys().indexOf("buyer_survey")).toBe(keys().indexOf("seller_survey") + 1);
    const d = doc("buyer_survey");
    expect(d.label).toBe("買主属性調査書(社内用)");
    expect(d.group).toBe("contract");
    expect(d.remember).toBe(true);
    expect(d.usesRegistry).toBeFalsy();
    expect(d.applies(ctx())).toBe(true);
    expect(d.applies(ctx({ ...deal, parties: [SELLER] }))).toBe(false);
    expect(dealDocumentTitle("buyer_survey", "default")).toBe("買主属性調査書(社内用)");
  });
  it("項目: 区切り・鍵が重ならない・非居住者は無い・買主に合う項目がある", () => {
    const titles = BUYER_SURVEY_FORM.entries.filter((e) => e.kind === "section").map((e) => (e as { title: string }).title);
    expect(titles).toEqual(["1. 買主のこと", "2. 確認したこと", "3. 購入の目的と資金", "4. 購入後のこと", "5. 注意事項",
      "6. 法人の確認(犯罪収益移転防止法の取引時確認)", "7. 実質的支配者の確認(法人のとき)"]);
    const ks = formItems(BUYER_SURVEY_FORM).flatMap((i) => [i.key, ...(i.fields ?? []).map((f) => f.key)]);
    expect(new Set(ks).size).toBe(ks.length);
    const labels = JSON.stringify(BUYER_SURVEY_FORM);
    expect(labels).not.toContain("非居住者");
    for (const w of ["職業", "取引の目的", "資金の出どころ", "自己資金", "ローン", "共有者", "反社会的勢力"]) expect(labels).toContain(w);
  });
  it("初期値: 個人・法人と共有者だけ取引の買主から", () => {
    expect(doc("buyer_survey").defaults(ctx()).values).toMatchObject({ buyerType: "individual", coOwners: "no" });
    expect(doc("buyer_survey").defaults(ctx({ ...deal, parties: [SELLER, CORP_BUYER] })).values).toMatchObject({ buyerType: "corporation" });
  });
  it("組み立て: 題名・買主の名前と住所(社内用)・謄本の状況は載せない・空欄の □", () => {
    const { html, rows } = build("buyer_survey", ctx(), emptyFormValues(BUYER_SURVEY_FORM));
    expect(html).toContain("買主属性調査書(社内用)");
    expect(html).toContain("架空 花子 様");
    expect(html).toContain("社内用の書類です");
    expect(html).not.toContain("謄本の登記の状況");
    expect(html).toContain("□");
    expect(rows[0]).toEqual({ label: "書類", value: "買主属性調査書(社内用)" });
  });
  it("職業は個人のときだけ出す", () => {
    const v = (t: string | null) => ({ ...emptyFormValues(BUYER_SURVEY_FORM), buyerType: t });
    const has = (t: string | null) => visibleEntries(BUYER_SURVEY_FORM, v(t)).some((e) => e.kind === "item" && e.key === "occupation");
    expect(has("individual")).toBe(true);
    expect(has("corporation")).toBe(false);
  });
});

describe("実質的支配者の確認(法人のときだけ・2026-12-07)", () => {
  const cases = [
    { name: "売主", key: "seller_survey", form: SELLER_SURVEY_FORM, typeKey: "sellerType", schema: sellerSurveyOptionsSchema },
    { name: "買主", key: "buyer_survey", form: BUYER_SURVEY_FORM, typeKey: "buyerType", schema: buyerSurveyOptionsSchema },
  ];
  const filled = (form: typeof SELLER_SURVEY_FORM, typeKey: string, type: string | null) => ({
    ...emptyFormValues(form), [typeKey]: type,
    bo1Reason: "votes", bo1Kana: "カクウ タロウ", bo1Name: "架空 太郎", bo1Address: "架空県架空市支配者9-9", bo1Birth: "1970年1月1日", bo1Relation: "株主",
    corpBusiness: "realEstate", highRisk: "yes", assets: ["balanceSheet"],
  });
  for (const t of cases) {
    it(`${t.name}: 法人のときだけ法人の欄と実質的支配者の欄が出る(個人・未選択では出ない)`, () => {
      const c = ctx({ ...deal, parties: [SELLER, BUYER] });
      const corp = build(t.key, c, filled(t.form, t.typeKey, "corporation")).html;
      for (const w of ["法人の確認", "実質的支配者の確認", "架空 太郎", "架空県架空市支配者9-9", "外国PEPs", "FAX", "法人との関係", "フリガナ", "資産・収入の状況", "判定の順番"]) {
        expect(corp).toContain(w);
      }
      for (const type of ["individual", null]) {
        const html = build(t.key, c, filled(t.form, t.typeKey, type)).html;
        for (const w of ["実質的支配者", "法人の確認", "架空 太郎", "架空県架空市支配者9-9"]) expect(html).not.toContain(w);
      }
    });
    it(`${t.name}: 個人のときは実質的支配者の氏名・住所・生年月日を控え(入力の写し)に残さない`, () => {
      const parsed = t.schema.parse(filled(t.form, t.typeKey, "individual"));
      for (const k of BENEFICIAL_OWNER_PII_KEYS) expect(parsed[k]).toBeNull();
      expect(parsed.corpBusiness).toBeNull();
      expect(parsed.highRisk).toBeNull();
      expect(parsed.assets).toEqual([]);
      // 法人のときは残す
      const corp = t.schema.parse(filled(t.form, t.typeKey, "corporation"));
      expect(corp.bo1Name).toBe("架空 太郎");
    });
    it(`${t.name}: 資産・収入の状況は、ハイリスク取引に「あたる」のときだけ出す`, () => {
      const has = (hr: string | null) => visibleEntries(t.form, { ...filled(t.form, t.typeKey, "corporation"), highRisk: hr })
        .some((e) => e.kind === "item" && e.key === "assets");
      expect(has("yes")).toBe(true);
      expect(has("no")).toBe(false);
      expect(has(null)).toBe(false);
      expect(dropHiddenValues(t.form, { ...filled(t.form, t.typeKey, "corporation"), highRisk: "no" }).assets).toEqual([]);
    });
  }
  it("説明文: 判定の順番・資本多数決でない法人は①と②が「又は」・国等は取引の目的と事業の内容も不要", () => {
    const hint = BENEFICIAL_OWNER_HINT.join("\n");
    expect(hint).toContain("50%超を持つ個人がいれば、その人だけ");
    expect(hint).toContain("法人の収益総額の25%超の配当を受ける個人、又は");
    expect(hint).toContain("実質的支配者・取引の目的・事業の内容の確認は要りません");
    expect(hint).toContain("直接・間接");
    expect(hint).toContain("株主名簿・有価証券報告書");
  });
  it("売主・買主の属性調査書は全部の版を残す(確認記録の7年保存)・ほかの書類は最新版だけ", () => {
    expect(keepsAllVersions("seller_survey")).toBe(true);
    expect(keepsAllVersions("buyer_survey")).toBe(true);
    expect(keepsAllVersions("settlement_guide_parties")).toBe(false);
    expect(keepsAllVersions("mediation")).toBe(false);
  });
});

describe("媒介契約の前の説明書(購入用・2026-12-07)", () => {
  it("買主側・両手の仲介の取引だけ・売却用の次", () => {
    const d = doc("purchase_guide");
    expect(d.label).toBe("媒介契約の前の説明書(購入用)");
    expect(keys().indexOf("purchase_guide")).toBe(keys().indexOf("sale_guide") + 1);
    expect(d.applies(ctx({ ...deal, tradeSide: "buyer" }))).toBe(true);
    expect(d.applies(ctx({ ...deal, tradeSide: "both" }))).toBe(true);
    expect(d.applies(ctx({ ...deal, tradeSide: "seller" }))).toBe(false);
    expect(d.applies(ctx({ ...deal, businessType: "resale", tradeSide: "buyer" }))).toBe(false);
    expect(dealDocumentTitle("purchase_guide", "default")).toBe("媒介契約の前の説明書(購入用)");
  });
  it("文面は全宅連の原本(179_baikaijizen_konyu.pdf)のまま", () => {
    expect(PURCHASE_GUIDE.source).toBe("179_baikaijizen_konyu.pdf");
    expect(PURCHASE_GUIDE.title).toBe("不動産の購入を検討される皆様へ（購入の媒介委託者用）");
    expect(PURCHASE_GUIDE.intro[0]).toBe("不動産の購入の媒介契約とは、宅地建物取引業者が不動産を購入しようとする者又は売買契約の当事者の双方との間で締結する契約で、宅地建物取引業者が不動産売買の当事者の間に立って、売買契約の成立に向けてあっせんすることを内容とします。");
    expect(PURCHASE_GUIDE.intro.slice(2)).toEqual(SALE_GUIDE.intro.slice(2));
    expect(PURCHASE_GUIDE.sale).toEqual(["ⅰ　物件紹介", "ⅱ　媒介契約の締結と書面の交付", "ⅲ　売買の相手方との交渉", "ⅳ　重要事項等の説明", "ⅴ　売買契約の締結と書面の交付", "ⅵ　決済、引渡し　等"]);
    expect(PURCHASE_GUIDE.related).toHaveLength(10);
    expect(PURCHASE_GUIDE.related[5]).toBe("ⅵ　ローンの設定");
    expect(PURCHASE_GUIDE.related[9]).toBe("ⅹ　リフォーム相談　等");
  });
  it("組み立て: 文面・会社名・担当", () => {
    const { html } = build("purchase_guide", ctx(), {});
    expect(html).toContain("不動産の購入を検討される皆様へ");
    expect(html).toContain("＜不動産購入の流れ＞");
    expect(html).toContain("架空不動産株式会社");
    expect(html).toContain("担当 架空 営業");
  });
});

describe("媒介契約書を出すときの説明書の確認(2026-12-07)", () => {
  const both = ["sale_guide", "purchase_guide"];
  it("売却=売却用・購入=購入用・交換=両方。出せない説明書は選ばない", () => {
    expect(defaultMediationGuides("sale", both)).toEqual(["sale_guide"]);
    expect(defaultMediationGuides("purchase", both)).toEqual(["purchase_guide"]);
    expect(defaultMediationGuides("exchange", both)).toEqual(["sale_guide", "purchase_guide"]);
    expect(defaultMediationGuides("purchase", ["sale_guide"])).toEqual([]);
    expect(defaultMediationGuides(null, both)).toEqual([]);
  });
  it("画面: 媒介契約書の小窓に確認があり、媒介契約書を出せたあとに説明書を続けて出す", () => {
    const src = readFileSync(join(process.cwd(), "src/components/deals/business-docs-section.tsx"), "utf8");
    expect(src).toContain("媒介契約の前の説明書も一緒に発行しますか？");
    expect(src).toMatch(/issueDocument\(dealId, doc\.docType, version, options\);[\s\S]*?doc\.docType === "mediation"[\s\S]*?issueDocument\(dealId, g\.docType, version\)/);
    expect(src).toContain("売買価格を載せる");
  });
});
