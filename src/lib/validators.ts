import { z } from "zod";
import { extraParcelsSchema } from "@/lib/property-parcels";
import {
  PROPERTY_TYPE_VALUES,
  CASE_STATUS_VALUES,
  INTRODUCTION_ROUTE_VALUES,
  OCCUPANCY_STATUS_VALUES,
  BULK_ASSESSMENT_SITE_VALUES,
} from "@/lib/property-types";
import { BULK_ASSESSMENT_SITE_FILTER_VALUES } from "@/lib/bulk-assessment-site";
import {
  normalizeCorporateNumber,
  normalizeCompanyRegistryNumber,
} from "@/lib/corporate-number";
import { isValidPostalCode } from "@/lib/address-lookup/normalize";
import {
  FIELD_SURVEY_MEMO_MAX_LEN,
  FIELD_SURVEY_PIN_TYPES,
} from "@/lib/field-survey-constants";
import { BUILDING_NAME_MAX_LENGTH } from "@/lib/property-building-name";
import { fitsDecimalScale } from "@/lib/decimal-scale";
import { parseDateOnly } from "@/lib/case-dates";
import { LEAD_EXCLUSION_FILTER_VALUES, LEAD_EXCLUSION_STATUS_VALUES } from "@/lib/lead-exclusion";
import { INQUIRER_NAME_MAX_LENGTH, INQUIRER_NAME_TOO_LONG_MESSAGE } from "@/lib/inquirer-name";
import { DEAL_BUSINESS_TYPES } from "@/lib/deals/constants";
import { KEY_BOX_CODE_MAX_LENGTH, KEY_BOX_LOCATION_MAX_LENGTH } from "@/lib/key-box";
import { PROPERTY_BUSINESS_TYPE_FILTER_VALUES } from "@/lib/property-business-type";

/**
 * 日付だけの列(DATE)。画面は "YYYY-MM-DD" か空(未定)を送る。暦にある日だけ受け付け、
 * UTC の 0 時の Date にして保存する(DB は DATE なので時刻は持たない)。
 */
const dateOnlyColumn = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((v, ctx) => {
    if (v == null) return v;
    const s = v.trim();
    if (s === "") return null;
    const d = parseDateOnly(s);
    if (!d) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "日付は YYYY-MM-DD の形で入力してください" });
      return z.NEVER;
    }
    return d;
  })
  // ⚠zod 4.6 から、union に z.undefined() を入れても「送らなくてよい欄」にならない
  // (送らないと nonoptional で断られる)。省略できることを明示する。
  .optional();

/**
 * DECIMAL(p,s) 列に入れる数値。範囲だけでなく**小数の桁数**も見る。
 *
 * [@codex P2] 桁数を見ないと、DB 側は黙って丸めるのに変更履歴・画面・図面には元の値が
 * 残り、同じ項目の値が食い違う(例: DECIMAL(12,1) の価格に 1.25 → DB は 1.3 / 履歴は 1.25)。
 */
// [@codex P2] max は列が実際に入れられる最大値(整数部 p-s 桁 + 小数 s 桁)を渡すこと。
// 整数部だけで切ると、DB は受け付ける値を画面が「範囲外」と言うことになる。
const decimalColumn = (max: number, scale: number) =>
  z
    .number()
    .min(0)
    .max(max)
    .refine((n) => fitsDecimalScale(n, scale), {
      message: `小数点以下は${scale}桁までで入力してください`,
    });

// 法人番号入力フィールド共通スキーマ:
// - 空文字 / null / undefined → null（保存しない）
// - 13桁数字に正規化できる入力（全角・ハイフン・空白混じり許容）→ 正規化済 13桁
// - それ以外（12桁 / 14桁 / 数字以外混入）→ validation error
const corporateNumberInputSchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((v) => {
    if (v == null) return null;
    const trimmed = v.trim();
    if (trimmed === "") return null;
    return v;
  })
  .superRefine((v, ctx) => {
    if (v === null) return;
    const normalized = normalizeCorporateNumber(v);
    if (normalized === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "法人番号は13桁の数字で入力してください",
      });
    }
  })
  .transform((v) => (v === null ? null : normalizeCorporateNumber(v)));

// 会社法人等番号(12桁)入力フィールド共通スキーマ:
// - 空文字 / null / undefined → null（保存しない）
// - 12桁数字に正規化できる入力（全角・ハイフン・空白混じり許容）→ 正規化済 12桁
// - それ以外（13桁 / 11桁 / 数字以外混入）→ validation error
// 13桁法人番号(corporateNumberInputSchema)とは別物。互いに上書きしない。
const companyRegistryNumberInputSchema = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((v) => {
    if (v == null) return null;
    const trimmed = v.trim();
    if (trimmed === "") return null;
    return v;
  })
  .superRefine((v, ctx) => {
    if (v === null) return;
    const normalized = normalizeCompanyRegistryNumber(v);
    if (normalized === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "会社法人等番号は12桁の数字で入力してください",
      });
    }
  })
  .transform((v) => (v === null ? null : normalizeCompanyRegistryNumber(v)));

