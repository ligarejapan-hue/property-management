import { z } from "zod";
import { mailboxSchema } from "./mailbox";
import { deliveryBoxSchema } from "./delivery-box";
import { dealKeysSchema } from "./deal-keys";
import {
  BANK_ACCOUNT_TYPES, BASE_PROPERTY_KINDS, DEAL_BUSINESS_TYPES, DEAL_PARTY_ROLES, DEAL_PARTY_TYPES,
  DEAL_STATUSES, DEAL_TRADE_SIDES, LAND_RIGHTS,
} from "./constants";
import { isoDate, text, yenInt } from "./schema-parts";
import { fundingInputsSchema } from "./funding-schema";
import { businessInputsSchema } from "./business-schema";
import { sectionMatrixSchema } from "./business-sections";
import { checklistItemsSchema } from "./checklist";
import { scheduleTemplateSchema } from "./schedule";
import { requestTemplatesSaveSchema } from "./request-drafts/templates";

export { text, yenInt };

const isoDateTime = z.string().datetime({ offset: true }).nullable();
const userRef = z.string().uuid().nullable();

export const propertySnapshotSchema = z.object({
  buildingName: text(200),
  roomNo: text(50),
  address: text(300),
  lotNumber: text(300),
  buildingNumber: text(100),
  propertyTypeLabel: text(50),
  structure: text(100),
  builtYear: z.number().int().min(1800).max(2200).nullable(),
  builtMonth: z.number().int().min(1).max(12).nullable(),
  floorArea: z.number().nonnegative().max(10_000_000).nullable(),
  landArea: z.number().nonnegative().max(10_000_000).nullable(),
  landRight: z.enum(LAND_RIGHTS).nullable(),
  access: text(500),
  layout: text(50),
}).strict();
export type PropertySnapshot = z.output<typeof propertySnapshotSchema>;
export const EMPTY_SNAPSHOT: PropertySnapshot = {
  buildingName: null, roomNo: null, address: null, lotNumber: null, buildingNumber: null, propertyTypeLabel: null,
  structure: null, builtYear: null, builtMonth: null, floorArea: null, landArea: null, landRight: null, access: null, layout: null,
};

export const counterpartyBrokerSchema = z.object({ company: text(200), staff: text(100), tel: text(50) }).strict();
export type CounterpartyBroker = z.output<typeof counterpartyBrokerSchema>;
export const EMPTY_BROKER: CounterpartyBroker = { company: null, staff: null, tel: null };

export const bankAccountSchema = z.object({
  bankName: text(100),
  branchName: text(100),
  accountType: z.enum(BANK_ACCOUNT_TYPES).nullable(),
  accountNumber: z.string().trim().regex(/^\d{0,7}$/).nullable().transform((v) => (v ? v : null)),
  accountHolder: text(100),
  // 金融機関の名簿から選んだときの銀行コード・支店コード(2026-11-17)。支店の候補をその銀行の中から出すのに使う。
  // ⚠任意(今ある口座には無い)。書類には出さない(名前の文字が正本)。名前を打ち直すと画面で外す。
  bankCode: z.string().trim().regex(/^(\d{4})?$/).nullable().transform((v) => (v ? v : null)).optional(),
  branchCode: z.string().trim().regex(/^(\d{3})?$/).nullable().transform((v) => (v ? v : null)).optional(),
}).strict();
export type BankAccount = z.output<typeof bankAccountSchema>;
export const EMPTY_BANK_ACCOUNT: BankAccount = { bankName: null, branchName: null, accountType: null, accountNumber: null, accountHolder: null };

/**
 * お金の受け渡し(2026-11-16 発注者「現金か振込かを確かめて送金先を入れる」)。お金ごとに払い方と振込先の口座。
 * with_balance=残金と一緒に(精算金だけ・払い方と口座は残金と同じ)。口座が空で受け取る人が自社なら、取引の設定の口座を使う。
 * 決まりと書類への入れ方は src/lib/deals/payments.ts。
 */
