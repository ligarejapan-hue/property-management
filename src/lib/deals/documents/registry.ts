import { z } from "zod";
import type { BusinessDocContext, ValueRow, ValueTable } from "./business/common";
import { partiesOf, type Choice } from "./business/common";
import { buildSettlementStatement } from "./business/settlement-statement";
import {
  DEFAULT_BELONGINGS, buildSellerSettlementGuide, buildSettlementGuide, defaultBrokeragePayee, defaultCancellationNotice, defaultPayee, defaultReceiveTo, defaultSellerBelongings, defaultSellerCosts,
  sellerGuideOptionsSchema, settlementGuideOptionsSchema,
} from "./business/settlement-guide";
import {
  RECEIPT_KINDS, buildReceipt, issuerChoices, partyReceiptNotes, receiptAmount, receiptIssuerBlocking, receiptOptionsSchema, receiptSides,
  type IssuerChoice, type ReceiptKind,
} from "./business/receipts";
import { POA_MATTERS, buildPowerOfAttorney, poaChoices, poaOptionsSchema } from "./business/power-of-attorney";
import { buildKeyReceipt, keyReceiptOptionsSchema, keyReceiverChoices } from "./business/key-receipt";
import {
  buildHandoverChecklist, buildLandlordChangeNotice, buildOcPurchaseConsult, buildTenantSurvey, landlordChangeDefaults,
  landlordChangeOptionsSchema, occupiedLeases,
} from "./business/oc-docs";
import {
  buildDepositHandover, buildManagerChangeNotice, buildRentRoll, managerNoticeMissing, managerNoticeOptionsSchema, rentRollOptionsSchema,
} from "./business/oc-transfer-docs";
import { buildChecklistDoc, checklistDefaults, checklistMissing, checklistOptionsSchema } from "./business/checklist-doc";
import {
  addresseeChoices, addresseeMissingChoices, buildContractGuide, contractGuideMissing, contractGuideOptionsSchema, defaultAddressee, defaultContractBelongings,
} from "./business/contract-guide";
import type { FormDef } from "./forms/types";
import { SELLER_SURVEY_FORM } from "./forms/seller-survey";
import { MEDIATION_FORM } from "./forms/mediation";
import { buildMediation, mediationClientMissing, mediationDefaults, mediationMissing } from "./business/mediation";
import { buildPurchaseGuide, buildSaleGuide } from "./business/sale-guide";
import { DISCLOSURE_FORM } from "./forms/disclosure";
import { buildDisclosure, disclosureDefaults, disclosureMissing } from "./business/disclosure";
import { EQUIPMENT_FORM } from "./forms/equipment";
import { buildEquipment, equipmentApplies, equipmentDefaults, equipmentMissing } from "./business/equipment";
import { formValuesSchema } from "./forms/schema";
import {
  BUYER_SURVEY_TITLE, SELLER_SURVEY_TITLE, buildBuyerSurvey, buildSellerSurvey, buyerSurveyDefaults, buyerSurveyMissing, buyerSurveyOptionsSchema,
  sellerSurveyDefaults, sellerSurveyMissing, sellerSurveyOptionsSchema,
} from "./business/seller-survey";
import { BUYER_SURVEY_FORM } from "./forms/buyer-survey";
import { buildPartiesSettlementGuide, partiesGuideDefaults, partiesGuideOptionsSchema } from "./business/settlement-guide-parties";
import {
  buildPrepChecklist, defaultPrepKind, prepChecklistMissing, prepChecklistOptionsSchema, prepKindChoices,
} from "./business/prep-checklist";
import { buildCompletion, completionMissing, completionOptionsSchema, defaultHandover } from "./business/completion";
import type { ChecklistPhase } from "../checklist";

/**
 * 業務書類の一覧表(設計 §4.1・計画 段5a)。書類ごとに1行:
 * 出す条件・必要な項目(空欄の名前を返す)・発行のときに選ぶもの(形・初期値・選べる値)・組み立て。
 * 書類を足すときは、組み立ての関数を1つとこの表の1行を足す。
 */