// ---------- Property list query ----------

export const propertyListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  keyword: z.string().optional(),
  mgmtId: z.string().optional(),
  propertyType: z.enum(PROPERTY_TYPE_VALUES).optional(),
  // 複数種別まとめ絞り(カンマ区切り)。販売図面ピッカーが使用。空文字/空要素のみは未指定扱い。
  // 単一 propertyType と併用された場合は単一を優先する(後方互換・property-list-query 側で実装)。
  propertyTypes: z
    .string()
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      const items = v.split(",").map((s) => s.trim()).filter((s) => s !== "");
      return items.length === 0 ? undefined : items;
    })
    .pipe(z.array(z.enum(PROPERTY_TYPE_VALUES)).optional()),
  registryStatus: z.enum(["unconfirmed", "scheduled", "obtained"]).optional(),
  dmStatus: z.enum(["send", "hold", "no_send"]).optional(),
  // 宛先不明(返送連動)で絞り込む。"1" のときだけ有効(他の一覧フィルタと同じ文字列クエリ規約)。
  undeliverable: z.enum(["1"]).optional(),
  // 再送候補のみ(設計 2026-08-08-dm-sending-management-design.md §4)。
  // "1" のときだけ有効(undeliverable と同じ文字列クエリ規約)。
  // 判定規則の定義元は src/lib/dm-resend/candidacy.ts。
  resendOnly: z.enum(["1"]).optional(),
  // DM送信回数フィルタ。現状は「未送信(0回)」のみ有効(空文字/未指定は絞らない)。
  // 「N回以下(1/2/3)」は列を持たず大規模データで groupBy+巨大 notIn になり重いため廃止し、
  // 送信回数の並べ替え(sortBy=dmSendCount)で代替する(@codex R10-P2 + ユーザー判断)。
  dmSentMax: z.preprocess(
    (v) => (v === "" || v === undefined ? undefined : v),
    z.coerce.number().int().min(0).max(0).optional(),
  ),
  caseStatus: z.enum(CASE_STATUS_VALUES).optional(),
  introductionRoute: z.enum(INTRODUCTION_ROUTE_VALUES).optional(),
  // 一括査定の会社で絞り込む(会社の値 / none=不明・2026-11-30)。空=すべて。
  bulkAssessmentSite: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(BULK_ASSESSMENT_SITE_FILTER_VALUES).optional(),
  ),
  // 取扱区分で絞り込む(仲介 / 買取再販 / none=未定・2026-11-04)。空=すべて。
  businessType: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(PROPERTY_BUSINESS_TYPE_FILTER_VALUES).optional(),
  ),
  // 除外申請で絞り込む(申請中 / 申請中で7日以上 / 除外された / 認められなかった)。空=すべて。
  leadExclusion: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(LEAD_EXCLUSION_FILTER_VALUES).optional(),
  ),
  assignedTo: z.string().uuid().optional(),
  // 所有者で絞り込む。所有者詳細・所有者補正候補からのリンク専用で、一覧画面に入力欄は無い。
  // ⚠UUID 以外は schema で弾く＝where に入るのは検証済みの値だけ。空文字は
  //   「絞り込み無し」に化けると別人の物件を見せてしまうため通さない。
  ownerId: z.string().uuid().optional(),
  updatedFrom: z.string().optional(),
  updatedTo: z.string().optional(),
  includeArchived: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  // 警告 (quality-check の error / warning) があるものだけに絞り込む。
  // 互換: 未指定時は従来通り全件。"true" 文字列のときのみ true 扱い。
  hasWarning: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  sortBy: z.enum(["updatedAt", "createdAt", "address", "caseStatus", "dmSendCount"]).default("updatedAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

// ---------- Create property ----------

// 入力バリデーション(A2 UI総点検): 明らかな不正値の保存を防ぐ。空/未指定は許可(任意項目)。
// 既存データの編集を壊さないよう、値がある時だけ形式を検査する(郵便番号=7桁/不動産番号=数字/緯度経度=範囲)。
const optionalPostalCode = z
  .string()
  .optional()
  .nullable()
  // 全角数字/空白/各種ダッシュも許容(import・住所補完と同じ isValidPostalCode で判定)。生値でなく正規化後を検査(@codex R1)。
  .refine((v) => v == null || v === "" || isValidPostalCode(v), "郵便番号は7桁の数字で入力してください(例: 1000001 / 100-0001)");
// ⚠`optionalRealEstateNumber`(数字1〜13桁の形式検査)は 2026-09-08 に削除した。
//   手入力を全面的に断るようにした結果、**形式を検査する相手がいなくなった**
//   (使わない検査を残すと「入れられる」と誤読される)。
//   番号での取得を実サイトへ配線して手入力を再開するときは、
//   `normalizeRealEstateNumber`(address-normalizer) を使って書き直すこと。
//   ⚠正規化そのものは CSV取込側で今も使っている。
/**
 * 不動産番号は**手作業では新しく入れられない**(2026-09-08 発注者判断=番号は作らない)。
 *
 * ⚠画面から欄を消すだけでは足りない(@codex #420 P2): 反映前に開いたままのタブ、
 *   直接 API を叩く別クライアントは素通りし、**謄本が取れない物件**が再び生まれる。
 *   手入力の口(物件の新規作成 / ピンからの物件化 / 物件の編集)は**サーバーでも断る**。
 * ⚠null / 空文字は**許す**。既存の番号を**消す**操作(編集画面の「空にする」)は
 *   通さなければならない。断るのは「新しく値を入れる」ときだけ。
 * ⚠CSV取込・謄本PDF取込はこのスキーマを通らない=従来どおり番号が入る
 *   (重複判定の第1キーなので意図的に残す)。
 */
export const clearOnlyRealEstateNumber = z
  .string()
  .optional()
  .nullable()
  .refine(
    (v) => v == null || v.trim() === "",
    "不動産番号は入力できません。地番（建物は家屋番号）を登録してください",
  );

const optionalLatitude = z.number().min(-90, "緯度は -90〜90 の範囲で入力してください").max(90, "緯度は -90〜90 の範囲で入力してください").optional().nullable();
const optionalLongitude = z.number().min(-180, "経度は -180〜180 の範囲で入力してください").max(180, "経度は -180〜180 の範囲で入力してください").optional().nullable();

// 物件名から棟へつなぐときの選び方(設計 2026-10-04 §4.1)。省略=auto。
// ⚠uuid は小文字にそろえる(生SQL・他経路の保存値と一致させる)。
export const buildingChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("auto") }),
  z.object({ kind: z.literal("existing"), buildingId: z.string().uuid().transform((s) => s.toLowerCase()) }),
  z.object({ kind: z.literal("new") }),
]);