export const PAYMENT_METHODS = ["undecided", "transfer", "cash", "with_balance"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_FIXED_KEYS = [
  "deposit", "balance", "settlement", "registration", "cancellation", "survey", "brokerageSeller", "brokerageBuyer",
  // 買取再販で当社が相手方の仲介会社に払う仲介手数料(2026-11-18)。
  "brokerageResale",
] as const;
export type PaymentFixedKey = (typeof PAYMENT_FIXED_KEYS)[number];
export const paymentEntrySchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  account: bankAccountSchema,
}).strict();
export type PaymentEntry = z.output<typeof paymentEntrySchema>;
export const EMPTY_PAYMENT_ENTRY: PaymentEntry = { method: "undecided", account: EMPTY_BANK_ACCOUNT };
/**
 * 費用のその他の行だけ、払う人・受け取る人を選べる(2026-11-18 発注者「業務委託費が売主→支払先に固定。選択式に」)。
 * other=名前を手で入れる(空なら「支払先」と出す)。名前は other のときだけ使う。
 * broker=基本タブの相手方の仲介会社・undecided=未定(払う人の初期値)(2026-11-19 発注者)。
 */
export const PAYMENT_PARTY_KINDS = ["undecided", "seller", "buyer", "self", "broker", "scrivener", "surveyor", "other"] as const;
export type PaymentPartyKind = (typeof PAYMENT_PARTY_KINDS)[number];
export const paymentPartySchema = z.object({
  kind: z.enum(PAYMENT_PARTY_KINDS),
  name: z.string().trim().max(50).nullable(),
}).strict();
export type PaymentParty = z.output<typeof paymentPartySchema>;
export const otherPaymentEntrySchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  account: bankAccountSchema,
  /**
   * 払う人(2026-11-19〜)。前の形 from は初期値「売主」も一緒に保存していて、人が選んだ「売主」と見分けられない
   * → from の「売主」は未定として読む(発注者「未定に戻す」)。新しく保存するのは payer だけ。
   */
  payer: paymentPartySchema.optional(),
  /** 前の形の払う人(11-18〜11-19 に保存したもの・読むだけ)。 */
  from: paymentPartySchema.optional(),
  to: paymentPartySchema.optional(),
}).strict();
export type OtherPaymentEntry = z.output<typeof otherPaymentEntrySchema>;
const entry = paymentEntrySchema.optional();
export const paymentsSchema = z.object({
  deposit: entry, balance: entry, settlement: entry, registration: entry, cancellation: entry, survey: entry,
  brokerageSeller: entry, brokerageBuyer: entry, brokerageResale: entry,
  /** 費用のその他の行(行の名前ごと)。 */
  others: z.record(z.string().trim().min(1).max(50), otherPaymentEntrySchema).optional(),
}).strict()
  // 「残金と一緒に」は精算金だけ(残金に入ると残金を探し続けてしまう・内部レビュー P3)。
  .refine((p) => PAYMENT_FIXED_KEYS.every((k) => k === "settlement" || p[k]?.method !== "with_balance")
    && Object.values(p.others ?? {}).every((e) => e.method !== "with_balance"), "「残金と一緒に」は精算金だけで選べます");
export type Payments = z.output<typeof paymentsSchema>;

const propertyKindSchema = z.object({
  key: z.string().regex(/^[a-z0-9_]{1,30}$/),
  label: z.string().trim().min(1).max(30),
  base: z.enum(BASE_PROPERTY_KINDS),
}).strict();
export const propertyKindsSchema = z.array(propertyKindSchema).min(4).max(20)
  .refine((ks) => new Set(ks.map((k) => k.key)).size === ks.length, "物件種別の鍵が重なっています")
  .refine((ks) => BASE_PROPERTY_KINDS.every((b) => ks.some((k) => k.key === b)), "基本の4種別は消せません")
  .refine((ks) => ks.every((k) => !(BASE_PROPERTY_KINDS as readonly string[]).includes(k.key) || k.base === k.key), "基本の4種別の元の種別は変えられません");

// ---- 段2(計算)の入力。取引の JSONB 列に入れる(設計 §2.1)。----

