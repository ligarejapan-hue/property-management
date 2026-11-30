/**
 * Prisma-free field constants.
 *
 * このファイルは Prisma Client / DB / server-only モジュールを **一切 import しない**。
 * Rollback の純関数 (src/lib/import-rollback.ts) などが change-log.ts 経由で
 * Prisma runtime を巻き込まないようにするための分離点。
 *
 * 中身を変えるときは src/lib/change-log.ts と src/lib/import-rollback.ts の
 * 両方の挙動を必ず確認すること。
 */

/** Property 編集時に ChangeLog に記録する追跡対象 field 名。 */
export const PROPERTY_TRACKED_FIELDS = [
  "propertyType",
  "address",
  "postalCode",
  "lotNumber",
  "buildingNumber",
  "realEstateNumber",
  "registryStatus",
  "dmStatus",
  "caseStatus",
  // 契約予定日・決済予定日(案件ステータス 8〜10 の欄・2026-10-23)。
  "contractPlannedOn",
  "settlementPlannedOn",
  "introductionRoute",
  // 一括査定の会社(2026-11-30)。CSV 取込で導入ルートが一括査定以外になったとき空にする=その記録にも使う。
  "bulkAssessmentSite",
  // 取扱区分(仲介/買取再販・2026-11-04)。
  "businessType",
  // 問い合わせ者・除外申請(2026-10-24)。⚠問い合わせ者の値は変更履歴の窓口が伏せて返す。
  "inquirerName",
  "leadExclusionStatus",
  "leadExclusionRequestedAt",
  "leadExclusionDecidedAt",
  "gpsLat",
  "gpsLng",
  "zoningDistrict",
  "buildingCoverageRatio",
  "floorAreaRatio",
  "heightDistrict",
  "firePreventionZone",
  "scenicRestriction",
  "roadType",
  "roadWidth",
  "frontageWidth",
  "frontageDirection",
  "setbackRequired",
  "rosenkaValue",
  "rosenkaYear",
  "rebuildPermission",
  "architectureNote",
  // キーボックスの設置場所・解除番号(2026-11-26 発注者)。
  "keyBoxLocation",
  "keyBoxCode",
  "note",
  "assignedTo",
  // 区分マンションの8列(CSV の「既存物件の更新」= UPDATABLE_PROPERTY_FIELDS が書く)。
  // 以前は漏れていて、CSV で変えても変更履歴が残らず、取込の取り消しでも戻らなかった。
  "floorNo",
  "exclusiveArea",
  "exclusiveAreaRegistry",
  // 土地面積・計測方式・延床面積(謄本から空の欄を埋める・2026-10-25)。謄本の取込の変更履歴に残すため。
  "landArea",
  "landAreaMethod",
  "totalFloorArea",
  "balconyArea",
  "layoutType",
  "orientation",
  "managementFee",
  "repairReserveFee",
  "ownershipShareNote",
];

/** Owner 編集時に ChangeLog に記録する追跡対象 field 名。 */
export const OWNER_TRACKED_FIELDS = [
  "name",
  "nameKana",
  "phone",
  "zip",
  "address",
  // ⚠現住所も履歴に残す。残さないと「誰がいつ現住所を入れたか」が追えないうえ、
  // 住所補完(address-fill)が「変更履歴の有無」で安全判定しているガードも素通りする。
  "currentZip",
  "currentAddress",
  "note",
  "email",
  "corporateNumber",
  "companyRegistryNumber",
];

/** Building 編集時に ChangeLog に記録する追跡対象 field 名。 */
export const BUILDING_TRACKED_FIELDS = [
  "name",
  "address",
  "postalCode",
  "lotNumber",
  "realEstateNumber",
  "totalFloors",
  "totalUnits",
  "builtYear",
  "structureType",
  "managementCompany",
  // F3 Task8: 築月・地下階。
  "builtMonth",
  "basementFloors",
  "gpsLat",
  "gpsLng",
  "note",
];