export interface BusinessDocDef {
  key: string;
  label: string;
  /** 書類タブのまとまり(契約・媒介の書類/決済の書類/そのほかの書類/OC の書類/書類確認書)。 */
  group: "contract" | "settlement" | "other" | "oc" | "checklist";
  /** 前回発行したときの入力を、次の発行の初めの値にする(設計 第2段階 §3.2)。 */
  remember?: boolean;
  /**
   * 前回の入力を、この欄(key)の値ごとに分けて覚える(両手の取引の売主様用・買主様用・発注者決定 2026-10-29)。
   * 初めの値は、初めの値の key と同じ値で出した、いちばん新しい入力(買主様用を出した後も売主様用から始める)。
   * 小窓で key を values のほかの値に切り替えたら、その値で出した前回の入力(無ければ初めの値)に入れ替える。
   * 無い書類は、いちばん新しい発行の入力を使う。合うものが無ければ初めの値のまま。
   */
  rememberBy?: { key: string; values: readonly string[] };
  /** rememberBy の値ごとに変わる初めの値(小窓で宛先などを切り替えたときに使う)。 */
  defaultsFor?(c: BusinessDocContext, value: string): Record<string, unknown>;
  /** 発行の出し分け(履歴の題名と版の数え方・issue.ts の variants の鍵)。無ければ default。 */
  variantOf?(options: Record<string, unknown>): string;
  /** 謄本の登記の状況を使う(発行のときにも謄本を読む・書類確認書と同じ読み方)。 */
  usesRegistry?: boolean;
  /** 項目の表(入力画面と PDF をこの表から作る・設計 第2段階 §3.3)。画面へそのまま渡す。 */
  form?: FormDef;
  /** この取引で出せるか(書類タブに出すか)。 */
  applies(c: BusinessDocContext): boolean;
  /** 必要な項目のうち空欄のもの(出す前の確認に出す)。values = 画面に渡す初めの値(前回の入力を含む)。 */
  missing(c: BusinessDocContext, values?: Record<string, unknown>): string[];
  /** 空欄のままでは組み立てられない項目(「空欄のまま出す」を止める・最終レビュー)。 */
  blocking(c: BusinessDocContext): string[];
  options: z.ZodType<Record<string, unknown>>;
  /** 発行のときに選ぶものの初期値と選べる値(画面に渡す)。 */
  defaults(c: BusinessDocContext): { values: Record<string, unknown>; issuers?: IssuerChoice[]; choices?: Record<string, Choice[]> };
  /**
   * 1ページだけの書類(2026-12-15 発注者「A4 1枚に」「2ページになるときだけ文字を小さく」)。
   * 発行の道が普通の形 → 9pt →(社内用 internal は)8.5pt の順に作り、それでも 2 ページ以上なら message で断る。
   */
  onePage?: { message: string; internal?: boolean; /** A4 で入らなければ A3 1枚(準備チェックリスト・2026-12-15 発注者)。 */ a3?: boolean };
  /**
   * 組み立て。html = PDF にするもの(詰め方の段は発行の道が付ける)。maxPages=onePage の書類で認める枚数(既定 1・法人の属性調査書だけ 2)。
   * htmlWithoutDetails = onePage の書類で、html が1ページに入らないときに使う、付け足しの内訳を外した形(精算書の部屋ごとの内訳)。
   */
  build(c: BusinessDocContext, options: Record<string, unknown>): { html: string; rows: ValueRow[]; issuerName?: string; maxPages?: number; htmlWithoutDetails?: string; /** Excel の2枚目の一覧の表。 */ table?: ValueTable };
}