export const assessmentsSchema = z.object({
  rows: z.array(z.object({
    building: yenInt, land: yenInt,
    shareNum: z.number().int().positive(), shareDen: z.number().int().positive(),
  }).strict().refine((r) => r.shareNum <= r.shareDen, "持分は分子≦分母")).max(50),
  /** 土地評価額に掛ける割合(借地権など)。1/100 %・初期値 100%。 */
  landRatioBp: z.number().int().min(0).max(10000),
}).strict();
export type Assessments = z.output<typeof assessmentsSchema>;
export const DEFAULT_ASSESSMENTS: Assessments = { rows: [], landRatioBp: 10000 };

const otherCostSchema = z.object({ label: z.string().trim().min(1).max(50), amount: yenInt }).strict();
export const costsSchema = z.object({
  scrivener: z.object({ name: text(100), address: text(300), tel: text(50), staff: text(100) }).strict(),
  registrationFee: yenInt.nullable(),
  cancellationFee: yenInt.nullable(),
  surveyFee: yenInt.nullable(),
  others: z.array(otherCostSchema).max(20),
  /** 低廉な空家等の特例(依頼書 3.1)。 */
  lowCostSpecial: z.boolean(),
  /**
   * 契約時に受け取った仲介手数料(税込・2026-12-15 発注者)。相手ごとに null=無・数=有(その額)。
   * 決済時にもらう額=税込の総額−この額(src/lib/deals/brokerage-paid.ts)。前の取引には無い=省略可。
   */
  brokeragePaid: z.object({ seller: yenInt.nullable(), buyer: yenInt.nullable() }).strict().optional(),
}).strict();
export type Costs = z.output<typeof costsSchema>;
export const DEFAULT_COSTS: Costs = {
  scrivener: { name: null, address: null, tel: null, staff: null },
  registrationFee: null, cancellationFee: null, surveyFee: null, others: [], lowCostSpecial: false,
};

const otherSettlementSchema = z.object({
  label: z.string().trim().min(1).max(50), sellerToBuyer: yenInt, buyerToSeller: yenInt,
}).strict();
/** 固都税の1行(土地または建物1つ)。課税標準額と持分から税額を出し、税額は手で直せる(null=自動)。 */
export const taxItemSchema = z.object({
  kind: z.enum(["land", "building"]),
  label: text(100),
  fixedBase: yenInt.nullable(),
  cityBase: yenInt.nullable(),
  shareNum: z.number().int().positive().max(1_000_000_000),
  shareDen: z.number().int().positive().max(1_000_000_000),
  fixedTax: yenInt.nullable(),
  cityTax: yenInt.nullable(),
}).strict().refine((r) => r.shareNum <= r.shareDen, "持分は分子≦分母");
export const settlementTermsSchema = z.object({
  /** items=土地・建物ごとに入れる / total=年税額(固定資産税・都市計画税)の合計だけ。 */
  taxInputMode: z.enum(["items", "total"]),
  taxItems: z.array(taxItemSchema).max(40),
  /** 売主が課税業者か(null=未設定 → 売主の当事者に自社がいれば課税業者とみなす)。 */
  sellerTaxable: z.boolean().nullable(),
  fixedAssetTax: yenInt.nullable(),
  cityPlanningTax: yenInt.nullable(),
  taxStart: z.enum(["01-01", "04-01"]),
  managementFee: yenInt.nullable(),
  repairReserve: yenInt.nullable(),
  otherMonthly: yenInt.nullable(),
  managementPrepaidMonths: z.number().int().min(0).max(12),
  rentPrepaidMonths: z.number().int().min(0).max(12),
  depositMode: z.enum(["offset", "separate"]),
  others: z.array(otherSettlementSchema).max(20),
}).strict();
export type SettlementTerms = z.output<typeof settlementTermsSchema>;
export const DEFAULT_TERMS: SettlementTerms = {
  taxInputMode: "items", taxItems: [], sellerTaxable: null,
  fixedAssetTax: null, cityPlanningTax: null, taxStart: "01-01", managementFee: null, repairReserve: null, otherMonthly: null,
  managementPrepaidMonths: 0, rentPrepaidMonths: 0, depositMode: "offset", others: [],
};