export const createPropertySchema = z.object({
  propertyType: z.enum(PROPERTY_TYPE_VALUES),
  address: z.string().min(1, "住所は必須です"),
  postalCode: optionalPostalCode,
  lotNumber: z.string().optional().nullable(),
  buildingNumber: z.string().optional().nullable(),
  // 物件名(任意)。⚠**種別に合わない値は保存側で null に落とす**
  // (normalizeBuildingName)。ここでは長さの上限だけ見る。
  buildingName: z
    .string()
    // ⚠**整えてから測る** (@codex #354 P2)。生の文字数で見ると、100文字以内の
    // 名前でも前後に空白が付いただけで 422 になる。trim 後の長さで判定する。
    .trim()
    .max(BUILDING_NAME_MAX_LENGTH, "物件名が長すぎます")
    .optional()
    .nullable(),
  // 部屋番号(任意・区分マンションだけ)。種別に合わない値は保存側で null に落とす
  // (normalizeUnitOnlyFields)。発注者の指示 2026-10-11。
  roomNo: z.string().trim().max(50, "部屋番号は50文字以内で入力してください").transform((v) => (v === "" ? null : v)).optional().nullable(),
  realEstateNumber: clearOnlyRealEstateNumber,
  registryStatus: z.enum(["unconfirmed", "scheduled", "obtained"]).default("unconfirmed"),
  dmStatus: z.enum(["send", "hold", "no_send"]).default("hold"),
  caseStatus: z.enum(CASE_STATUS_VALUES).default("new_case"),
  introductionRoute: z.enum(INTRODUCTION_ROUTE_VALUES).optional().nullable(),
  gpsLat: optionalLatitude,
  gpsLng: optionalLongitude,
  note: z.string().optional().nullable(),
  assignedTo: z.string().uuid().optional().nullable(),
  // 棟の選び方(列ではない=保存前に取り除く)。省略=auto。
  buildingChoice: buildingChoiceSchema.optional(),
});

// ---------- Convert field-survey pin to property ----------

export const convertPinToPropertySchema = z.object({
  propertyType: z.enum(PROPERTY_TYPE_VALUES),
  address: z.string().min(1, "住所は必須です"),
  postalCode: optionalPostalCode,
  lotNumber: z.string().optional().nullable(),
  buildingNumber: z.string().optional().nullable(),
  realEstateNumber: clearOnlyRealEstateNumber,
});
export type ConvertPinToPropertyInput = z.infer<typeof convertPinToPropertySchema>;

// ---------- Update property ----------