const emptyOptions = z.object({}).strict();
const mediationOptionsSchema = formValuesSchema(MEDIATION_FORM);
const disclosureOptionsSchema = formValuesSchema(DISCLOSURE_FORM);
const equipmentOptionsSchema = formValuesSchema(EQUIPMENT_FORM);
const need = (pairs: [string, unknown][]) => pairs.filter(([, v]) => v === null || v === undefined || v === "").map(([k]) => k);
const hasParty = (c: BusinessDocContext, role: "seller" | "buyer") => (partiesOf(c.deal, role).length ? "ok" : null);
/** 仲介の取引で取引態様が空=当社の顧客が分からない=仲介手数料を載せない(出す前の確認で知らせる・2026-12-15)。 */
const needTradeSide = (c: BusinessDocContext): [string, unknown][] => (c.deal.businessType === "brokerage" ? [["取引態様", c.deal.tradeSide]] : []);
/** お支払い先の初期値は、当社がその相手から仲介手数料を受け取るときだけ渡す(無ければ小窓に欄を出さない)。 */
const brokeragePayeeDefault = (c: BusinessDocContext, side: "seller" | "buyer") => {
  const v = defaultBrokeragePayee(c, side);
  return v === null ? {} : { brokeragePayee: v };
};
const ONE_PAGE_MESSAGE = "1ページに入りません。諸費用の行・お持ちいただくもの・振込先の文を短くしてから、もう一度出してください";
/** 1ページに入らないときの文(書類ごとに、何を短くすればよいか・2026-12-15 発注者「A4 1枚に」)。 */
const tooLong = (what: string) => `1ページに入りません。${what}を短くしてから、もう一度出してください`;

/** 賃借人のいる部屋が無ければ、お知らせ・調査書は組み立てられない(空のページになる)。 */
const needTenants = (c: BusinessDocContext) => (occupiedLeases(c).length ? [] : ["賃借人(賃貸条件)"]);

const needLeases = (c: BusinessDocContext) => (c.deal.leases.length ? [] : ["賃貸条件"]);

/** OC ありの取引だけに出す書類(選ぶもの無し。お知らせは上書きする)。 */
function ocDef(key: string, label: string, d: Pick<BusinessDocDef, "missing" | "blocking" | "build">): BusinessDocDef {
  return { key, label, group: "oc", applies: (c) => c.deal.hasOc, options: emptyOptions, defaults: () => ({ values: {} }), ...d };
}

/** 書類確認書(契約時・決済時・計画 段5c-1)。どの取引でも出す。止める項目は無い(空欄は「—」で出す)。 */
function checklistDef(phase: ChecklistPhase, key: string, label: string): BusinessDocDef {
  return {
    key, label, group: "checklist", applies: () => true,
    // 項目は取引の設定で100個まで足せる=全部は入らない(社内用=8.5pt まで詰める)。
    onePage: { message: tooLong("取引の設定の書類確認書の項目・注意事項"), internal: true },
    missing: (c) => checklistMissing(phase, c), blocking: () => [],
    options: checklistOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => checklistDefaults(phase, c),
    build: (c, o) => buildChecklistDoc(phase, c, checklistOptionsSchema.parse(o)),
  };
}

/** 手付金の領収書は契約のときに渡すので「契約・媒介の書類」に置く(残金・精算金は決済の書類・2026-12-07 発注者)。 */
export const receiptGroupOf = (kind: ReceiptKind): BusinessDocDef["group"] => (kind === "deposit_receipt" ? "contract" : "settlement");

