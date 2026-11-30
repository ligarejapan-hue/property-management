/**
 * 物件種別の共有定数
 *
 * UI・バリデーター・CSV取込で同じ値を参照するための単一の定義元。
 *
 * 後方互換値 (building / unit):
 *   既存の取込済みデータが参照している旧値。
 *   新規登録には使わないが、一覧・詳細画面で "（旧）" 付きで表示する。
 */

// ── 全列挙値 ─────────────────────────────────────────────────────────────────

export const PROPERTY_TYPE_VALUES = [
  // アクティブな種別（新規登録・CSV で推奨）
  "land",
  "house",
  "apartment_unit",
  "apartment_building",
  "apartment_block",
  "store",
  "office",
  "warehouse",
  "factory",
  "parking",
  "other",
  "unknown",
  // 後方互換（旧値）
  "building",
  "unit",
] as const;

export type PropertyTypeValue = (typeof PROPERTY_TYPE_VALUES)[number];

// ── 表示ラベル ────────────────────────────────────────────────────────────────

export const PROPERTY_TYPE_LABELS: Record<string, string> = {
  land:                "土地",
  house:               "戸建",
  apartment_unit:      "区分マンション",
  apartment_building:  "一棟マンション",
  apartment_block:     "一棟アパート",
  store:               "店舗",
  office:              "事務所",
  warehouse:           "倉庫",
  factory:             "工場",
  parking:             "駐車場",
  other:               "その他",
  unknown:             "不明",
  // 旧値（既存データ表示用）
  building:            "建物（旧）",
  unit:                "区分（旧）",
};

// ── UI セレクト用オプション ───────────────────────────────────────────────────
// 新規登録・編集フォームで表示する選択肢。旧値は末尾にまとめる。

export const PROPERTY_TYPE_OPTIONS: { value: string; label: string }[] = [
  { value: "land",               label: "土地" },
  { value: "house",              label: "戸建" },
  { value: "apartment_unit",     label: "区分マンション" },
  { value: "apartment_building", label: "一棟マンション" },
  { value: "apartment_block",    label: "一棟アパート" },
  { value: "store",              label: "店舗" },
  { value: "office",             label: "事務所" },
  { value: "warehouse",          label: "倉庫" },
  { value: "factory",            label: "工場" },
  { value: "parking",            label: "駐車場" },
  { value: "other",              label: "その他" },
  { value: "unknown",            label: "不明" },
  // 旧値（既存データを持つレコード編集時に選択肢として残す）
  { value: "building",           label: "建物（旧）" },
  { value: "unit",               label: "区分（旧）" },
];

// ── CSV 日本語ラベル → enum 値マッピング ──────────────────────────────────────
// CSV の「種別」列に日本語が入っている場合に正規化する。
// 重要: 新規取込では旧値（building / unit）を出力しない。曖昧な日本語ラベルは
// active な enum 値にだけ寄せる。「建物」は単独だと apartment_unit/building/house の
// 区別がつかないので "unknown" にフォールバックして人手判断に委ねる。

// ════════════════════════════════════════════════════════════════════════════
// 案件状況 (CaseStatus)
// ════════════════════════════════════════════════════════════════════════════

// 現役の15値(発注者決定 2026-10-20・「コンタクト中」は 2026-10-22 追加・「除外申請中」「除外」は 2026-10-25 追加=除外申請の欄と連動・上から順に進む)。並びは DB の enum の並び(並べ替え)と同じ。
// やめた値(owner_contacted など)と古い値(waiting_registry / done)はここに含めない
// =新しく保存できない。DB には enum として残る(戻すときに安全・古い記録の表示用)。
export const CASE_STATUS_VALUES = [
  "new_case",
  "contact_attempting",
  "contacting_owner",
  "appraisal",
  "negotiating",
  "brokerage_obtained",
  "on_sale",
  "contract_planned",
  "contracted",
  "sold",
  "other_brokerage",
  "hold",
  "closed",
  "lead_exclusion_requested",
  "lead_excluded",
] as const;

export type CaseStatusValue = (typeof CASE_STATUS_VALUES)[number];

export const CASE_STATUS_LABELS: Record<string, string> = {
  new_case:           "未着手",
  contact_attempting: "コンタクト中",
  contacting_owner:   "所有者とやりとり中",
  appraisal:          "査定中",
  negotiating:        "商談中",
  brokerage_obtained: "媒介取得",
  on_sale:            "販売中",
  contract_planned:   "契約予定",
  contracted:         "契約完了",
  sold:               "決済完了",
  other_brokerage:    "他社で決まった",
  hold:               "保留",
  closed:             "見送り・終了",
  lead_exclusion_requested: "除外申請中",
  lead_excluded:      "除外",
  // やめた値 — 古い変更履歴などの表示だけに使う
  owner_contacted:    "所有者連絡済（旧）",
  site_checked:       "現地確認済（旧）",
  confirming_owner:   "所有者確認中（旧）",
  dm_target:          "DM対象（旧）",
  dm_sent:            "DM送付済（旧）",
  response_received:  "反響あり（旧）",
  waiting_registry:   "登記待ち（旧）",
  done:               "完了（旧）",
};