export const updatePropertySchema = z.object({
  propertyType: z.enum(PROPERTY_TYPE_VALUES).optional(),
  address: z.string().min(1).optional(),
  postalCode: optionalPostalCode,
  lotNumber: z.string().optional().nullable(),
  buildingNumber: z.string().optional().nullable(),
  // 2筆目以降の土地・2棟目以降の建物(全部を送り直す・2026-11-05 案A)。
  extraParcels: extraParcelsSchema.optional(),
  // 物件名(任意)。種別を変えた保存でも normalizeBuildingName を通すので、
  // 対象外の種別に変えたら自動で null になる (画面から消えた値が残らない)。
  buildingName: z
    .string()
    // ⚠**整えてから測る** (@codex #354 P2)。生の文字数で見ると、100文字以内の
    // 名前でも前後に空白が付いただけで 422 になる。trim 後の長さで判定する。
    .trim()
    .max(BUILDING_NAME_MAX_LENGTH, "物件名が長すぎます")
    .optional()
    .nullable(),
  realEstateNumber: clearOnlyRealEstateNumber,
  registryStatus: z.enum(["unconfirmed", "scheduled", "obtained"]).optional(),
  dmStatus: z.enum(["send", "hold", "no_send"]).optional(),
  caseStatus: z.enum(CASE_STATUS_VALUES).optional(),
  // 契約予定日・決済予定日は受け付けない=連動する取引の日付の写し(2026-11-26 発注者「入れるのは取引からのみ」)。
  //   lib/deals/case-dates-sync.ts。送られても捨てる(この schema は未知の項目を捨てる)。
  // 問い合わせ者(反響の申込者の氏名・2026-10-24)。⚠個人情報=書けるのは owner:read と
  //   owner_name の書き込み権限がある人だけ(route で確かめる)。空は null(消す)。
  //   長さは整えてから測る(切り詰めない)。
  inquirerName: z
    .string()
    .optional()
    .nullable()
    .transform((v) => (v == null ? v : v.trim() === "" ? null : v.trim()))
    .refine((v) => v == null || v.length <= INQUIRER_NAME_MAX_LENGTH, INQUIRER_NAME_TOO_LONG_MESSAGE),
  // 除外申請(2026-10-24)。null=申請していない。日付の補い(申請中→今日 等)は route が
  // normalizeLeadExclusionPatch で行う。
  leadExclusionStatus: z.enum(LEAD_EXCLUSION_STATUS_VALUES).optional().nullable(),
  leadExclusionRequestedAt: dateOnlyColumn,
  leadExclusionDecidedAt: dateOnlyColumn,
  introductionRoute: z.enum(INTRODUCTION_ROUTE_VALUES).optional().nullable(),
  // 一括査定の会社(2026-11-30)。null=不明。導入ルートが一括査定のときだけ選べる(route が
  // planBulkAssessmentSitePatch で確かめる・一括査定以外に変えたら空にする)。
  bulkAssessmentSite: z.enum(BULK_ASSESSMENT_SITE_VALUES).optional().nullable(),
  // 取扱区分(仲介/買取再販・2026-11-04)。null=未定。値は取引の事業区分と同じ。
  businessType: z.enum(DEAL_BUSINESS_TYPES).optional().nullable(),
  // DMの種類(台帳を指す・設計 2026-09-27 §3.6)。null=自動判定に戻す。
  // ⚠作成時(createPropertySchema)には足さない=作成時は自動で決める。
  // ⚠大文字混じりの UUID をそのまま保存すると、生SQL(::uuid 比較)や他経路が保存済みの
  // 小文字 id と一致しない(最終レビュー Minor 5)。入口で小文字に揃える。
  dmScenarioId: z.string().uuid().transform((s) => s.toLowerCase()).optional().nullable(),
  gpsLat: optionalLatitude,
  gpsLng: optionalLongitude,
  zoningDistrict: z.string().optional().nullable(),
  buildingCoverageRatio: z.number().optional().nullable(),
  floorAreaRatio: z.number().optional().nullable(),
  heightDistrict: z.string().optional().nullable(),
  firePreventionZone: z.string().optional().nullable(),
  scenicRestriction: z.string().optional().nullable(),
  roadType: z.string().optional().nullable(),
  roadWidth: z.number().optional().nullable(),
  frontageWidth: z.number().optional().nullable(),
  frontageDirection: z.string().optional().nullable(),
  setbackRequired: z.enum(["yes", "no", "unknown"]).optional().nullable(),
  rosenkaValue: z.number().int().optional().nullable(),
  rosenkaYear: z.number().int().optional().nullable(),
  rebuildPermission: z.enum(["yes", "no", "needs_review"]).optional().nullable(),
  architectureNote: z.string().optional().nullable(),
  // キーボックスの設置場所・解除番号(2026-11-26 発注者)。反響の受付の窓で全員に見せる。
  // 前後の空白は落とし、空白だけなら空(null)にする(部屋番号と同じ)。
  keyBoxLocation: z.string().trim().max(KEY_BOX_LOCATION_MAX_LENGTH, `キーボックスの設置場所は${KEY_BOX_LOCATION_MAX_LENGTH}文字以内で入力してください`).transform((v) => (v === "" ? null : v)).optional().nullable(),
  keyBoxCode: z.string().trim().max(KEY_BOX_CODE_MAX_LENGTH, `キーボックスの解除番号は${KEY_BOX_CODE_MAX_LENGTH}文字以内で入力してください`).transform((v) => (v === "" ? null : v)).optional().nullable(),
  note: z.string().optional().nullable(),
  assignedTo: z.string().uuid().optional().nullable(),
  // ── 「販売」区分(F3 Task7・物件編集画面から編集できる列) ──────────────────
  // ⚠区分マンションの構造・地上階・総戸数・地下階・築年月は棟の値が正のため、
  //   ここには含めない(引き続き棟の画面でのみ編集する・R12/R13 と同じ扱い)。
  salePrice: decimalColumn(99999999999.9999, 4).optional().nullable(), // DECIMAL(15,4) 万円(画面は円・1円=0.0001)
  saleTaxType: z.string().max(50).optional().nullable(),
  saleTaxAmount: decimalColumn(99999999999.9999, 4).optional().nullable(), // DECIMAL(15,4) 万円(画面は円)
  access: z.string().max(200).optional().nullable(), // 交通・自由記述
  landArea: decimalColumn(99999999.99, 2).optional().nullable(), // DECIMAL(10,2) ㎡
  landAreaMethod: z.string().max(50).optional().nullable(),
  totalFloorArea: decimalColumn(99999999.99, 2).optional().nullable(), // DECIMAL(10,2) ㎡
  builtYear: z.number().int().min(1800).max(2200).optional().nullable(),
  builtMonth: z.number().int().min(1).max(12).optional().nullable(),
  structureType: z.string().max(50).optional().nullable(),
  aboveFloors: z.number().int().min(0).max(200).optional().nullable(),
  basementFloors: z.number().int().min(0).max(20).optional().nullable(),
  parking: z.string().max(50).optional().nullable(),
  totalUnits: z.number().int().min(0).max(9999).optional().nullable(),
  grossYield: decimalColumn(999.99, 2).optional().nullable(), // DECIMAL(5,2) %
  expectedIncome: decimalColumn(99999999999.9, 1).optional().nullable(), // DECIMAL(12,1) 万円/年
  // 区分マンションの部屋固有項目(既存列。画面からは今回はじめて編集できるようにする)。
  exclusiveArea: decimalColumn(999999.99, 2).optional().nullable(), // DECIMAL(8,2) ㎡ 壁芯(パンフレット)
  exclusiveAreaRegistry: decimalColumn(999999.99, 2).optional().nullable(), // DECIMAL(8,2) ㎡ 登記簿(2026-10-24)
  balconyArea: decimalColumn(999999.99, 2).optional().nullable(), // DECIMAL(8,2) ㎡
  layoutType: z.string().max(50).optional().nullable(),
  orientation: z.string().max(50).optional().nullable(),
  floorNo: z.number().int().min(-10).max(200).optional().nullable(), // 地下の部屋があるため下限は負
  managementFee: z.number().int().min(0).max(10000000).optional().nullable(), // 円/月
  repairReserveFee: z.number().int().min(0).max(10000000).optional().nullable(), // 円/月
  // 部屋番号・現況・持分メモ(2026-10-11 発注者のご指摘で追加=詳細に出ているのに直せなかった)。
  // 空白だけなら空(null)にする(空文字を残さない)。
  roomNo: z.string().trim().max(50, "部屋番号は50文字以内で入力してください").transform((v) => (v === "" ? null : v)).optional().nullable(),
  occupancyStatus: z.enum(OCCUPANCY_STATUS_VALUES).optional().nullable(),
  ownershipShareNote: z.string().max(500).optional().nullable(),
  // 棟の選び方(列ではない=保存前に取り除く)。省略=auto。
  buildingChoice: buildingChoiceSchema.optional(),
  version: z.number().int(), // optimistic locking
});