function receiptDef(kind: ReceiptKind): BusinessDocDef {
  return {
    key: kind,
    label: RECEIPT_KINDS[kind].label,
    onePage: { message: tooLong("物件の名前・住所") },
    group: receiptGroupOf(kind),
    // 精算金は差引が 0 のときは出さない(計画の読み替え 8)。手付金・残金はいつも出す(金額が無ければ確認に出す)。
    applies: (c) => kind !== "settlement_receipt" || receiptSides(kind, c) !== null,
    missing: (c) => need([
      [`${RECEIPT_KINDS[kind].purpose}の金額`, receiptAmount(kind, c)], ["売主", hasParty(c, "seller")], ["買主", hasParty(c, "buyer")],
    ]),
    // 手付金・残金は売主の当事者がいなければ出せない(自社では出さない・2026-11-06 発注者)。
    blocking: (c) => [...need([[`${RECEIPT_KINDS[kind].purpose}の金額`, receiptAmount(kind, c)]]), ...receiptIssuerBlocking(kind, c)],
    options: receiptOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => {
      const { choices, initial } = issuerChoices(kind, c);
      // 売主の当事者が出すときだけ空欄で出る部分の知らせ(画面は自社を選んでいる間は出さない・止めない)。
      const partyNotes = partyReceiptNotes(kind, c).map((n) => ({ value: n, label: n }));
      return { values: { issuer: initial, exempt: null, receivedOn: null }, issuers: choices, ...(partyNotes.length ? { choices: { partyNotes } } : {}) };
    },
    build: (c, o) => {
      const r = buildReceipt(kind, c, receiptOptionsSchema.parse(o));
      return { html: r.html, rows: r.rows, issuerName: r.issuerLabel };
    },
  };
}