export const CASE_STATUS_OPTIONS: { value: string; label: string }[] = CASE_STATUS_VALUES.map(
  (v) => ({ value: v, label: CASE_STATUS_LABELS[v] }),
);

/** CSV などの日本語の名前 → 値。今の名前に加えて、整理前の名前も読めるようにする。 */
export const CASE_STATUS_JP_TO_VALUE: Record<string, string> = {
  "未着手":           "new_case",
  "コンタクト中":     "contact_attempting",
  "所有者とやりとり中": "contacting_owner",
  "査定中":           "appraisal",
  "商談中":           "negotiating",
  "媒介取得":         "brokerage_obtained",
  "販売中":           "on_sale",
  "契約予定":         "contract_planned",
  "契約完了":         "contracted",
  "決済完了":         "sold",
  "他社で決まった":   "other_brokerage",
  "保留":             "hold",
  "見送り・終了":     "closed",
  "除外申請中":       "lead_exclusion_requested",
  "除外":             "lead_excluded",
  // 整理前(2026-10-20 まで)の名前
  "新規":             "new_case",
  "DM対象":           "new_case",
  "DM送付済":         "new_case",
  "所有者連絡中":     "contacting_owner",
  "所有者連絡済":     "contacting_owner",
  "現地確認済":       "contacting_owner",
  "所有者確認中":     "contacting_owner",
  "反響あり":         "contacting_owner",
  "媒介取得済":       "brokerage_obtained",
  "他社媒介":         "other_brokerage",
  "売却完了":         "sold",
  "終了":             "closed",
  // さらに古い名前
  "登記待ち":         "contacting_owner",
  "謄本待ち":         "contacting_owner",
  "完了":             "closed",
};

/** やめた値 → 現役の値。DB の移し替え(migration)と同じ対応表。 */
export const CASE_STATUS_DEPRECATED_MAP: Record<string, CaseStatusValue> = {
  owner_contacted:   "contacting_owner",
  site_checked:      "contacting_owner",
  confirming_owner:  "contacting_owner",
  response_received: "contacting_owner",
  dm_target:         "new_case",
  dm_sent:           "new_case",
  waiting_registry:  "contacting_owner",
  done:              "closed",
};

const CASE_STATUS_VALUE_SET = new Set<string>(CASE_STATUS_VALUES);

/**
 * CSV・API 入力値（日本語ラベル / 旧 enum 値 / 新 enum 値）を
 * アクティブな CaseStatusValue に正規化する。
 * 不明な値は null を返す（呼び出し側で new_case フォールバックまたは除去）。
 */
export function normalizeCaseStatusInput(value: unknown): CaseStatusValue | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const v = value.trim();
  // already a valid active value
  if (CASE_STATUS_VALUE_SET.has(v)) return v as CaseStatusValue;
  // deprecated enum value → new value
  if (Object.prototype.hasOwnProperty.call(CASE_STATUS_DEPRECATED_MAP, v)) return CASE_STATUS_DEPRECATED_MAP[v];
  // Japanese label → new value
  const fromJp = Object.prototype.hasOwnProperty.call(CASE_STATUS_JP_TO_VALUE, v) ? CASE_STATUS_JP_TO_VALUE[v] : undefined;
  if (fromJp && CASE_STATUS_VALUE_SET.has(fromJp)) return fromJp as CaseStatusValue;
  return null;
}

// ════════════════════════════════════════════════════════════════════════════
// 導入ルート (introductionRoute)
// ════════════════════════════════════════════════════════════════════════════

export const INTRODUCTION_ROUTE_VALUES = [
  "reception_csv",
  "dm_response",
  "phone_inquiry",
  "web_inquiry",
  "bulk_assessment",
  "referral",
  "field_survey",
  "manual_entry",
  "other",
] as const;

export type IntroductionRouteValue = (typeof INTRODUCTION_ROUTE_VALUES)[number];

export const INTRODUCTION_ROUTE_LABELS: Record<string, string> = {
  reception_csv:  "受付帳取込",
  dm_response:    "DM反響",
  phone_inquiry:  "電話問い合わせ",
  web_inquiry:    "Web問い合わせ",
  bulk_assessment: "一括査定",
  referral:       "紹介",
  field_survey:   "現地調査",
  manual_entry:   "手入力",
  other:          "その他",
};