export type UpdatePropertyInput = z.infer<typeof updatePropertySchema>;

// ---------- Owner schemas ----------

export const createOwnerSchema = z.object({
  name: z.string().min(1, "氏名は必須です"),
  nameKana: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  // zip / address は「登記上」の値（謄本・受付帳・所有者CSVの取込が書く）。
  zip: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  // 現住所（引っ越して登記を変更していない場合に使う）。
  // ⚠住所と郵便番号は必ずペアで扱う（resolveCurrentAddressWrite が規則を持つ）。
  // ⚠形式の検査はしない（日本の7桁以外＝海外の郵便番号を捨てないため）。
  currentZip: z.string().optional().nullable(),
  currentAddress: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
  email: z.string().email("メールアドレスの形式が正しくありません").optional().nullable(),
  externalLinkKey: z.string().optional().nullable(),
  corporateNumber: corporateNumberInputSchema.optional(),
  companyRegistryNumber: companyRegistryNumberInputSchema.optional(),
});

export const updateOwnerSchema = z.object({
  name: z.string().min(1).optional(),
  nameKana: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  // zip / address は「登記上」の値（謄本・受付帳・所有者CSVの取込が書く）。
  zip: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  // 現住所（引っ越して登記を変更していない場合に使う）。
  // ⚠住所と郵便番号は必ずペアで扱う（resolveCurrentAddressWrite が規則を持つ）。
  // ⚠形式の検査はしない（日本の7桁以外＝海外の郵便番号を捨てないため）。
  currentZip: z.string().optional().nullable(),
  currentAddress: z.string().optional().nullable(),
  note: z.string().optional().nullable(),
  email: z.string().email("メールアドレスの形式が正しくありません").optional().nullable(),
  corporateNumber: corporateNumberInputSchema.optional(),
  companyRegistryNumber: companyRegistryNumberInputSchema.optional(),
  version: z.number().int(),
});