export const BUSINESS_DOCS: BusinessDocDef[] = [
  {
    key: "contract_guide",
    label: "契約のご案内",
    group: "contract",
    remember: true,
    rememberBy: { key: "addressee", values: ["seller", "buyer"] },
    variantOf: (o) => (o.addressee === "buyer" ? "buyer" : "seller"),
    applies: () => true,
    missing: (c, v) => contractGuideMissing(c, v?.addressee),
    blocking: () => [],
    options: contractGuideOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({
      values: { addressee: defaultAddressee(c), belongings: defaultContractBelongings(c), notes: null },
      choices: { addressee: addresseeChoices(c), addresseeMissing: addresseeMissingChoices(c) },
    }),
    // お持ちいただくものは宛先の当事者(法人・代理人)で変わる。
    defaultsFor: (c, v) => ({ belongings: defaultContractBelongings(c, v === "buyer" ? "buyer" : "seller") }),
    build: (c, o) => buildContractGuide(c, contractGuideOptionsSchema.parse(o)),
  },
  {
    key: "seller_survey",
    onePage: { message: tooLong("書き込んだ文"), internal: true },
    label: SELLER_SURVEY_TITLE,
    group: "contract",
    remember: true,
    usesRegistry: true,
    form: SELLER_SURVEY_FORM,
    applies: (c) => partiesOf(c.deal, "seller").length > 0,
    missing: (c) => sellerSurveyMissing(c),
    blocking: () => [],
    options: sellerSurveyOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({ values: sellerSurveyDefaults(c) }),
    build: (c, o) => buildSellerSurvey(c, sellerSurveyOptionsSchema.parse(o)),
  },
  {
    key: "buyer_survey",
    onePage: { message: tooLong("書き込んだ文"), internal: true },
    label: BUYER_SURVEY_TITLE,
    group: "contract",
    remember: true,
    form: BUYER_SURVEY_FORM,
    applies: (c) => partiesOf(c.deal, "buyer").length > 0,
    missing: (c) => buyerSurveyMissing(c),
    blocking: () => [],
    options: buyerSurveyOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({ values: buyerSurveyDefaults(c) }),
    build: (c, o) => buildBuyerSurvey(c, buyerSurveyOptionsSchema.parse(o)),
  },
  {
    key: "mediation",
    label: "媒介契約書",
    group: "contract",
    remember: true,
    // 依頼の内容の初め(売主側・両手=売却・買主側=購入)と同じ分の前回の入力から始める。
    rememberBy: { key: "requestKind", values: ["sale", "purchase", "exchange"] },
    variantOf: (o) => {
      const kind = o.kind === "general" || o.kind === "dedicated" ? o.kind : "exclusive";
      return o.requestKind === "sale" || o.requestKind === "purchase" || o.requestKind === "exchange" ? `${kind}_${o.requestKind}` : kind;
    },
    form: MEDIATION_FORM,
    applies: (c) => c.deal.businessType === "brokerage",
    missing: (c, v) => mediationMissing(c, v),
    blocking: () => [],
    options: mediationOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({ values: mediationDefaults(c), choices: { clientMissing: mediationClientMissing(c) } }),
    build: (c, o) => buildMediation(c, mediationOptionsSchema.parse(o)),
  },
  {
    key: "sale_guide",
    label: "媒介契約の前の説明書(売却用)",
    group: "contract",
    applies: (c) => c.deal.businessType === "brokerage" && (c.deal.tradeSide === "seller" || c.deal.tradeSide === "both"),
    missing: () => [],
    blocking: () => [],
    options: emptyOptions,
    defaults: () => ({ values: {} }),
    build: (c) => buildSaleGuide(c),
  },
  {
    key: "purchase_guide",
    label: "媒介契約の前の説明書(購入用)",
    group: "contract",
    applies: (c) => c.deal.businessType === "brokerage" && (c.deal.tradeSide === "buyer" || c.deal.tradeSide === "both"),
    missing: () => [],
    blocking: () => [],
    options: emptyOptions,
    defaults: () => ({ values: {} }),
    build: (c) => buildPurchaseGuide(c),
  },
  receiptDef("deposit_receipt"),
  {
    key: "settlement_statement",
    onePage: { message: tooLong("精算のその他の行") },
    label: "精算書",
    group: "settlement",
    applies: () => true,
    missing: (c) => need([
      ["決済日時", c.deal.settlementAt], ["売買価格", c.deal.price], ["売主", hasParty(c, "seller")], ["買主", hasParty(c, "buyer")],
    ]),
    blocking: () => [],
    options: emptyOptions,
    defaults: () => ({ values: {} }),
    build: (c) => buildSettlementStatement(c),
  },
  {
    // key は前のまま(発行済みの版・控えとの結び付きを変えない)。名前だけ「(買主様)」に(2026-12-07 発注者)。
    key: "settlement_guide",
    label: "残金決済のご案内(買主様)",
    group: "settlement",
    applies: () => true,
    missing: (c) => need([
      ["決済日時", c.deal.settlementAt], ["決済場所", c.deal.settlementPlace], ["売買価格", c.deal.price], ["買主", hasParty(c, "buyer")], ...needTradeSide(c),
    ]),
    blocking: () => [],
    onePage: { message: ONE_PAGE_MESSAGE },
    options: settlementGuideOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({
      values: { payee: defaultPayee(c), belongings: DEFAULT_BELONGINGS, registrationFee: c.deal.costs.registrationFee ?? null, ...brokeragePayeeDefault(c, "buyer") },
    }),
    build: (c, o) => buildSettlementGuide(c, settlementGuideOptionsSchema.parse(o)),
  },
  {
    key: "settlement_guide_seller",
    label: "残金決済のご案内(売主様)",
    group: "settlement",
    applies: () => true,
    missing: (c) => need([
      ["決済日時", c.deal.settlementAt], ["決済場所", c.deal.settlementPlace], ["売買価格", c.deal.price], ["売主", hasParty(c, "seller")], ...needTradeSide(c),
    ]),
    blocking: () => [],
    onePage: { message: ONE_PAGE_MESSAGE },
    options: sellerGuideOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({
      values: {
        costs: defaultSellerCosts(c), receiveTo: defaultReceiveTo(c), belongings: defaultSellerBelongings(c), cancellationNotice: defaultCancellationNotice(c),
        ...brokeragePayeeDefault(c, "seller"),
      },
    }),
    build: (c, o) => buildSellerSettlementGuide(c, sellerGuideOptionsSchema.parse(o)),
  },
  {
    key: "settlement_guide_parties",
    onePage: { message: tooLong("宛名・当日の流れ・関係者の行") },
    label: "残金決済のご案内(他関係者用)",
    group: "settlement",
    remember: true,
    applies: () => true,
    missing: (c) => need([["決済日時", c.deal.settlementAt], ["決済場所", c.deal.settlementPlace]]),
    blocking: () => [],
    options: partiesGuideOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({ values: partiesGuideDefaults(c) }),
    build: (c, o) => buildPartiesSettlementGuide(c, partiesGuideOptionsSchema.parse(o)),
  },
  receiptDef("balance_receipt"),
  receiptDef("settlement_receipt"),
  {
    key: "completion_confirmation",
    onePage: { message: tooLong("お引き渡し完了したものの行") },
    label: "取引完了確認書",
    group: "settlement",
    remember: true,
    applies: () => true,
    missing: (c) => completionMissing(c),
    blocking: () => [],
    options: completionOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({ values: { handover: defaultHandover(c) } }),
    build: (c, o) => buildCompletion(c, completionOptionsSchema.parse(o)),
  },
  {
    key: "power_of_attorney",
    onePage: { message: tooLong("その他の委任する事項") },
    label: "委任状",
    group: "other",
    applies: () => true,
    missing: (c) => need([["物件", c.deal.propertySnapshot.address || c.deal.propertySnapshot.buildingName]]),
    blocking: (c) => (poaChoices(c).initialPrincipal ? [] : ["委任する人(売主・買主)"]),
    options: poaOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => {
      const ch = poaChoices(c);
      return {
        values: { principal: ch.initialPrincipal, agent: "self", matters: [], otherMatter: null, signedOn: null },
        choices: { principal: ch.principal, agent: ch.agent, matters: Object.entries(POA_MATTERS).map(([value, label]) => ({ value, label })) },
      };
    },
    build: (c, o) => buildPowerOfAttorney(c, poaOptionsSchema.parse(o)),
  },
  {
    key: "key_receipt",
    onePage: { message: tooLong("鍵の行") },
    label: "鍵受領書",
    group: "other",
    applies: () => true,
    missing: (c) => need([["売主", hasParty(c, "seller")], ["買主", hasParty(c, "buyer")]]),
    blocking: () => [],
    options: keyReceiptOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => {
      const { choices, initial } = keyReceiverChoices(c);
      // 鍵の行は取引の物件タブの「鍵」で記録した内容(無ければ空=小窓で1行目を空けて出す・2026-11-26 発注者)。
      return { values: { receiver: initial, keys: c.deal.keys ?? [], receivedOn: null }, choices: { receiver: choices } };
    },
    build: (c, o) => buildKeyReceipt(c, keyReceiptOptionsSchema.parse(o)),
  },
  ocDef("oc_purchase_consult", "仕入相談表", {
    missing: (c) => need([["売買価格", c.deal.price], ["賃貸条件", c.deal.leases.length ? "ok" : null]]),
    blocking: () => [],
    build: (c) => buildOcPurchaseConsult(c),
  }),
  ocDef("tenant_survey", "賃借人属性調査書", { missing: () => [], blocking: needTenants, build: (c) => buildTenantSurvey(c) }),
  {
    ...ocDef("landlord_change_notice", "賃貸人変更のお知らせ", {
      missing: (c) => need([["決済日時(変更日)", c.deal.settlementAt], ["売主", hasParty(c, "seller")], ["買主", hasParty(c, "buyer")]]),
      blocking: needTenants,
      build: (c, o) => buildLandlordChangeNotice(c, landlordChangeOptionsSchema.parse(o)),
    }),
    options: landlordChangeOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({ values: landlordChangeDefaults(c) }),
  },
  ocDef("handover_checklist", "引継書類チェックリスト", {
    missing: (c) => need([["賃貸条件", c.deal.leases.length ? "ok" : null]]),
    blocking: () => [],
    build: (c) => buildHandoverChecklist(c),
  }),
  {
    ...ocDef("rent_roll", "レントロール", { missing: () => [], blocking: needLeases, build: (c, o) => buildRentRoll(c, rentRollOptionsSchema.parse(o)) }),
    options: rentRollOptionsSchema as z.ZodType<Record<string, unknown>>,
    // 名前を出すかは毎回選ぶ(前回の選び方を覚えない)。名前の有無で版を分ける(お客様・銀行に渡した控えを残す)。
    defaults: () => ({ values: { showTenant: false } }),
    variantOf: (o) => (o.showTenant ? "with_tenant" : "default"),
  },
  {
    ...ocDef("manager_change_notice", "管理会社への通知", {
      missing: (c) => [...need([["決済日時(変更日)", c.deal.settlementAt], ["売主", hasParty(c, "seller")], ["買主", hasParty(c, "buyer")]]), ...managerNoticeMissing(c)],
      blocking: needLeases,
      build: (c, o) => buildManagerChangeNotice(c, managerNoticeOptionsSchema.parse(o)),
    }),
    options: managerNoticeOptionsSchema as z.ZodType<Record<string, unknown>>,
    // 変更日と送金先の初めの値は、賃貸人変更のお知らせと同じ。
    defaults: (c) => ({ values: landlordChangeDefaults(c) }),
  },
  ocDef("deposit_handover", "敷金の引継ぎ確認書", {
    missing: (c) => need([["決済日時(引継ぎの日)", c.deal.settlementAt], ["売主", hasParty(c, "seller")], ["買主", hasParty(c, "buyer")]]),
    blocking: (c) => (c.deal.leases.some((l) => l.deposit > 0) ? [] : ["預り敷金(賃貸条件)"]),
    build: (c) => buildDepositHandover(c),
  }),
  checklistDef("contract", "checklist_contract", "書類確認書(契約時)"),
  checklistDef("settlement", "checklist_settlement", "書類確認書(決済時)"),
  {
    key: "prep_checklist",
    label: "準備チェックリスト",
    group: "checklist",
    // A4 1枚に(入らなければ字を小さく)・それでも入らなければ A3 1枚(2026-12-15 発注者「A４で１枚に。できない場合A3１枚にして」)
    onePage: { message: tooLong("取引の設定の準備チェックリストの項目・注意事項"), internal: true, a3: true },
    applies: () => true,
    missing: (c) => prepChecklistMissing(c),
    blocking: () => [],
    options: prepChecklistOptionsSchema as z.ZodType<Record<string, unknown>>,
    defaults: (c) => ({ values: { kind: defaultPrepKind(c) }, choices: { kind: prepKindChoices() } }),
    build: (c, o) => buildPrepChecklist(c, prepChecklistOptionsSchema.parse(o)),
  },
];