export const INTRODUCTION_ROUTE_OPTIONS: { value: string; label: string }[] =
  INTRODUCTION_ROUTE_VALUES.map((v) => ({ value: v, label: INTRODUCTION_ROUTE_LABELS[v] }));

/**
 * 一括査定の会社(どの査定サイトから入った反響か・2026-11-30 発注者)。
 * ⚠会社を足すときは**ここに1行足すだけ**(値と表示名)。値は DB の properties.bulk_assessment_site に
 *   文字列で入る(検査はアプリ側=zod)。導入ルートが「一括査定」の物件にだけ入る。
 */
export const BULK_ASSESSMENT_SITES = [
  { value: "home4u", label: "HOME4U" },
  { value: "takauru", label: "タカウル（マンションレビュー）" },
  { value: "ieyi", label: "イエイ" },
  { value: "other", label: "その他" },
] as const;

export type BulkAssessmentSiteValue = (typeof BULK_ASSESSMENT_SITES)[number]["value"];

export const BULK_ASSESSMENT_SITE_VALUES = BULK_ASSESSMENT_SITES.map((s) => s.value) as unknown as readonly [
  BulkAssessmentSiteValue,
  ...BulkAssessmentSiteValue[],
];

export const BULK_ASSESSMENT_SITE_LABELS: Record<string, string> = Object.fromEntries(
  BULK_ASSESSMENT_SITES.map((s) => [s.value, s.label]),
);

export const BULK_ASSESSMENT_SITE_OPTIONS: { value: string; label: string }[] = BULK_ASSESSMENT_SITES.map((s) => ({
  value: s.value,
  label: s.label,
}));

// 表示ラベル → enum 値のリバースマップ（INTRODUCTION_ROUTE_LABELS から自動生成）。
// これにより表示ラベルが常に round-trip できる。
const _labelToValue = Object.fromEntries(
  Object.entries(INTRODUCTION_ROUTE_LABELS).map(([v, l]) => [l, v]),
);

export const INTRODUCTION_ROUTE_JP_TO_VALUE: Record<string, string> = {
  ..._labelToValue,
  // 追加エイリアス（CSV互換・旧ラベル）
  "受付帳CSV":      "reception_csv",
  "受付帳":         "reception_csv",
  "DM":             "dm_response",
  "電話問合":       "phone_inquiry",
  "電話":           "phone_inquiry",
  "WEB問合":        "web_inquiry",
  "Web問合":        "web_inquiry",
  "WEB":            "web_inquiry",
  "現地":           "field_survey",
  "手動":           "manual_entry",
};

const INTRODUCTION_ROUTE_VALUE_SET = new Set<string>(INTRODUCTION_ROUTE_VALUES);

/**
 * CSV・API 入力値（日本語ラベル / enum 値）を IntroductionRouteValue に正規化する。
 * 不明な値は null を返す。
 */
export function normalizeIntroductionRouteInput(value: unknown): IntroductionRouteValue | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const v = value.trim();
  if (INTRODUCTION_ROUTE_VALUE_SET.has(v)) return v as IntroductionRouteValue;
  const fromJp = INTRODUCTION_ROUTE_JP_TO_VALUE[v];
  if (fromJp && INTRODUCTION_ROUTE_VALUE_SET.has(fromJp)) return fromJp as IntroductionRouteValue;
  return null;
}

// ════════════════════════════════════════════════════════════════════════════

export const PROPERTY_TYPE_JP_TO_VALUE: Record<string, string> = {
  "土地":         "land",
  "戸建":         "house",
  "戸建て":       "house",
  "一戸建":       "house",
  "一戸建て":     "house",
  "区分マンション": "apartment_unit",
  "区分":         "apartment_unit",
  "区分所有":     "apartment_unit",
  "一棟マンション": "apartment_building",
  "マンション":   "apartment_building",
  "一棟アパート":  "apartment_block",
  "アパート":     "apartment_block",
  "店舗":         "store",
  "事務所":       "office",
  "オフィス":     "office",
  "倉庫":         "warehouse",
  "工場":         "factory",
  "駐車場":       "parking",
  "その他":       "other",
  "不明":         "unknown",
  // 「建物」単独は曖昧 → unknown（旧 importer は "building" にマップしていた）
  "建物":         "unknown",
};

// ════════════════════════════════════════════════════════════════════════════
// 登記状況 (registryStatus) / DM判断 (dmStatus) 表示ラベル
//   一覧画面（src/app/(dashboard)/properties/page.tsx）と CSV export で共有する。
//   値の集合は validators.ts の propertyListQuerySchema / 各 schema を正とする。
// ════════════════════════════════════════════════════════════════════════════

export const REGISTRY_STATUS_LABELS: Record<string, string> = {
  unconfirmed: "未取得",
  scheduled: "取得中",
  obtained: "取得済",
};