// ---------- Link owner to property ----------

export const linkOwnerSchema = z.object({
  ownerId: z.string().uuid(),
  relationship: z.string().optional().nullable(),
  isPrimary: z.boolean().default(false),
});

// ---------- Create owner + link to property (atomic) ----------
// /api/properties/[id]/owners/create-and-link で使用。owner 作成フィールド（createOwnerSchema）に
// 紐付けの relationship / isPrimary を加える。フロントの createOwner→link 逐次実行を 1 リクエストへ
// 集約し、owner 作成と PropertyOwner link 作成を 1 つの DB transaction で atomic に行う（orphan 防止）。
export const createAndLinkOwnerSchema = createOwnerSchema.extend({
  relationship: z.string().optional().nullable(),
  isPrimary: z.boolean().default(false),
});

// ---------- Field survey session ----------

export const createFieldSurveySessionSchema = z.object({
  // クライアント時計でなく server now を使うため受け取らない。
  // memo のみ受け付ける。
  memo: z.string().max(FIELD_SURVEY_MEMO_MAX_LEN).optional().nullable(),
});

export const patchFieldSurveySessionSchema = z
  .object({
    status: z.enum(["ended", "cancelled"]).optional(),
    memo: z.string().max(FIELD_SURVEY_MEMO_MAX_LEN).optional().nullable(),
    // B-7: 「巡回を続ける」等の活動記録専用 (updatedAt を進めるだけ・他は不変)。
    // memo 送信で代用すると、一覧 API が memo を返さない設計のため null 上書きで
    // 既存 memo を消してしまう (@codex #308 R7)。
    touch: z.literal(true).optional(),
    // #317 (@codex R7): touch のフェンス指定。位置記録の開始 (再開) は
    // fence: true の touch で行い、session の世代 (activitySeq) を必ず +1 する。
    // 通常の活動 touch (続行の記録・stale 解除) は世代を進めない。
    fence: z.literal(true).optional(),
    // #317 (@codex R3〜R8): 終了/キャンセルのフェンストークン (世代カウンタ)。
    // client が「終了の意図時点」に読み取り GET で得た activitySeq をそのまま
    // echo する。server はこの等値を commit 条件に使い、意図より後にフェンス
    // (記録再開) が立った終了を (どの段階で遅延していても) 拒否できる。整数の
    // 単調増加なので時計・ms 精度に依存しない。
    //
    // 本 client は必ず同封するが、schema 必須にはしない (@codex R8): deploy を
    // 跨いで開いたままの旧タブは token を送れず、必須化すると reload まで終了
    // 不能になり buffer を放棄させかねない。token 無しは「従来 (改修前) と
    // 同一の保護水準」で受ける (route 側コメント参照・退行ではない)。
    expectedActivitySeq: z.number().int().min(0).optional(),
  })
  .refine(
    (v) => v.status !== undefined || v.memo !== undefined || v.touch === true,
    {
      message: "status / memo / touch のいずれかを指定してください",
    },
  );

export const fieldSurveySessionListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  staffUserId: z.string().uuid().optional(),
  status: z.enum(["active", "ended", "cancelled"]).optional(),
  // Phase 1-J: scope=all は read_all/manage のみ全スタッフ分を閲覧可。
  // mine (既定) は自分の session のみ。
  scope: z.enum(["mine", "all"]).default("mine"),
});

// ---------- Field survey track points (Phase 1-B) ----------

export const fieldSurveyTrackPointSchema = z.object({
  // sequence は session 内の連番 (再送 / dedup 用)。32bit int の余裕を残し
  // 2_000_000_000 で頭打ち。負数は許さない。
  sequence: z.number().int().min(0).max(2_000_000_000),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  // accuracy はメートル単位。実機 GPS の現実的範囲を超える 10km 以上は弾く。
  accuracy: z.number().min(0).max(10_000).optional().nullable(),
  recordedAt: z.string().datetime(),
});