export const leaseSchema = z.object({
  room: text(30), tenant: text(100), contractType: z.enum(["ordinary", "fixed_term"]), period: text(100),
  rent: yenInt, commonFee: yenInt, parking: yenInt, other: yenInt, deposit: yenInt,
  arrears: z.boolean(), arrearsAmount: yenInt, manager: text(100),
  // レントロールの欄(2026-12-27)。広さ(㎡・小数2桁まで)・間取り・入居日・空室の想定賃料・保証会社。
  area: z.number().positive().max(99_999.99).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "小数は2桁までです").nullish(),
  layout: text(30).optional(),
  movedInOn: isoDate.nullish(),
  assumedRent: yenInt.nullish(),
  guarantor: text(100).optional(),
}).strict().transform(({ area, layout, movedInOn, assumedRent, guarantor, ...base }) => ({
  ...base,
  // 空の欄は鍵ごと持たない: この欄を知らない前の版は、知らない鍵のある部屋を読めずに落とす(readLeases)。
  // 入れていない部屋は今までと同じ形のまま保存して、前の版へ戻しても消えないようにする。
  ...(area != null ? { area } : {}),
  ...(layout != null ? { layout } : {}),
  ...(movedInOn != null ? { movedInOn } : {}),
  ...(assumedRent != null ? { assumedRent } : {}),
  ...(guarantor != null ? { guarantor } : {}),
}));
export type Lease = z.output<typeof leaseSchema>;
export const leasesSchema = z.array(leaseSchema).max(200);

/** 手で直せる計算値の鍵(表示 = 上書き ?? 計算)。 */
export const OVERRIDE_KEYS = [
  "brokerageFee", "buildingPrice", "buildingTax", "settlement.propertyTax", "settlement.management", "settlement.rent",
  "settlement.propertyTaxLand", "settlement.propertyTaxBuilding", "settlement.propertyTaxBuildingVat",
] as const;
export type OverrideKey = (typeof OVERRIDE_KEYS)[number];
export const overridesSchema = z.partialRecord(z.enum(OVERRIDE_KEYS), yenInt);
export type Overrides = z.output<typeof overridesSchema>;

export const dealCreateSchema = z.object({
  businessType: z.enum(DEAL_BUSINESS_TYPES),
  tradeSide: z.enum(DEAL_TRADE_SIDES).nullable().optional(),
  propertyId: z.string().uuid().nullable().optional(),
  propertyKind: z.string().min(1).max(30).nullable().optional(),
  hasOc: z.boolean().optional(),
  propertySnapshot: propertySnapshotSchema.optional(),
  /** 買取再販の取引を仕入・売却のどちらで作るか(自社の当事者を入れる・2026-11-05)。仲介では使わない。 */
  resaleSide: z.enum(["purchase", "sale"]).optional(),
}).strict();
export type DealCreateInput = z.output<typeof dealCreateSchema>;

export const dealUpdateSchema = z.object({
  version: z.number().int().positive(),
  businessType: z.enum(DEAL_BUSINESS_TYPES).optional(),
  tradeSide: z.enum(DEAL_TRADE_SIDES).nullable().optional(),
  status: z.enum(DEAL_STATUSES).optional(),
  assigneeId: userRef.optional(),
  licensedAgentId: userRef.optional(),
  salesStaffId: userRef.optional(),
  opsStaffId: userRef.optional(),
  propertyKind: z.string().min(1).max(30).nullable().optional(),
  hasOc: z.boolean().optional(),
  contractAt: isoDateTime.optional(),
  contractPlace: text(200).optional(),
  settlementAt: isoDateTime.optional(),
  settlementPlace: text(200).optional(),
  propertySnapshot: propertySnapshotSchema.optional(),
  counterpartyBroker: counterpartyBrokerSchema.optional(),
  price: yenInt.nullable().optional(),
  deposit: yenInt.nullable().optional(),
  taxRateBp: z.number().int().min(0).max(10000).optional(),
  assessments: assessmentsSchema.optional(),
  costs: costsSchema.optional(),
  settlementTerms: settlementTermsSchema.optional(),
  leases: leasesSchema.optional(),
  overrides: overridesSchema.optional(),
  /** お金の受け渡し(払い方・振込先)。src/lib/deals/payments.ts。 */
  payments: paymentsSchema.optional(),
  /** 資金計画表の入力(`plan_inputs.funding` だけを差し替える)。 */
  fundingPlan: fundingInputsSchema.optional(),
  /** 事業計画書の入力(`plan_inputs.business` だけを差し替える・買取再販だけ)。 */
  businessPlan: businessInputsSchema.optional(),
  /** 集合ポストの解除番号の確認欄(`checklist_state.mailbox` だけを差し替える)。src/lib/deals/mailbox.ts。 */
  mailbox: mailboxSchema.optional(),
  /** 鍵の番号・種類と本数(`checklist_state.keys` だけを差し替える)。src/lib/deals/deal-keys.ts。 */
  keys: dealKeysSchema.optional(),
  /** 宅配ボックスの有無と解錠方法(`checklist_state.deliveryBox` だけを差し替える)。src/lib/deals/delivery-box.ts。 */
  deliveryBox: deliveryBoxSchema.optional(),
}).strict();
export type DealUpdateInput = z.output<typeof dealUpdateSchema>;