export const DM_STATUS_LABELS: Record<string, string> = {
  send: "送付可",
  hold: "未判断",
  no_send: "送付不可",
};

// ════════════════════════════════════════════════════════════════════════════
// 現況 (OccupancyStatus) 表示ラベル
//   物件詳細画面・棟詳細画面・販売図面 route で共有する。
// ════════════════════════════════════════════════════════════════════════════

export const OCCUPANCY_STATUS_LABELS: Record<string, string> = {
  vacant:   "空室",
  // ⚠2026-10-14 発注者指示: 「入居中」を「居住中(所有者本人が住んでいる)」と「賃貸中(人に貸している)」に分けた。
  //   既存の occupied は「居住中」として表示する(値はそのまま)。
  occupied: "居住中",
  rented:   "賃貸中",
  unknown:  "不明",
  // 2026-11-11 発注者指示: 土地の現況(土地の物件だけで選ぶ)。
  vacant_land: "更地",
  old_house:   "古屋あり",
};

/** 現況の値(OccupancyStatus)。検証・選択肢はここから作る(値の一覧を各所に書かない)。 */
export const OCCUPANCY_STATUS_VALUES = ["vacant", "occupied", "rented", "unknown", "vacant_land", "old_house"] as const;

/**
 * CSV などの現況の入力を値へ(日本語の表示名も受ける)。分からなければ null。
 * ⚠「入居中」は 2026-10-14 までの表示名=これまで occupied(居住中)として扱ってきたので、そのまま occupied に読む。
 */
export function normalizeOccupancyInput(raw: string | null | undefined): string | null {
  const s = (raw ?? "").normalize("NFKC").trim();
  if (s === "") return null;
  if ((OCCUPANCY_STATUS_VALUES as readonly string[]).includes(s)) return s;
  const byLabel: Record<string, string> = {
    空室: "vacant", 居住中: "occupied", 入居中: "occupied", 賃貸中: "rented", 不明: "unknown",
    更地: "vacant_land", 古屋あり: "old_house", 古家あり: "old_house",
  };
  return byLabel[s] ?? null;
}

/** 土地以外の現況の選択肢(表示順)。 */
export const BUILDING_OCCUPANCY_VALUES = ["vacant", "occupied", "rented", "unknown"] as const;
/** 土地だけの現況(更地・古屋あり)。土地以外の物件には保存しない。 */
const LAND_ONLY_OCCUPANCY_VALUES: readonly string[] = ["vacant_land", "old_house"];

/**
 * その種別にその現況を保存してよいか。更地・古屋ありは土地だけ。
 * ⚠土地に前から入っている空室・居住中は消さない(選び直せるよう画面に出す)=true。
 */
export function occupancyFitsType(propertyType: string | null | undefined, value: string | null | undefined): boolean {
  if (!value || !LAND_ONLY_OCCUPANCY_VALUES.includes(value)) return true;
  return propertyType === "land";
}
/** 土地の現況の選択肢(表示順・2026-11-11 発注者指示=更地・古屋あり・賃貸中・不明)。 */
const LAND_OCCUPANCY_VALUES = ["vacant_land", "old_house", "rented", "unknown"] as const;

/** 現況の選択肢(土地以外・画面のプルダウン用・表示順)。 */
export const OCCUPANCY_STATUS_OPTIONS: { value: string; label: string }[] = BUILDING_OCCUPANCY_VALUES.map(
  (value) => ({ value, label: OCCUPANCY_STATUS_LABELS[value] }),
);

/**
 * 種別に合う現況の選択肢。土地は更地・古屋あり・賃貸中・不明、ほかは空室・居住中・賃貸中・不明。
 * 今の値が選択肢に無いとき(土地に前から入っていた「居住中」など)は、消えて見えないよう末尾に足す。
 */
export function occupancyOptionsFor(
  propertyType: string | null | undefined,
  current?: string | null,
): { value: string; label: string }[] {
  const values: readonly string[] = propertyType === "land" ? LAND_OCCUPANCY_VALUES : BUILDING_OCCUPANCY_VALUES;
  const options = values.map((value) => ({ value, label: OCCUPANCY_STATUS_LABELS[value] }));
  if (current && !values.includes(current)) {
    options.push({ value: current, label: OCCUPANCY_STATUS_LABELS[current] ?? current });
  }
  return options;
}

/**
 * 現況(OccupancyStatus)を表示ラベルへ変換する。
 * - null / undefined → null
 * - 既知の enum 値 → 日本語ラベル（空室 / 居住中 / 賃貸中 / 不明）
 * - 未知の値 → そのまま返す（既に表示用文字列が入っているケース）
 */
export function localizeOccupancy(status: string | null | undefined): string | null {
  if (status == null) return null;
  return OCCUPANCY_STATUS_LABELS[status] ?? status;
}