export const fieldSurveyTrackPointBatchSchema = z
  .object({
    points: z.array(fieldSurveyTrackPointSchema).min(1).max(200),
  })
  .superRefine((v, ctx) => {
    // 同一 payload 内の sequence 重複はクライアントバグとして 422。
    // (retry / 再送による DB 重複は skipDuplicates で吸収する)
    const seen = new Set<number>();
    for (let i = 0; i < v.points.length; i++) {
      const s = v.points[i].sequence;
      if (seen.has(s)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `同一 payload 内で sequence=${s} が重複しています`,
          path: ["points", i, "sequence"],
        });
        return;
      }
      seen.add(s);
    }
  });

export const fieldSurveyTrackPointListQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  cursorSequence: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

// ---------- Field survey pin (Phase 1-C) ----------

const PIN_STATUSES = ["open", "closed", "archived"] as const;

// staffUserId は body から受け取らず session.id 固定にするため、schema からも
// 除外し .strict() で送信を拒否する。同様に lat/lng は PATCH で禁止する。
export const createFieldSurveyPinSchema = z
  .object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(10_000).optional().nullable(),
    pinType: z.enum(FIELD_SURVEY_PIN_TYPES),
    memo: z.string().max(FIELD_SURVEY_MEMO_MAX_LEN).optional().nullable(),
    sessionId: z.string().uuid().optional().nullable(),
    propertyId: z.string().uuid().optional().nullable(),
  })
  .strict();

export const patchFieldSurveyPinSchema = z
  .object({
    pinType: z.enum(FIELD_SURVEY_PIN_TYPES).optional(),
    status: z.enum(PIN_STATUSES).optional(),
    memo: z.string().max(FIELD_SURVEY_MEMO_MAX_LEN).optional().nullable(),
    propertyId: z.string().uuid().nullable().optional(),
    sessionId: z.string().uuid().nullable().optional(),
    // 位置直し(発注者決定 2026-07-28 決定8)。現場で「家の上へドラッグ」して
    // 直すための受け口。範囲は作成時と同じ。
    // ⚠**決定9=位置の変更は記録に残さない**。route 側で changedFields に
    //   座標を含めないこと(含めると監査へ自動的に載る)。
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    // ⚠**動かし始めた位置**(@codex #410 R3 P2)。サーバーが読み直した値を条件に
    //   しても、先に他の人が動かし終えていた場合は「読み直した値」がその新しい
    //   位置になるため一致してしまい、**古い画面を見ている人が黙って上書き**
    //   できてしまう。画面が実際に見ていた位置を送らせ、それを条件にする。
    fromLat: z.number().min(-90).max(90).optional(),
    fromLng: z.number().min(-180).max(180).optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.pinType !== undefined ||
      v.status !== undefined ||
      v.memo !== undefined ||
      v.propertyId !== undefined ||
      v.sessionId !== undefined ||
      v.lat !== undefined ||
      v.lng !== undefined,
    { message: "更新フィールドを指定してください" },
  )
  // ⚠緯度・経度は**必ず組で**。片方だけ通すと、もう片方が前の位置のまま残り
  //   実在しない場所にピンが立つ。
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), {
    message: "緯度と経度は両方を指定してください",
  })
  .refine((v) => (v.fromLat === undefined) === (v.fromLng === undefined), {
    message: "動かし始めた緯度と経度は両方を指定してください",
  })
  // ⚠位置を動かすときは**必ず**動かし始めた位置を添える。省略を許すと、
  //   添えない呼び出しが競合の検出をすり抜けてしまう。
  .refine((v) => v.lat === undefined || v.fromLat !== undefined, {
    message: "位置を動かすときは動かし始めた位置も指定してください",
  })
  .refine((v) => v.fromLat === undefined || v.lat !== undefined, {
    message: "動かし始めた位置だけでは更新できません",
  });

// 地図 pan/zoom で頻繁に叩かれるため、bbox は必須で面積上限を設ける。
// 0.5 度 ≒ 55km。緯度差・経度差ともに 0.5 度を上限とする (国内利用想定の市レベル+α)。
// pin / property map で共通利用するため、pin schema より先に export する。
export const FIELD_SURVEY_MAP_BBOX_MAX_DEG = 0.5;