export const BUSINESS_DOC_KEYS = BUSINESS_DOCS.map((d) => d.key);
export const businessDocOf = (key: string) => BUSINESS_DOCS.find((d) => d.key === key) ?? null;

/**
 * 物件状況確認書(告知書)・付帯設備表。2026-11-05 発注者「取引の書類に不要」で書類タブ(BUSINESS_DOCS)から外した。
 * 文面と入力欄は残してある。戻すときは BUSINESS_DOCS の媒介契約の前の説明書の次に足す。
 */
export const DISCLOSURE_DOC: BusinessDocDef = {
  key: "disclosure",
  label: "物件状況確認書(告知書)",
  group: "contract",
  remember: true,
  form: DISCLOSURE_FORM,
  applies: () => true,
  missing: (c) => disclosureMissing(c),
  blocking: () => [],
  options: disclosureOptionsSchema as z.ZodType<Record<string, unknown>>,
  defaults: (c) => ({ values: disclosureDefaults(c) }),
  build: (c, o) => buildDisclosure(c, disclosureOptionsSchema.parse(o)),
};

export const EQUIPMENT_DOC: BusinessDocDef = {
  key: "equipment",
  label: "付帯設備表",
  group: "contract",
  remember: true,
  form: EQUIPMENT_FORM,
  applies: (c) => equipmentApplies(c),
  missing: (c) => equipmentMissing(c),
  blocking: () => [],
  options: equipmentOptionsSchema as z.ZodType<Record<string, unknown>>,
  defaults: (c) => ({ values: equipmentDefaults(c) }),
  build: (c, o) => buildEquipment(c, equipmentOptionsSchema.parse(o)),
};