const partyFields = {
  role: z.enum(DEAL_PARTY_ROLES),
  partyType: z.enum(DEAL_PARTY_TYPES),
  name: z.string().trim().min(1).max(200),
  representative: text(100).optional(),
  address: text(300).optional(),
  phone: text(50).optional(),
  shareNum: z.number().int().positive().nullable().optional(),
  shareDen: z.number().int().positive().nullable().optional(),
};
type Share = { shareNum?: number | null; shareDen?: number | null };
const shareOk = (v: Share) => {
  const n = v.shareNum ?? null;
  const d = v.shareDen ?? null;
  if (n === null && d === null) return true;
  return n !== null && d !== null && n <= d;
};
const SHARE_MESSAGE = "持分は分子と分母の両方を入れてください(分子は分母以下)";

export const partyInputSchema = z.object({ ...partyFields, isSelf: z.boolean().default(false) }).strict()
  .refine(shareOk, SHARE_MESSAGE);
export type PartyInput = z.output<typeof partyInputSchema>;

export const partyUpdateSchema = z.object({
  version: z.number().int().positive(),
  role: partyFields.role.optional(),
  partyType: partyFields.partyType.optional(),
  name: partyFields.name.optional(),
  representative: partyFields.representative,
  address: partyFields.address,
  phone: partyFields.phone,
  shareNum: partyFields.shareNum,
  shareDen: partyFields.shareDen,
  isSelf: z.boolean().optional(),
}).strict()
  // 持分は片方だけ直すと組がずれるので、直すときは両方送る。
  .refine((v) => (v.shareNum === undefined) === (v.shareDen === undefined), SHARE_MESSAGE)
  .refine((v) => v.shareNum === undefined || shareOk(v), SHARE_MESSAGE);

/** 書類ごとの文面(設計 §2.4)。あいさつ文は書類の頭、注意事項は末尾に出す。改行はそのまま。 */
export const DEAL_TEXT_LIMITS = { greeting: 400, notes: 1000 } as const;
const docTextSchema = z.object({ greeting: text(DEAL_TEXT_LIMITS.greeting), notes: text(DEAL_TEXT_LIMITS.notes) }).strict();
export type DealDocText = z.infer<typeof docTextSchema>;
/** 文面を持つ書類。書類を足すときはここに1行足す。 */
export const dealTextsSchema = z.object({ funding_plan: docTextSchema.optional() }).strict();
export type DealTexts = z.infer<typeof dealTextsSchema>;

export const dealSettingsUpdateSchema = z.object({
  /** 0 = まだ設定の行が無い(初めての保存)。 */
  version: z.number().int().min(0),
  representativeTitle: text(50).optional(),
  representativeName: text(100).optional(),
  bankAccount: bankAccountSchema.optional(),
  propertyKinds: propertyKindsSchema.optional(),
  texts: dealTextsSchema.optional(),
  /** 事業計画書の種別×セクションの表。 */
  sectionMatrix: sectionMatrixSchema.optional(),
  /** 書類確認書の項目(1件以上)。 */
  checklistItems: checklistItemsSchema.optional(),
  /** 段取りのひな形(1件以上)。 */
  scheduleTemplate: scheduleTemplateSchema.optional(),
  /** 外部への依頼文のひな形(1件以上)。 */
  requestTemplates: requestTemplatesSaveSchema.optional(),
}).strict();