export const fieldSurveyPinListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    status: z.enum(PIN_STATUSES).optional(),
    pinType: z.enum(FIELD_SURVEY_PIN_TYPES).optional(),
    sessionId: z.string().uuid().optional(),
    propertyId: z.string().uuid().optional(),
    staffUserId: z.string().uuid().optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
    cursor: z.string().uuid().optional(),
    includeArchived: z
      .string()
      .default("false")
      .transform((v) => v === "true"),
    // optional bbox。Map UI が現在 viewport の pin だけ取得するため Phase 1-E
    // で追加。4 値同時指定が必須で、部分指定 / 反転 / 面積超過は 422。
    north: z.coerce.number().min(-90).max(90).optional(),
    south: z.coerce.number().min(-90).max(90).optional(),
    east: z.coerce.number().min(-180).max(180).optional(),
    west: z.coerce.number().min(-180).max(180).optional(),
    // map-safe projection。view=map のとき response から memo 本文を完全に除外し
    // hasMemo: boolean のみ返す (Codex Phase 1-E: Map UI の Network レスポンス
    // に memo 本文を載せない)。指定なしは既存 generic projection。
    view: z.enum(["map"]).optional(),
  })
  .superRefine((v, ctx) => {
    const present = [v.north, v.south, v.east, v.west].filter(
      (x) => x !== undefined,
    );
    if (present.length === 0) return;
    if (present.length !== 4) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "bbox は north / south / east / west 4 値同時指定が必要です",
        path: ["north"],
      });
      return;
    }
    const { north, south, east, west } = v as {
      north: number;
      south: number;
      east: number;
      west: number;
    };
    if (north < south) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "north は south 以上である必要があります",
        path: ["north"],
      });
      return;
    }
    if (east < west) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "east は west 以上である必要があります",
        path: ["east"],
      });
      return;
    }
    if (north - south > FIELD_SURVEY_MAP_BBOX_MAX_DEG) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `緯度差は ${FIELD_SURVEY_MAP_BBOX_MAX_DEG} 度以下にしてください`,
        path: ["north"],
      });
      return;
    }
    if (east - west > FIELD_SURVEY_MAP_BBOX_MAX_DEG) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `経度差は ${FIELD_SURVEY_MAP_BBOX_MAX_DEG} 度以下にしてください`,
        path: ["east"],
      });
      return;
    }
  });

// ---------- Field survey property map (Phase 1-D) ----------

export const fieldSurveyMapPropertyListQuerySchema = z
  .object({
    north: z.coerce.number().min(-90).max(90),
    south: z.coerce.number().min(-90).max(90),
    east: z.coerce.number().min(-180).max(180),
    west: z.coerce.number().min(-180).max(180),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    cursor: z.string().uuid().optional(),
    includeArchived: z
      .string()
      .default("false")
      .transform((v) => v === "true"),
  })
  .superRefine((v, ctx) => {
    if (v.north < v.south) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "north は south 以上である必要があります",
        path: ["north"],
      });
      return;
    }
    // 日付変更線跨ぎは Phase 1-D では非対応
    if (v.east < v.west) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "east は west 以上である必要があります",
        path: ["east"],
      });
      return;
    }
    if (v.north - v.south > FIELD_SURVEY_MAP_BBOX_MAX_DEG) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `緯度差は ${FIELD_SURVEY_MAP_BBOX_MAX_DEG} 度以下にしてください`,
        path: ["north"],
      });
      return;
    }
    if (v.east - v.west > FIELD_SURVEY_MAP_BBOX_MAX_DEG) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `経度差は ${FIELD_SURVEY_MAP_BBOX_MAX_DEG} 度以下にしてください`,
        path: ["east"],
      });
      return;
    }
  });

/**
 * 踏破ヒート（歩いた場所の蓄積表示）の集計クエリ。
 *
 * bbox の作法は fieldSurveyMapPropertyListQuerySchema と揃える（同じ地図が呼ぶので
 * 片方だけ緩いと「物件は出るのに色は出ない」のような食い違いが起きる）。
 *
 * ⚠scope（自分の分/全員の分）は**持たない**。色は最初から全社合計で、
 * 「Aさんが1度通れば1回、Bさんが1度通れば2回」（ユーザー決定 2026-07-28）。
 * 誰の分かを区別しないため、返す値に人を識別する情報が一切入らない。
 */
export const fieldSurveyCoverageQuerySchema = z
  .object({
    north: z.coerce.number().min(-90).max(90),
    south: z.coerce.number().min(-90).max(90),
    east: z.coerce.number().min(-180).max(180),
    west: z.coerce.number().min(-180).max(180),
    // 期間は「直近1年(365)」と「全期間(0)」だけ（ユーザー決定）。
    days: z.coerce.number().int().refine((v) => v === 365 || v === 0, {
      message: "days は 365(直近1年) か 0(全期間) のみ指定できます",
    }).default(365),
  })
  .superRefine((v, ctx) => {
    if (v.north < v.south) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "north は south 以上である必要があります",
        path: ["north"],
      });
      return;
    }
    if (v.east < v.west) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "east は west 以上である必要があります",
        path: ["east"],
      });
      return;
    }
    if (v.north - v.south > FIELD_SURVEY_MAP_BBOX_MAX_DEG) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `緯度差は ${FIELD_SURVEY_MAP_BBOX_MAX_DEG} 度以下にしてください`,
        path: ["north"],
      });
      return;
    }
    if (v.east - v.west > FIELD_SURVEY_MAP_BBOX_MAX_DEG) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `経度差は ${FIELD_SURVEY_MAP_BBOX_MAX_DEG} 度以下にしてください`,
        path: ["east"],
      });
      return;
    }
  });
