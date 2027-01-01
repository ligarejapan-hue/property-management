"use client";

import { extraParcelsText, parcelNumberLabel, readExtraParcels } from "@/lib/property-parcels";
import { supportsUnitFields } from "@/lib/property-building-name";
import ParcelChangeDialog from "@/components/properties/parcel-change-dialog";
import { landChoices } from "@/lib/property-parcel-changes";
import { useState, useEffect, useCallback, useMemo, useRef, use, type Dispatch, type SetStateAction } from "react";
import { draftKey, readDraft } from "@/lib/drafts/draft-store";
import { decideEditDraftOnLoad, parsePropertyEditDraft } from "@/lib/drafts/screens/property-edit";
import { BackLink } from "@/components/ui/back-link";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { useRouter } from "next/navigation";
import ParcelDetachDialog from "@/components/properties/parcel-detach-dialog";
import { formatBuiltYearMonth } from "@/lib/built-year-month";
import { unitBuildingFacts } from "@/lib/sales-sheet/unit-building-facts";
import { initialPropertyTab } from "@/lib/property-detail-tab";
import {
  ArrowLeft,
  AlertTriangle,
  Building2,
  Edit,
  FileCheck,
  SquareArrowOutUpRight,
  Handshake,
  Loader2,
  Mail,
  MapPinned,
  Split,
  MoreHorizontal,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import {
  badgeIntentClass,
  REGISTRY_STATUS_INTENT,
  DM_STATUS_INTENT,
} from "@/components/ui/status-badge";
import CommentTab from "@/components/properties/comment-tab";
import {
  RegistryEntriesPanel,
  RegistryShareBadge,
  type RegistryEntriesViewProps,
} from "@/components/properties/registry-entries-panel";
import {
  UndeliverableClearNotice,
  mailingAddressChanges,
  undeliverableClearResultMessage,
  type UndeliverableSummaryProps,
} from "@/components/properties/undeliverable-clear-notice";
import NextActionTab from "@/components/properties/next-action-tab";
import AgentInquiryTab from "@/components/properties/agent-inquiry-tab";
import AttachmentTab from "@/components/properties/attachment-tab";
import HistoryTab from "@/components/properties/history-tab";
import HistoryTimeline from "@/components/history-timeline/history-timeline";
import PhotoTab from "@/components/properties/photo-tab";
import dynamic from "next/dynamic";
// 「間取り・3D」タブはブラウザだけで読む(PDF を画像にする部品 pdfjs-dist をサーバー側の画面の組み立てに入れない・2026-12-18)。
const RoomsTab = dynamic(() => import("@/components/properties/rooms-tab"), { ssr: false });
import CandidateList from "@/components/properties/candidate-list";
import ActionBar, { usePropertyAction } from "@/components/properties/action-bar";
import { shownDmStatus } from "@/lib/properties/dm-optimistic";
import { MenuButton, type MenuItem } from "@/components/ui/menu-button";
import { Tabs, tabPanelProps, type TabItem } from "@/components/ui/tabs";
import { SkeletonRows } from "@/components/ui/skeleton";
import { useSession } from "next-auth/react";
import DmScenarioField from "@/components/properties/dm-scenario-field";
import RegistryLocationSearchButton from "@/components/properties/registry-location-search-button";
import RegistryOwnerApplyButton from "@/components/properties/registry-owner-apply-button";
import { isLandPropertyType } from "@/lib/registry-fetch/registry-target";
import PropertyEditForm from "@/components/properties/property-edit-form";
import { BuildingLinkNotice } from "@/components/buildings/building-link-notice";
import BuildingLinkDialog from "@/components/buildings/building-link-dialog";
import { buildingNameLinkMode } from "@/lib/building-link/link-dialog-model";
import type { BuildingChoice } from "@/lib/building-link/resolve";
import { takeBuildingLinkNotice } from "@/lib/building-link/notice";
// ⚠apply.ts は prisma を読むサーバー側のファイル。型だけを読む。
import type { BuildingLinkOutcome } from "@/lib/building-link/apply";
import InvestigationTab from "@/components/properties/investigation-tab";
import { decideNoLockRetry, noLockChangedMessage } from "@/lib/no-lock-patch-retry";
import { fetchPropertyDetail, deleteProperty, updatePropertyOwner, unlinkPropertyOwner, updateOwner, clearOwnerDmUndeliverable, fetchQualityCheck, apiErrorCode, codeFromErrorBody, type EditLockStatusRow } from "@/lib/api-client";
import { REGISTRY_OWNER_MISMATCH_CODES, REGISTRY_OWNER_REVIEW_HREF } from "@/lib/quality-check-rules";
// 編集中の鍵(仕様 6.1・6.2)。所有者カードは1枚ごとに別資源として鍵を持つ(Task 6)。
// ⚠複製タブ確認(ensureUniqueScreenToken・最大300ms)はこの画面(親)で1回だけ済ませ、
//   結果(tokenReady)を各カードへ配る——カードごとに待たせない(下の PropertyDetailPage 内)。
import { useEditLock } from "@/hooks/use-edit-lock";
// 見ている側(仕様 6.3・Task 9)。物件+所有者すべての状態を1つの周期で問い合わせ、
// 帯・disabledの判断はこの画面が row をそのまま見て決める(判断は状態を返すだけ)。
import { useEditLockStatus } from "@/hooks/use-edit-lock-status";
import type { EditLockStatusResource } from "@/lib/edit-lock/status-controller";
// 応答器(answerScreenTokenProbes)+複製タブ確認(ensureUniqueScreenToken)の一生は
// useEditScreenToken に括り出した(外部レビュー@codex P1 round2)。鍵のヘッダを
// 送る画面はすべてこの hook を呼ぶ契約——物件詳細だけの特権ではない
// (admin/owners/[id] も CorporateLookupPanel 経由で鍵のヘッダを送るため呼ぶ)。
import { useEditScreenToken } from "@/hooks/use-edit-screen-token";
import { editLockHeaders } from "@/lib/edit-lock/screen-token-client";
import { EditLockBanner, EditLockHolderBanner, BAND as EDIT_LOCK_BAND } from "@/components/edit-lock/edit-lock-banner";
import { EditLockNotices } from "@/components/notifications/edit-lock-notices";
// canSubmitSave・shouldShowLockUnavailableNotice は保存可否の判断(決定層)。
// Task 5(物件の編集ウィンドウ)が切り出し、Task 6 fix round 1 #3 で
// src/lib/edit-lock/save-gate.ts へ移した(component module一式を巻き込まずに
// 2つの純関数だけを import できるようにするため)。同じ判断なので複製しない。
import {
  canSubmitSave,
  shouldShowLockUnavailableNotice,
  isEditLockHeldByOther,
  editLockUnavailableTitle,
} from "@/lib/edit-lock/save-gate";
// EDIT_LOCKEDの文言組み立て(仕様6.5・fix round1)。窓口の423は氏名・時刻を返さないため、
// 状態の窓口へ1回だけ問い合わせて組み立てる(鍵を持たない入口専用)。
// ⚠`showComposedEditLockedMessage` は同じ組み立てを**鍵を持つ**入口(所有者カード)で
//   使うための1本(横断レビュー I2)。封筒のmessageを即座に出し、届いたら差し替える。
import { composeEditLockedMessage, showComposedEditLockedMessage } from "@/lib/edit-lock/locked-message";
import { OwnerEditableFields, buildOwnerUpdatePayload, canEditOwner } from "@/lib/owner-edit-utils";
import { canShowAddOwner } from "@/lib/owner-link-utils";
import {
  normalizeCorporateNumber,
  normalizeCompanyRegistryNumber,
  classifyCorporateIdentifier,
  detectCorporateNumberInOwnerLike,
  detectCompanyRegistryNumberInOwnerLike,
} from "@/lib/corporate-number";
import { OwnerMemoHistory } from "@/components/owners/OwnerMemoHistory";
import { OwnerMislinkModal } from "@/components/owners/OwnerMislinkModal";
import { OwnerLinkModal } from "@/components/owners/owner-link-modal";
import CorporateLookupPanel from "@/components/owners/corporate-lookup-panel";
import { AddressLookupControls } from "@/components/address/address-lookup-controls";
import { useScreenProtection } from "@/components/screen-protection/screen-protection-provider";
import { SalesSheetCreateButton } from "@/components/sales-sheet/SalesSheetCreateButton";
import CaseDatesField from "@/components/properties/case-dates-field";
import InquirerNameField from "@/components/properties/inquirer-name-field";
import LeadExclusionField from "@/components/properties/lead-exclusion-field";
import { PropertyLeadFollowupField } from "@/components/lead-followup/followup-status";
import BusinessTypeField from "@/components/properties/business-type-field";
import { newDealHref, type PropertyDealSummary } from "@/lib/property-business-type";
import { SalesSheetList } from "@/components/sales-sheet/SalesSheetList";
import { AppraisalDeckCard } from "@/components/appraisal-deck/AppraisalDeckCard";
import { salesSheetTemplateKindFor } from "@/lib/sales-sheet/template-kind";
import { landBuildingAreaRows } from "@/lib/property-area-display";
import { formatPhoneJp } from "@/lib/phone-format-jp";
import { registryObtainedDateLabel } from "@/lib/registry-obtained-date";
import { displayHalfWidth } from "@/lib/notation";
import {
  beginRefresh,
  createRefreshState,
  resolveFailure,
  resolveSuccess,
  shouldClearLoading,
  type RefreshOutcome,
} from "@/lib/property-refresh/refresh-coordinator";

// ---------- Label maps ----------

import {
  PROPERTY_TYPE_LABELS,
  CASE_STATUS_LABELS,
  CASE_STATUS_OPTIONS,
  INTRODUCTION_ROUTE_LABELS,
  BULK_ASSESSMENT_SITE_LABELS,
  INTRODUCTION_ROUTE_OPTIONS,
  OCCUPANCY_STATUS_LABELS,
} from "@/lib/property-types";
import BulkAssessmentSiteFieldView from "@/components/properties/bulk-assessment-site-field";
import { BULK_ASSESSMENT_SITE_NONE_LABEL } from "@/lib/bulk-assessment-site";
import { StickyTop } from "@/components/ui/sticky-top";
import { ContactCheck } from "@/components/ui/contact-check";
import { useDisplayFlash } from "@/hooks/use-saved-flash";

const REGISTRY_STATUS_LABELS: Record<string, string> = {
  unconfirmed: "未取得",
  scheduled: "取得中",
  obtained: "取得済",
};

const DM_STATUS_LABELS: Record<string, string> = {
  send: "送付可",
  hold: "未判断",
  no_send: "送付不可",
};

// v2: バッジ色は共通レシピ(status-badge.tsx)の intent から導出。
// 一覧ページと定義が重複していたものを共通化(scheduled は yellow → amber)。
const registryBadgeStyles: Record<string, string> = {
  obtained: badgeIntentClass(REGISTRY_STATUS_INTENT.obtained),
  unconfirmed: badgeIntentClass(REGISTRY_STATUS_INTENT.unconfirmed),
  scheduled: badgeIntentClass(REGISTRY_STATUS_INTENT.scheduled),
};

const dmBadgeStyles: Record<string, string> = {
  send: badgeIntentClass(DM_STATUS_INTENT.send),
  no_send: badgeIntentClass(DM_STATUS_INTENT.no_send),
  hold: badgeIntentClass(DM_STATUS_INTENT.hold),
};

// ---------- Tabs ----------

const tabs = [
  { key: "basic", label: "基本情報" },
  { key: "owner", label: "所有者情報" },
  { key: "photos", label: "写真" },
  { key: "rooms", label: "間取り・3D" },
  { key: "investigation", label: "調査情報" },
  { key: "actions", label: "ネクストアクション" },
  { key: "inquiries", label: "反響" },
  { key: "comments", label: "コメント" },
  { key: "attachments", label: "添付ファイル" },
  { key: "timeline", label: "経緯" },
  { key: "history", label: "変更履歴" },
] as const;

type TabKey = (typeof tabs)[number]["key"];

// ---------- Types ----------

interface ApiOwner {
  id: string;
  name: string | null;
  nameKana: string | null;
  phone: string | null;
  zip: string | null;
  address: string | null;
  /**
   * 現住所の郵便番号。所有者が引っ越して登記を変更していない場合に使う。
   * owner_zip と同じ表示レベルでマスク/非表示になる（hidden 時はキーが無い）。
   */
  currentZip?: string | null;
  /**
   * 現住所。空（未設定）なら登記上の住所を使う（送付先の解決は
   * src/lib/owner-mailing-address.ts の resolveMailingAddress が行う）。
   * owner_address と同じ表示レベルでマスク/非表示になる。
   */
  currentAddress?: string | null;
  /** 所有者の備考。owner_note が hidden ならキーが無い(undefined)。 */
  note?: string | null;
  /** hidden 時は API レスポンスにキーが存在しない（undefined）。null は「空値」と区別する。 */
  email?: string | null;
  /** 法人番号（13桁数字、display-level に応じて masked/hidden される）。 */
  corporateNumber?: string | null;
  /** 会社法人等番号（12桁、corporateNumber と同じ display-level でマスク/非表示）。 */
  companyRegistryNumber?: string | null;
  /** owner:read がない場合は API レスポンスが { id } のみになるため optional。 */
  version?: number;
}

interface ApiPropertyOwner {
  id: string;
  propertyId: string;
  ownerId: string;
  relationship: string | null;
  isPrimary: boolean;
  /** 物件×所有者単位のメモ（PropertyOwner.note）。Owner.note とは別軸。 */
  note: string | null;
  owner: ApiOwner;
  /** 登記上の記載(所有者事項の行ごとの住所と持分)。無い・見せない人には null。住所は API が伏せ済み。 */
  registry?: RegistryEntriesViewProps | null;
  /** 解除していない宛先不明の件数(2026-11-13)。無い・見せない人には null。氏名・住所は含まない。 */
  dmUndeliverable?: UndeliverableSummaryProps | null;
}

interface ApiPhoto {
  id: string;
  url: string;
  caption: string | null;
  sortOrder: number;
}

interface ApiNextAction {
  id: string;
  title: string;
  scheduledAt: string;
  isCompleted: boolean;
  assignee: { id: string; name: string } | null;
}

interface ApiProperty {
  id: string;
  propertyType: string;
  address: string;
  lotNumber: string | null;
  buildingNumber: string | null;
  /** 2筆目以降の土地・2棟目以降の建物(2026-11-05)。 */
  extraParcels?: unknown;
  /** 物件名(任意)。集合住宅の種別のときだけ値が入る。 */
  buildingName: string | null;
  realEstateNumber: string | null;
  registryStatus: string;
  /**
   * 謄本(registry)添付の件数(基本情報の「謄本 ○件」行)。件数のみ・ファイル名/所在は含まない。
   * null = registry_pdf:preview を持たない閲覧者(=行自体を出さない)。
   */
  registryAttachmentCounts: { owner: number; all: number; other: number } | null;
  /** 取得日の元(ISO)。謄本を見られない人・記録が無いときは null(mock では無いことがある)。 */
  registryObtainedAt?: string | null;
  /** 取扱区分(brokerage/resale・null=未定・2026-11-04)。 */
  businessType?: string | null;
  /** この物件の取引。null=取引を見る権限が無い(取引の行を出さない)。 */
  deals?: PropertyDealSummary[] | null;
  dmStatus: string;
  caseStatus: string;
  /** 契約予定日・決済予定日("YYYY-MM-DD"・未定は null)。案件ステータス 8〜10 のときだけ欄が出る。 */
  contractPlannedOn: string | null;
  settlementPlannedOn: string | null;
  isArchived: boolean;
  note: string | null;
  /** キーボックスの設置場所・解除番号(2026-11-26)。反響タブにも出す。 */
  keyBoxLocation: string | null;
  keyBoxCode: string | null;
  gpsLat: number | null;
  gpsLng: number | null;
  zoningDistrict: string | null;
  buildingCoverageRatio: number | null;
  floorAreaRatio: number | null;
  heightDistrict: string | null;
  firePreventionZone: string | null;
  scenicRestriction: string | null;
  roadType: string | null;
  roadWidth: number | null;
  frontageWidth: number | null;
  frontageDirection: string | null;
  setbackRequired: string | null;
  rosenkaValue: number | null;
  rosenkaYear: number | null;
  rebuildPermission: string | null;
  architectureNote: string | null;
  investigationConfirmedAt: string | null;
  // Unit-specific fields
  buildingId: string | null;
  // [F3 Task5] version/_count は作成ダイアログの「物件にも保存する」（棟の楽観ロック用
  // buildingVersion・「同じ棟の N部屋」の N）が読む。GET /api/properties/[id] の
  // building select 拡張と対応する。
  // [F3 Task7] structureType/totalFloors/totalUnits/basementFloors/builtYear/builtMonth は
  // 物件編集画面の「販売」区分が読み取り専用で表示する（棟の値が正・この画面からは編集不可）。
  building: {
    id: string;
    name: string;
    version: number;
    _count: { properties: number };
    structureType: string | null;
    totalFloors: number | null;
    totalUnits: number | null;
    basementFloors: number | null;
    builtYear: number | null;
    builtMonth: number | null;
  } | null;
  roomNo: string | null;
  floorNo: number | null;
  exclusiveArea: number | null;
  exclusiveAreaRegistry?: number | null;
  balconyArea: number | null;
  layoutType: string | null;
  orientation: string | null;
  managementFee: number | null;
  repairReserveFee: number | null;
  occupancyStatus: string | null;
  ownershipShareNote: string | null;
  introductionRoute: string | null;
  /** 一括査定の会社(home4u/takauru/ieyi/other・null=不明)。導入ルートが一括査定の物件だけ。 */
  bulkAssessmentSite?: string | null;
  /** 問い合わせ者(反響の申込者の氏名)。owner:read が無いと API が返さない(undefined)。 */
  inquirerName?: string | null;
  /** 除外申請(requested/approved/rejected・null=なし)と日付("YYYY-MM-DD")。 */
  leadExclusionStatus: string | null;
  leadExclusionRequestedAt: string | null;
  leadExclusionDecidedAt: string | null;
  /** DMの種類(台帳の id)。null=自動(導入ルートから決まる・設計 2026-09-27 §3.6)。 */
  dmScenarioId: string | null;
  importSource: string | null;
  version: number;
  // ── 「販売」区分(F3 Task7) ─────────────────────────────────────────────
  salePrice: number | null;
  saleTaxType: string | null;
  saleTaxAmount: number | null;
  access: string | null;
  landArea: number | null;
  landAreaMethod: string | null;
  totalFloorArea: number | null;
  builtYear: number | null;
  builtMonth: number | null;
  structureType: string | null;
  aboveFloors: number | null;
  basementFloors: number | null;
  parking: string | null;
  totalUnits: number | null;
  grossYield: number | null;
  expectedIncome: number | null;
  createdAt: string;
  updatedAt: string;
  assignedTo: string | null;
  assignee: { id: string; name: string } | null;
  creator: { id: string; name: string } | null;
  propertyOwners: ApiPropertyOwner[];
  photos: ApiPhoto[];
  nextActions: ApiNextAction[];
}

// ---------- Component ----------

/**
 * 取り直しの判定結果（refresh-coordinator が返す）を画面へ反映する**唯一の場所**。
 * ⚠反映を書く場所を増やすと、「どこかだけ showError を見ていない」というずれが必ず起きる。
 * ⚠コンポーネントの外に置く: 中に置くと useCallback の依存配列が増え、
 *   取り直しの再生成条件（[id, loadQualityIssues]）まで変わってしまう。
 */
function applyRefreshOutcome(
  outcome: RefreshOutcome,
  data: ApiProperty | null,
  setProperty: (property: ApiProperty) => void,
  setError: (message: string | null) => void,
): boolean {
  if (outcome.applyData && data !== null) setProperty(data);
  if (outcome.showError !== null) setError(outcome.showError);
  else if (outcome.clearError) setError(null);
  return outcome.applyData;
}

export default function PropertyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { id } = use(params);
  // ?tab=attachments のように、ほかの画面からタブを指定して開ける(ドライブ連携の紐づけ一覧 → 添付ファイル)。
  const { tab: tabParam } = use(searchParams);
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<TabKey>(() =>
    initialPropertyTab(tabParam, tabs.map((t) => t.key)),
  );
  const [property, setProperty] = useState<ApiProperty | null>(null);
  // 主タブ(画面の動きの改善 P1b M16: 共通の Tabs=下線が滑る・矢印キーで移れる)。所有者の数を見出しに添える。
  const ownerCount = property?.propertyOwners.length ?? 0;
  const tabItems = useMemo<TabItem<TabKey>[]>(
    () =>
      tabs.map((tab) => ({
        key: tab.key,
        label:
          tab.key === "owner" && ownerCount > 0 ? (
            <>
              {tab.label}
              <span className="ml-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-blue-100 text-[10px] font-bold text-blue-700">
                {ownerCount}
              </span>
            </>
          ) : (
            tab.label
          ),
      })),
    [ownerCount],
  );
  const [loading, setLoading] = useState(true);
  // 画面の動きの改善 P2(M10): 編集の窓で保存したら、基本情報の変わった欄だけを一瞬色付けする
  //   (読み込み中は比べない)。
  const { ref: basicFlashRef, expect: expectBasicFlash } = useDisplayFlash(loading ? null : property);
  const [error, setError] = useState<string | null>(null);
  const [showEditForm, setShowEditForm] = useState(false);
  // 「物件を編集」を押してから開くまで(最新の内容の取り直し待ち)の印と、物件が替わった回数。
  // ⚠待っている間に別の物件へ移ったら、移った先の編集を開かない(@codex PR#740 1巡目)。頼まれていない物件の
  //   小窓が開き、編集の鍵まで取ってしまう。物件が替わるたびに回数を進め、押したときの回数と違えば開かない。
  const openingEditRef = useRef(false);
  const editOpenGenRef = useRef(0);
  // 編集の途中で別のメニューへ移って戻ったら、編集の小窓を開き直す(設計書 2026-10-13 §3-3)。
  // ⚠物件ごとに最初の読み込みで1回だけ判定する(編集中の取り直しで控えを消さない)。
  const editDraftCheckedRef = useRef<string | null>(null);
  // 読み込みで「開き直したい」と分かった印。開くのは物件の書き込み権限を確かめてから(下の描画の頭)。
  const [editDraftReopenPending, setEditDraftReopenPending] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // 土地・建物を別の物件にする(2026-11-06 3回目の3つ目)。
  // ⚠開いた物件の id で持つ(戻る/進むで別の物件に移ったら出さない)。
  const [parcelDetachFor, setParcelDetachFor] = useState<string | null>(null);
  const [parcelDetached, setParcelDetached] = useState<{ sourceId: string; newPropertyId: string; message: string } | null>(null);
  // 棟へつないだ結果の知らせ(設計 §6.2)。編集の保存後か、新規登録・貼り付けから
  // 預かったもの(読み込みが終わった後に1回だけ取り出す)。
  const [buildingNotice, setBuildingNotice] = useState<BuildingLinkOutcome | null>(null);
  // 添付ファイルタブへ「一覧を読み直して」と伝える合図（値が変わったときだけ効く）。
  // ⚠あのタブは開いた瞬間に一度だけ読み込むため、開いたまま謄本を取り込んでも
  //   一覧が増えなかった（2026-08-20 に『取り込めていない』と誤解された原因）。
  const [attachmentsRefreshToken, setAttachmentsRefreshToken] = useState(0);

  // 品質警告 (§8-6): 一覧と同じ fetchQualityCheck の scoped モードで当該物件分のみ取得。
  // severity=info は対象外。取得失敗時はセクション非表示（fail-safe: 詳細全体を壊さない）。
  // reviewLink=謄本の名義と違う警告で、確認の画面を開ける人だけ true(2026-11-08)。
  const [qualityIssues, setQualityIssues] = useState<
    Array<{ severity: "error" | "warning"; message: string; reviewLink?: boolean }>
  >([]);

  const handleDelete = async () => {
    if (!property) return;
    const ok = window.confirm(
      `物件「${property.address}」を削除します。この操作は取り消せません。
所有者に紐づくDMの反響・送付履歴は所有者情報に引き継がれます(紐づけの無い記録は削除されます)。よろしいですか？`,
    );
    if (!ok) return;
    setDeleting(true);
    try {
      await deleteProperty(property.id);
      router.push("/properties");
      router.refresh();
    } catch (err) {
      alert(err instanceof Error ? err.message : "削除に失敗しました");
      setDeleting(false);
    }
  };

  // 品質警告取得 (@codex P2: 物件更新時にも再取得): useCallback 化して fetchProperty から
  // も呼ぶことで ActionBar/編集保存/所有者更新等の後も最新警告を反映する。
  // seq guard: fire-and-forget でも後着リクエストが先着の stale 結果で state を上書きしない。
  // void 呼び出しでも cancelled フラグを誰も true にしない問題を解消（ref シーケンス方式）。
  const qualityReqSeq = useRef(0);
  // 物件本体の取り直しの世代（通常の取り直しと静かな取り直しで共有する）。
  // ⚠**発行**(Req)と**反映できた**(Applied)を分ける（@codex R3 P2）。まとめてしまうと、
  //   best-effort の静かな取り直しが**失敗しただけ**で、ちゃんと返ってきた通常の
  //   取り直しの結果まで「古い」と判定されて捨てられ、画面が古いまま残る。
  //   ⇒ 世代を進めるのは**中身を反映できたときだけ**にする。
  // 取り直しの交通整理は純関数へ（refresh-coordinator）。判定を画面に直書きしていたら
  // @codex に 5 巡連続で別々の穴を指摘されたため、**順番を並べた本物のテスト**で
  // 固定できる形に出した。ここが持つのはその状態だけ。
  const refreshStateRef = useRef(createRefreshState());
  const loadQualityIssues = useCallback(async () => {
    const seq = ++qualityReqSeq.current;
    try {
      const json = await fetchQualityCheck({ propertyIds: [id] });
      if (seq !== qualityReqSeq.current) return; // 後発リクエストが来ていたら破棄（後着勝ち）
      const typed = json as {
        data?: Array<{
          propertyId: string;
          severity: "error" | "warning" | "info";
          code?: string;
          message: string;
        }>;
        canOpenRegistryOwnerReview?: boolean;
      };
      const data = typed.data ?? [];
      setQualityIssues(
        data
          .filter((i) => i.severity !== "info")
          .map((i) => ({
            severity: i.severity as "error" | "warning",
            message: i.message,
            reviewLink:
              typed.canOpenRegistryOwnerReview === true &&
              !!i.code &&
              REGISTRY_OWNER_MISMATCH_CODES.has(i.code),
          })),
      );
    } catch {
      // 取得失敗時は stale 警告を残さずクリア（最新リクエストの場合のみ＝古い失敗が新しい成功を消さない）
      if (seq === qualityReqSeq.current) setQualityIssues([]);
    }
  }, [id]);

  const fetchProperty = useCallback(async () => {
    // 利用者の操作による取り直し（画面を「読み込み中」にする）。
    const ticket = beginRefresh(refreshStateRef.current, "full");
    setLoading(true);
    setError(null);
    try {
      const data = await fetchPropertyDetail(id);
      const applied = applyRefreshOutcome(
        resolveSuccess(refreshStateRef.current, ticket),
        data as unknown as ApiProperty,
        setProperty,
        setError,
      );
      // 新規登録・貼り付けから預かった知らせを、読み込みが終わってから1回だけ取り出す。
      // ⚠effect の本体や useState の初期化では取らない(eslint set-state-in-effect /
      //   サーバー描画との食い違い)。⚠無いとき null で上書きしない(保存後の知らせを
      //   この取り直しで消さない)。⚠結果を画面に使わなかった(古い読み込みが遅れて
      //   届いた=別の物件へ移った後など)ときは取り出さない(前の物件の知らせを出さない)。
      if (applied) {
        const stashed = takeBuildingLinkNotice(id);
        if (stashed) setBuildingNotice(stashed);
      }
      // 編集の途中の控えがあれば開き直す。版が違っても控えは捨てない(2026-11-15)=開いた小窓が、
      // 変えた欄だけ最新の内容に重ねて「ほかで更新がありました」と知らせる。
      if (applied && editDraftCheckedRef.current !== id) {
        editDraftCheckedRef.current = id;
        const editKey = draftKey("property-edit", id);
        const decision = decideEditDraftOnLoad(
          readDraft(editKey, parsePropertyEditDraft)?.data ?? null,
          id,
          (data as unknown as ApiProperty).version,
        );
        if (decision === "reopen" || decision === "stale") setEditDraftReopenPending(true);
      }
    } catch (err) {
      applyRefreshOutcome(
        resolveFailure(
          refreshStateRef.current,
          ticket,
          err instanceof Error ? err.message : "データ取得に失敗しました",
        ),
        null,
        setProperty,
        setError,
      );
    } finally {
      if (shouldClearLoading(refreshStateRef.current, ticket)) setLoading(false);
    }
    // 物件再取得に連動して品質警告も更新する（@codex P2: 更新後も最新の警告を表示）。
    void loadQualityIssues();
  }, [id, loadQualityIssues]);

  // 画面を「読み込み中」に差し替えない取り直し。謄本の取得・取り込みが成功したときに使う。
  // ⚠loading を立てない＝このページの子（謄本の実況パネル）が作り直されない。立てると
  //   成功直後に実況の見返しが消える（@codex #380 R3 P2 で踏んだ回帰）。
  // ⚠静かな更新なので、失敗しても画面は壊さない（利用者は従来どおり
  //   「閉じる（物件情報を更新）」でいつでも本筋の取り直しができる）。
  // ⚠**取り直せたかを返す**(@codex #398 R5 P2)。この関数は画面を壊さないために
  //   失敗を握りつぶすので、呼び出し側が「待った＝新しくなった」と思い込むと、
  //   古い版番号のまま再挑戦して弾かれる。false=取り直せていない、を返す。
  const refreshPropertyQuietly = useCallback(async (): Promise<boolean> => {
    const ticket = beginRefresh(refreshStateRef.current, "quiet");
    try {
      const data = await fetchPropertyDetail(id);
      const applied = applyRefreshOutcome(
        resolveSuccess(refreshStateRef.current, ticket),
        data as unknown as ApiProperty,
        setProperty,
        setError,
      );
      if (applied) void loadQualityIssues();
      return applied;
    } catch (err) {
      // 静かな更新**自身**の失敗は表に出さない（best-effort）。出るのは
      // 「預かっている失敗があり、これが決着になった」ときだけ（純関数が決める）。
      applyRefreshOutcome(
        resolveFailure(
          refreshStateRef.current,
          ticket,
          err instanceof Error ? err.message : "データ取得に失敗しました",
        ),
        null,
        setProperty,
        setError,
      );
      return false;
    }
  }, [id, loadQualityIssues]);

  // 謄本の取得・取り込みが成功したときの反映。
  // ⚠発注者指示（2026-08-20）＝**知らせるのは失敗のときだけ**。成功時に**新しい通知は
  //   足さない**（トーストも、タブの自動切替もしない）＝結果が画面に出れば足りる：
  //   ①添付ファイル一覧に取り込んだPDFが出る ②謄本の状態バッジが最新になる。
  //   ⚠従来からの一行の完了表示は残す（設計提示時に明示して承認済み）。
  // ⚠**取り直しの約束(Promise)を返す**(@codex #398 R4 P2)。投げっぱなしにすると、
  //   回収の入口を押した直後に**古い版番号のまま**再挑戦できてしまい、また弾かれる。
  //   成功時の反映は従来どおり待たずに使ってよい(返り値を無視するだけ)。
  // 「物件を編集」を開く。**開く前に最新の内容を取り直す**(2026-11-15 発注者決定=案1)。
  // ⚠小窓が送る版は、この画面が持っている物件の版。画面を開いたあとに、調査情報の自動取得(空欄を埋めて版を進める)や
  //   ほかの人の保存が入ると版が古くなり、何も重なっていなくても「他のユーザーが先に更新しています」で保存できなかった。
  // ⚠取り直しに失敗しても開く(今までと同じ状態で開くだけ。保存時にサーバーが版を確かめる)。
  // ⚠二重に押しても取り直しは1回(開くのを待っている間は何もしない)。
  // ⚠待っている間に別の物件へ移ったら開かない(押したときの物件のまま、のときだけ開く)。
  const openEditForm = useCallback(async () => {
    if (openingEditRef.current) return;
    openingEditRef.current = true;
    const gen = editOpenGenRef.current;
    try {
      await refreshPropertyQuietly();
    } finally {
      if (gen === editOpenGenRef.current) {
        openingEditRef.current = false;
        setShowEditForm(true);
      }
    }
  }, [refreshPropertyQuietly]);

  const handleRegistryResultApplied = useCallback(() => {
    setAttachmentsRefreshToken((n) => n + 1);
    return refreshPropertyQuietly();
  }, [refreshPropertyQuietly]);

  useEffect(() => {
    fetchProperty();
  }, [fetchProperty]);

  // id 変化時に品質警告をリセットする（再取得は fetchProperty 内の loadQualityIssues 呼び出しが行う）。
  // このエフェクトは reset のみ: fetchProperty も同じ id 変化で走るため二重 fetch しない。
  useEffect(() => {
    setQualityIssues([]);
    // 別の物件へ移ったら、前の物件の棟の知らせも消す。
    setBuildingNotice(null);
    // 前の物件の編集の小窓も引き継がない(戻る/進むで同じ画面が使い回されたとき)。
    setShowEditForm(false);
    setEditDraftReopenPending(false);
    // 前の物件で「物件を編集」を押して開くのを待っていたら、その開く動きも捨てる(openEditForm)。
    editOpenGenRef.current += 1;
    openingEditRef.current = false;
    // 分筆・合筆の小窓と結果の知らせも引き継がない。
    setParcelChangeOpen(false);
    setParcelChangeDone(null);
  }, [id]);

  // 編集中の鍵(仕様 6.1)。複製タブ確認(ensureUniqueScreenToken・最大300ms)は
  // 所有者カード1枚ごとにではなく、この画面が開いたとき**1回だけ**行い、結果を
  // 各所有者カードへ配る(Task 6)。カードごとに待たせると、共有名義で所有者が
  // 何名もいる物件ほど無駄な待ち時間・問い合わせが積み重なる。
  // 応答器(他のタブからの「その合言葉を使っていますか」に**この画面が開いている間
  // ずっと**答える)+複製タブ確認の一生は useEditScreenToken hook が持つ
  // (外部レビュー@codex P1 round2で hook へ括り出した。中身・順序は不変)。
  const { tokenReady: ownerLockTokenReady } = useEditScreenToken();

  // 見ている側(仕様 6.3・Task 9)。物件+所有者すべての状態を1つの周期(30秒)で
  // まとめて問い合わせ、帯・disabledの判断はrowをそのまま見て決める(判断は
  // isEditLockHeldByOther/EditLockHolderBannerに任せる。ここでは配線だけ)。
  // ⚠依存は`property`(オブジェクト参照)そのものにする。タブ切替・保存中フラグ等の
  //   無関係な再描画では`property`自体は差し替わらない(fetchProperty/
  //   refreshPropertyQuietlyが取り直したときだけ新しい参照になる)ため、
  //   無関係な再描画のたびに新しい配列参照を作って直前のpollをstaleにしてしまう
  //   ことがない。
  const editLockStatusResources = useMemo<EditLockStatusResource[]>(() => {
    if (!property) return [];
    return [
      { resourceType: "property", resourceId: property.id },
      ...property.propertyOwners.map((po) => ({ resourceType: "owner" as const, resourceId: po.ownerId })),
    ];
  }, [property]);
  // ⚠複製タブ確認(`ownerLockTokenReady`・最大300ms)が済むまで**問い合わせない**
  //   (外部レビュー@codex P2・round3)。写し取ったままの合言葉で状態を引くと、
  //   元のタブが持っている鍵が `mine` に見えてしまい、帯が出ないまま編集ボタン・
  //   案件ステータス/紹介経路のプルダウン・地番保存が**有効のまま最大30秒**残る
  //   (合言葉が入れ替わっても `resources` は変わらないので取り直しも起きない)。
  //   300ms 待って正しい行を出すほうが、30秒まちがった行を見せるより良い。
  const editLockStatus = useEditLockStatus(editLockStatusResources, {
    enabled: property !== null && ownerLockTokenReady,
  });

  // F12 展開(19-A 第3実装): permissions / capabilities は ScreenProtectionProvider
  //（dashboard 全体を覆う）が mount 時に 1 回取得して context 配布するため、本ページ独自の
  // /api/me/permissions fetch は撤去し、provider 配布値（permissions / capabilities）から
  // 8 つの権限/capability 状態を導出する（properties 一覧 F12-2・field-survey-map・
  // admin owner 詳細 19-A と同方針・同一エンドポイントの重複 fetch 撤去）。
  // fail-safe: 未取得・取得失敗（permissions=null / capabilities=null）・取得中・進入時
  // refresh 中は「権限なし・機能なし」へ倒す（制限的 collapse = [] / false）。本ページの
  // 8 状態は全て boolean ゲート（編集ボタン/入力欄/閲覧/自動取得ボタンの表示・disabled）で
  // あり、field-survey の tristate null（API 403 委譲）とは異なる properties 一覧型の collapse。
  const {
    permissions: mePermissions,
    capabilities: meCapabilities,
    permissionsLoading,
    refetchPermissions,
  } = useScreenProtection();

  // 進入時 refresh（properties 一覧・field-survey-map・admin owner 詳細と同方針）: App Router の
  // layout は client navigation で保持されるため、provider の mount 時 1 回 fetch だけでは
  // dashboard 滞在中の権限付与・剥奪に追従できない。進入（mount）あたり最大 1 回だけ
  // refetchPermissions() を呼び、旧 page-local fetch が持っていた鮮度を復元する。
  // - 取得進行中（permissionsLoading）は呼ばない＝初回 fetch と重複させない。
  // - mount 時進行中だった取得が成功した場合はそのデータが最新なので追加 fetch しない。
  // - mount 時取得完了済み（stale 可能性）/ 進行中だった取得の失敗（復旧）は 1 回再取得。
  // - ref ガード＋provider 側 in-flight dedupe の二重防御で多重 fetch・無限リトライなし。
  const permissionsRefreshRequestedRef = useRef(false);
  const permissionsLoadingAtMountRef = useRef<boolean | null>(null);
  if (permissionsLoadingAtMountRef.current === null) {
    permissionsLoadingAtMountRef.current = permissionsLoading;
  }
  // 進入時 refresh 完了まで stale な権限・capability で編集/閲覧/自動取得 UI を出さない。
  // mount 時点で取得完了済み（= この後 refresh が走る）なら最初の描画から pending=true で開始。
  const [permissionsRefreshPending, setPermissionsRefreshPending] = useState(
    () => !permissionsLoading,
  );
  useEffect(() => {
    if (permissionsRefreshRequestedRef.current) return;
    if (permissionsLoading) return;
    if (permissionsLoadingAtMountRef.current === true && mePermissions !== null) {
      permissionsRefreshRequestedRef.current = true;
      return;
    }
    permissionsRefreshRequestedRef.current = true;
    setPermissionsRefreshPending(true);
    refetchPermissions().finally(() => {
      setPermissionsRefreshPending(false);
    });
  }, [permissionsLoading, mePermissions, refetchPermissions]);

  // effectivePermissions / effectiveCapabilities による導出（純関数・context 値の派生）。
  // 進入時 refresh 中（pending）・provider 取得中（loading）は [] / false に倒す＝refresh
  // 完了後の最新値からのみ権限/capability 由来の UI を出す（stale 権限表示防止・fail-safe）。
  // 判定ロジック（granted / full|edit / 複合 owner:write && owner_note）は従来どおり（緩めない）。
  const {
    canWriteProperty,
    canSendInquiryMaterial,
    canCreateDeal,
    canDeleteProperty,
    canWriteOwner,
    canImportWrite,
    canWriteOwnerName,
    canWriteOwnerAddress,
    canReadOwner,
    canRemoveOwnerLink,
    canCreateOwnerMemo,
    corporateLookupConfigured,
    canAutoFetchRegistry,
    registryLocationSearchConfigured,
    registryRecoverConfigured,
    registryPurchaseConfigured,
    ownerEditableFields,
  } = useMemo(() => {
    const effectivePermissions =
      permissionsRefreshPending || permissionsLoading
        ? []
        : (mePermissions ?? []);
    const collapseCapabilities = permissionsRefreshPending || permissionsLoading;
    const corporateLookupConfigured = collapseCapabilities
      ? false
      : meCapabilities?.corporateLookup === true;
    // ⚠謄本の取得の入口は「所在で謄本を検索」だけ（2026-08-15 に自動取得ボタンを撤去）。
    //   registryAutoFetch capability はここでは読まない（読み手が居ない派生値を置かない）。
    const registryLocationSearchConfigured = collapseCapabilities
      ? false
      : meCapabilities?.registryLocationSearch === true;
    // 【回収】購入済みの取り込みは**所在検索に依存しない**(@codex #394 R16 P2)。
    //   provider は資格情報だけで解決し、回収の口も持つ。所在検索の校正が外れて
    //   いても、買った書類は取り込めなければならない(期限があるため)。
    const registryRecoverConfigured = collapseCapabilities
      ? false
      : meCapabilities?.registryAutoFetch === true;
    // 段階②(2026-08-01): 有料取得はさらに厳しく、専用オプトイン
    // (REGISTRY_FETCH_PURCHASE_ENABLED)込みの capability(@codex #345 P1)。
    const registryPurchaseConfigured = collapseCapabilities
      ? false
      : meCapabilities?.registryPurchase === true;
    const canAutoFetchRegistry = effectivePermissions.some(
      (p) => p.resource === "registry" && p.action === "auto_fetch" && p.granted,
    );
    const canWriteProperty = effectivePermissions.some(
      (p) => p.resource === "property" && p.action === "write" && p.granted,
    );
    // 削除は DELETE /api/properties/[id] が property:delete を要求する（write では通らない）。
    const canDeleteProperty = effectivePermissions.some(
      (p) => p.resource === "property" && p.action === "delete" && p.granted,
    );
    const canWriteOwner = effectivePermissions.some(
      (p) => p.resource === "owner" && p.action === "write" && p.granted,
    );
    const canReadOwner = effectivePermissions.some(
      (p) => p.resource === "owner" && p.action === "read" && p.granted,
    );
    // 「謄本から所有者を反映」は server 側で import:write を必須にしている。
    // owner:write と import:write は別々に設定できるため、ここで同じ条件に
    // そろえないと「押せるのに必ず403」のボタンが出る。
    const canImportWrite = effectivePermissions.some(
      (p) => p.resource === "import" && p.action === "write" && p.granted,
    );
    const hasFullPerm = (resource: string) =>
      effectivePermissions.some(
        (p) => p.resource === resource && p.action === "full" && p.granted,
      );
    const hasEditPerm = (resource: string) =>
      effectivePermissions.some(
        (p) => p.resource === resource && p.action === "edit" && p.granted,
      );
    // 「謄本から所有者を反映」は氏名(必ず)と住所(載っていれば)を書く。server は
    // 書く項目ごとの権限(owner_name / owner_address の full/edit)を確かめて 403 にする。
    // 氏名はボタンの出し分けに入れる(下見して確認まで進めるのに必ず 403、を避ける)。
    // ⚠住所はボタンで一律に閉じない。server は住所のある所有者にだけ求めるので、
    //   住所の無い謄本は氏名の権限だけで反映できる。住所の権限は部品に渡し、
    //   下見の結果に住所があるときだけ止める。
    const canWriteOwnerName = hasFullPerm("owner_name") || hasEditPerm("owner_name");
    const canWriteOwnerAddress =
      hasFullPerm("owner_address") || hasEditPerm("owner_address");
    const ownerEditableFields: OwnerEditableFields = {
      name: hasFullPerm("owner_name"),
      nameKana: hasFullPerm("owner_name_kana"),
      phone: hasFullPerm("owner_phone"),
      zip: hasFullPerm("owner_zip"),
      address: hasFullPerm("owner_address"),
      email: hasFullPerm("owner_email"),
      corporateNumber:
        hasFullPerm("owner_corporate_number") ||
        hasEditPerm("owner_corporate_number"),
    };
    // OwnerMemo 作成可否: owner:write かつ owner_note の full/edit を要求（API 側の
    // canCreateOwnerMemo と整合）。複合述語ゆえ verbatim 維持（緩めない）。
    const canCreateOwnerMemo =
      canWriteOwner && (hasFullPerm("owner_note") || hasEditPerm("owner_note"));
    // 「この物件から外す」= **管理者だけ**(発注者判断 2026-08-21:
    // 「削除と付け替えは別のボタンにしてほしい。事務担当は付け替えだけに」)。
    // ⚠このリポに role 判定は無く、既存の管理者向け route が
    // `user_management:read` を代理鍵にしている。server 側
    // (DELETE /api/properties/[id]/owners/[ownerId]) と**同じ条件**にする
    // ——ここだけ緩いと「ボタンは出るのに 403」になる。
    // ⚠**server (DELETE .../owners/[ownerId]) と同じ3条件**にする
    // (@codex #400 R1 P1)。片方だけ緩いと「ボタンは出るのに 403」になる。
    // 物件の編集権限も要るのは、付け替え(mislink)が要求しているため——
    // 紐付けを**壊す側だけ緩い**のは筋が通らない。
    const canRemoveOwnerLink =
      canWriteOwner &&
      canWriteProperty &&
      effectivePermissions.some(
        (p) =>
          p.resource === "user_management" && p.action === "read" && p.granted,
      );
    // 反響タブの「資料を送る」(資料請求への資料送付)。送信 API も agent_inquiry:write を要求する=見た目のため。
    const canSendInquiryMaterial = effectivePermissions.some(
      (p) => p.resource === "agent_inquiry" && p.action === "write" && p.granted,
    );
    // 「この物件で取引を作成」。作成 API も deal:write(+物件を見られること)を要求する=見た目のため。
    const canCreateDeal = effectivePermissions.some(
      (p) => p.resource === "deal" && p.action === "write" && p.granted,
    );
    return {
      canWriteProperty,
      canSendInquiryMaterial,
      canCreateDeal,
      canDeleteProperty,
      canWriteOwner,
      canReadOwner,
      canImportWrite,
    canWriteOwnerName,
    canWriteOwnerAddress,
      canRemoveOwnerLink,
      canCreateOwnerMemo,
      corporateLookupConfigured,
      canAutoFetchRegistry,
      registryLocationSearchConfigured,
      registryRecoverConfigured,
      registryPurchaseConfigured,
      ownerEditableFields,
    };
  }, [permissionsRefreshPending, permissionsLoading, mePermissions, meCapabilities]);

  // 編集の途中の控えで小窓を開き直すのは、物件の書き込み権限を確かめてから(@codex P2)。
  // 権限が無ければ開かない(控えは残す=権限が戻れば次に来たとき開く)。
  if (editDraftReopenPending && canWriteProperty) {
    setEditDraftReopenPending(false);
    setShowEditForm(true);
  }

  // 画面すっきり化 第3回(発注者決定 2026-10-16): 状態を変える操作の実行は1か所に置き、
  // ActionBar と「その他 ▾」の両方から使う(結果の文言は ActionBar の下に出る)。
  // M13: DM判断の3つのボタンは先に画面へ反映し、保存できたら「読み込み中」にせずに読み直す。
  const propertyAction = usePropertyAction(id, fetchProperty, refreshPropertyQuietly);
  const { data: session } = useSession();
  const myUserId = session?.user?.id ?? null;
  // 「所在で謄本を検索」は「その他 ▾」から開く。start=開いた直後(確認から始める)/open=開いたまま。
  const [registrySearch, setRegistrySearch] = useState<"closed" | "start" | "open">("closed");
  const consumeRegistryAutoStart = useCallback(() => setRegistrySearch("open"), []);
  // 分筆・合筆の記録(2026-11-06 3回目の2つ目)。「その他 ▾」から開く。
  const [parcelChangeOpen, setParcelChangeOpen] = useState(false);
  const [parcelChangeDone, setParcelChangeDone] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="mx-auto max-w-5xl px-4">
        <SkeletonRows rows={10} label="物件を読み込み中" />
      </div>
    );
  }

  if (error || !property) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-center dark:border-red-800 dark:bg-red-950/40">
        <p className="text-sm text-red-700 dark:text-red-300">
          {error ?? "物件が見つかりません"}
        </p>
        <BackLink href="/properties" to="物件一覧" className="mt-3" />
      </div>
    );
  }

  // 販売図面テンプレの対応種別（土地/区分マンション/戸建/一棟）。対応外は null。
  const salesSheetKind = salesSheetTemplateKindFor(property.propertyType);

  // 見ている側(仕様 6.3・Task 9)。この物件の行が held_by_other/
  // held_by_self_other_screen なら、編集ボタン・案件ステータス・導入ルート・
  // 所在検索の地番保存を止める(6.3の表)。`lockId`は管理者にだけ届く
  // (窓口の権限境界そのもの)ので、その有無で「鍵を外す」の表示可否を決める。
  const propertyEditLockRow = editLockStatus.byKey("property", property.id);
  const propertyEditLockHeld = isEditLockHeldByOther(propertyEditLockRow);
  // ⚠(外部レビュー@codex P1 round6) 鍵を持たずに保存する入口(案件ステータス・導入ルート・
  //   地番保存)は、複製タブ確認(最大300ms)が済むまでも止める。その間は状態の周期を
  //   止めている(P2 round3)ので行が空=`propertyEditLockHeld` は false になり、押せると
  //   写し取った合言葉のまま送られて元のタブの鍵が「同じ画面」として素通りする。
  //   帯・編集ボタンは `propertyEditLockHeld` のまま(編集ウィンドウは自分で確認を待つ)。
  const propertyNoLockWritesBlocked = propertyEditLockHeld || !ownerLockTokenReady;
  const propertyEditLockIsAdmin = propertyEditLockRow?.lockId !== undefined;

  // 「その他 ▾」の中身(画面すっきり化 第3回)。出す条件は表に置いていたときと同じ。
  const moreMenuItems: MenuItem[] = [
    ...(canCreateDeal
      ? [{ key: "new-deal", label: "この物件で取引を作成", icon: Handshake, href: newDealHref(property.id, property.businessType) }]
      : []),
    // DM 送付履歴ページは property:read + owner:read + record-scope を要するため canReadOwner で出し分ける(403 の行き止まりを避ける)。
    ...(canReadOwner
      ? [{ key: "dm-logs", label: "DM送付履歴", icon: Mail, href: `/properties/${property.id}/dm-logs`, title: "この物件の DM 送付履歴" }]
      : []),
    // 謄本の所在検索は registry:auto_fetch のある人だけ(部品の中でも同じ条件で出し分けている)。
    ...(canAutoFetchRegistry
      ? [{ key: "registry-search", label: "所在で謄本を検索", icon: MapPinned, onSelect: () => setRegistrySearch((s) => (s === "closed" ? "start" : s)) }]
      : []),
    // 足した土地・建物を別の物件にする。物件を書ける人・区分以外・足した行がある物件だけ(編集中の人がいれば小窓の中で止める)。
    ...(canWriteProperty && !supportsUnitFields(property.propertyType) && readExtraParcels(property.extraParcels).length > 0
      ? [{ key: "parcel-detach", label: "土地・建物を別の物件にする", icon: SquareArrowOutUpRight, onSelect: () => { setParcelDetached(null); setParcelDetachFor(property.id); } }]
      : []),
    // 済んでいる操作は出さない。サーバーは property:write を要るので、書けない人には出さない。
    ...(canWriteProperty && property.registryStatus !== "obtained"
      ? [{
          key: "registry-obtained",
          label: "登記取得済にする",
          icon: FileCheck,
          busy: propertyAction.loading === "mark_registry_obtained",
          disabled: propertyAction.loading !== null,
          onSelect: () => void propertyAction.run("mark_registry_obtained"),
        }]
      : []),
    // 分筆・合筆は土地だけ(区分マンションは対象外)。物件を書ける人だけ。⚠編集中の人がいれば押せない(サーバーも 409)。
    ...(canWriteProperty && !supportsUnitFields(property.propertyType) && landChoices({ lotNumber: property.lotNumber, extraParcels: property.extraParcels }).length > 0
      ? [{
          key: "parcel-change",
          label: "分筆・合筆を記録",
          icon: Split,
          disabled: propertyNoLockWritesBlocked,
          title: propertyNoLockWritesBlocked ? "ほかの人が編集中です" : "登記で分筆・合筆をしたあとに地番を書き換える",
          onSelect: () => { setParcelChangeDone(null); setParcelChangeOpen(true); },
        }]
      : []),
    // 削除は DELETE /api/properties/[id] が property:delete を要求する。
    ...(canDeleteProperty
      ? [{ key: "delete", label: "物件を削除", icon: Trash2, danger: true, busy: deleting, onSelect: () => void handleDelete(), title: "この物件を削除" }]
      : []),
  ];


  return (
    <div data-pii-protected data-pii-surface="property">
      {/* Header */}
      {/* 画面の動きの改善 P2(M27): 住所と右端の操作を上に残す(狭い画面では残さない)。 */}
      <StickyTop className="-mt-2 mb-4 pb-2 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Link
            href="/properties"
            className="flex shrink-0 items-center gap-1 whitespace-nowrap text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <ArrowLeft className="h-4 w-4" />
            物件一覧
          </Link>
          <span className="text-gray-300 dark:text-gray-600">/</span>
          <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100">
            {displayHalfWidth(property.address)}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {salesSheetKind && (
            <SalesSheetCreateButton
              propertyId={property.id}
              canWrite={canWriteProperty}
              kind={salesSheetKind}
              // [F3 Task5] この画面は既に GET /api/properties/[id] 済み（property state）
              // なので、version/棟情報をそのまま渡す（ダイアログの二重フェッチを避ける）。
              property={{
                version: property.version,
                buildingName: property.building?.name ?? "",
                buildingUnitCount: property.building?._count.properties ?? 0,
                buildingVersion: property.building?.version ?? null,
                buildingId: property.building?.id ?? null,
              }}
            />
          )}
          <Button variant="secondary"
            onClick={() => void openEditForm()}
            disabled={propertyEditLockHeld}
            aria-label="物件を編集"
            title={propertyEditLockHeld ? editLockUnavailableTitle(propertyEditLockRow) : "物件情報を編集"}
            className="whitespace-nowrap"
          >
            <Edit className="h-4 w-4" />
            物件を編集
          </Button>
          {/* 画面すっきり化 第3回(発注者決定 2026-10-16): たまに使う操作は「その他 ▾」へ。
              機能は消さず置き場所だけ変える。出せる項目が無い人にはボタンごと出ない。 */}
          <MenuButton
            label="その他"
            icon={MoreHorizontal}
            items={moreMenuItems}
          />
        </div>
      </div>
      </StickyTop>

      {parcelDetachFor === property.id && (
        <ParcelDetachDialog
          propertyId={property.id}
          version={property.version}
          extraParcels={property.extraParcels}
          blocked={propertyNoLockWritesBlocked}
          onClose={() => setParcelDetachFor(null)}
          onDone={(r) => { setParcelDetachFor(null); setParcelDetached({ ...r, sourceId: property.id }); void fetchProperty(); }}
        />
      )}
      {parcelDetached?.sourceId === property.id && (
        <p className="mb-4 rounded-md border border-green-300 bg-green-50 px-4 py-2 text-sm text-green-800 dark:border-green-800 dark:bg-green-950/40 dark:text-green-300" role="status">
          {parcelDetached.message}{" "}
          <Link href={`/properties/${parcelDetached.newPropertyId}`} className="text-indigo-700 underline dark:text-indigo-400">新しい物件を開く</Link>
        </p>
      )}

      {/* 見ている側の帯(仕様 6.3)。物件が他の人(または自分の別画面)の鍵なら
          上部に出す。管理者には「鍵を外す」(EditLockHolderBanner自身が
          row.lockIdの有無で出し分ける)。 */}
      {propertyEditLockHeld && propertyEditLockRow && (
        <div className="mb-4">
          <EditLockHolderBanner
            row={propertyEditLockRow}
            isAdmin={propertyEditLockIsAdmin}
            onReleased={editLockStatus.refresh}
          />
        </div>
      )}

      {/* お客様向け資料「査定のご報告」(2026-11-10・権限が無い/資料が無ければ非表示) */}
      <AppraisalDeckCard propertyId={property.id} />

      {/* 保存済み販売図面の一覧（再オープン導線・対応種別のみ・保存図面が無ければ非表示） */}
      {salesSheetKind && <SalesSheetList propertyId={property.id} />}

      {/* Action bar */}
      <ActionBar
        dmStatus={property.dmStatus}
        hasOwners={property.propertyOwners.length > 0}
        // ⚠自分が誰か分からないうち(セッション読み込み中)は「担当にする」を出しておく。
        assignedToMe={myUserId !== null && property.assignedTo === myUserId}
        action={propertyAction}
      />

      {/* ⚠「謄本を自動取得」(不動産番号で引く導線)は 2026-08-15 に撤去した。番号取得は
          実サイトへ未配線・本番の不動産番号は0件・発注者判断で今後も入れない運用のため、
          押しても必ず失敗する導線だった。取得の入口は下の「所在で謄本を検索」に一本化。 */}

      {/* 謄本 所在検索（PR-2b-3・番号無し物件を所在で検索→候補選択→取得。所在検索対応 provider のときのみ有効） */}
      {registrySearch !== "closed" && (
      <RegistryLocationSearchButton
        propertyId={property.id}
        canAutoFetch={canAutoFetchRegistry}
        providerConfigured={registryLocationSearchConfigured}
        purchaseEnabled={registryPurchaseConfigured}
        recoverConfigured={registryRecoverConfigured}
        propertyAddress={property.address}
        // 候補なしの回収で「土地/建物」どちらを取り込むか選ばせるために渡す
        // (両方登録されている物件は放っておくと家屋番号が優先される)。
        propertyLotNumber={property.lotNumber}
        propertyBuildingNumber={property.buildingNumber}
        // ほかの土地・建物を選んで取れる(2026-11-06)。区分マンションは足した行を使わない。
        propertyExtraParcels={supportsUnitFields(property.propertyType) ? undefined : property.extraParcels}
        // ⚠地番の保存に要る。保存後は fetchProperty で取り直す
        //   （同じ画面で2回保存すると2回目が必ず 409 になるため）。
        propertyVersion={property.version}
        canWriteProperty={canWriteProperty}
        // ⚠土地だと分かっている種別以外は建物の道も見せる（@codex #373 R10 P2）。
        //   駐車場・その他・不明は土地とも建物とも決まっていない。
        offerBuildingPath={!isLandPropertyType(property.propertyType)}
        onPropertyRefresh={fetchProperty}
        onRegistryResultApplied={handleRegistryResultApplied}
        // 見ている側(仕様 6.3・Task 9)。物件が他の人の鍵なら、地番ポップアップの
        // 「保存して確認へ」だけを止める(検索・ログイン導線は止めない)。
        editLockHeld={propertyNoLockWritesBlocked}
        autoStart={registrySearch === "start"}
        onAutoStartConsumed={consumeRegistryAutoStart}
        onClose={() => setRegistrySearch("closed")}
      />
      )}

      {parcelChangeOpen && (
        <ParcelChangeDialog
          propertyId={property.id}
          version={property.version}
          lotNumber={property.lotNumber}
          extraParcels={property.extraParcels}
          onClose={() => setParcelChangeOpen(false)}
          onSaved={(message) => { setParcelChangeOpen(false); setParcelChangeDone(message); void fetchProperty(); }}
        />
      )}
      {parcelChangeDone && (
        <p className="mb-4 rounded-md border border-green-300 bg-green-50 px-4 py-2 text-sm text-green-800 dark:border-green-800 dark:bg-green-950/40 dark:text-green-300" role="status">
          {parcelChangeDone}
        </p>
      )}

      {/* 品質警告セクション (§8-6): 一覧から外した警告を詳細で表示。ゼロ件=非表示。 */}
      {qualityIssues.length > 0 && (
        <div className="mb-4 space-y-1.5">
          {qualityIssues.map((issue, idx) => (
            <div
              key={idx}
              className={`flex items-start gap-2 rounded-md border px-4 py-2 text-sm ${
                issue.severity === "error"
                  ? "border-red-200 bg-red-50 text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
                  : "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
              }`}
            >
              <AlertTriangle
                className={`mt-0.5 h-4 w-4 shrink-0 ${
                  issue.severity === "error"
                    ? "text-red-500 dark:text-red-400"
                    : "text-amber-500 dark:text-amber-400"
                }`}
              />
              <span>
                {issue.message}
                {issue.reviewLink ? (
                  <Link href={REGISTRY_OWNER_REVIEW_HREF} className="ml-2 text-xs underline">
                    謄本の名義の確認を開く
                  </Link>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* 棟へつないだ結果の知らせ(設計 §6.2)。閉じるまで出したまま。 */}
      <BuildingLinkNotice outcome={buildingNotice} onClose={() => setBuildingNotice(null)} />

      {/* Tabs */}
      {/* 選んだタブの中身だけを作る=今までどおり */}
      <Tabs tabs={tabItems} active={activeTab} onChange={setActiveTab} idBase="property-detail" scroll className="mb-4" />

      {/* Tab content */}
      <div {...tabPanelProps("property-detail", activeTab)} className="rounded-lg border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-gray-900">
        {activeTab === "basic" && (
          <div ref={basicFlashRef}>
          <BasicTab
            property={property}
            onRefresh={fetchProperty}
            onRefreshQuietly={() => void refreshPropertyQuietly()}
            canWrite={canWriteProperty}
            onOpenAttachments={() => setActiveTab("attachments")}
            editLockHeld={propertyNoLockWritesBlocked}
            canCreateDeal={canCreateDeal}
            dmStatus={shownDmStatus(property.dmStatus, propertyAction.optimisticDm)}
          />
          </div>
        )}
        {activeTab === "owner" && (
          <OwnerTab
            owners={property.propertyOwners}
            propertyId={property.id}
            registryOwnerAttachmentCount={
              (property.registryAttachmentCounts?.owner ?? 0) + (property.registryAttachmentCounts?.all ?? 0)
            }
            canApplyRegistryOwners={canImportWrite && canWriteOwnerName}
            canWriteOwnerAddress={canWriteOwnerAddress}
            canRead={canReadOwner}
            canWrite={canWriteOwner}
            canRemoveOwnerLink={canRemoveOwnerLink}
            editableFields={ownerEditableFields}
            canCreateMemo={canCreateOwnerMemo}
            corporateLookupConfigured={corporateLookupConfigured}
            onRefresh={fetchProperty}
            onRefreshQuietly={refreshPropertyQuietly}
            editLockTokenReady={ownerLockTokenReady}
            editLockStatusByKey={editLockStatus.byKey}
            onEditLockReleased={editLockStatus.refresh}
          />
        )}
        {activeTab === "photos" && (
          <PhotoTab
            propertyId={property.id}
            propertyType={property.propertyType}
            building={
              property.building
                ? { id: property.building.id, name: property.building.name }
                : null
            }
            onEditProperty={
              propertyEditLockHeld ? undefined : () => void openEditForm()
            }
          />
        )}
        {activeTab === "rooms" && (
          <RoomsTab propertyId={property.id} canWrite={canWriteProperty} />
        )}
        {activeTab === "investigation" && (
          <InvestigationTab propertyId={property.id} onFetched={refreshPropertyQuietly} />
        )}
        {activeTab === "actions" && (
          <NextActionTab propertyId={property.id} />
        )}
        {/* 業者からの反響(設計 2026-09-28 §2.3)。広告の可否を変えられるのは物件の編集権限がある人だけ。 */}
        {activeTab === "inquiries" && (
          <AgentInquiryTab key={property.id} propertyId={property.id} canWrite={canWriteProperty} canSendMaterial={canSendInquiryMaterial} keyBoxLocation={property.keyBoxLocation} keyBoxCode={property.keyBoxCode} />
        )}
        {activeTab === "comments" && (
          <CommentTab propertyId={property.id} />
        )}
        {activeTab === "attachments" && (
          <AttachmentTab
            propertyId={property.id}
            refreshToken={attachmentsRefreshToken}
            // 取引で分ける(買取再販の仕入/売却・2026-11-04)。取引を見る権限が無い人は null。
            deals={property.deals}
            caseStatus={property.caseStatus}
            occupancyStatus={property.occupancyStatus}
            // 謄本の増減後は「静かな再取得」で件数だけ更新する。fetchProperty は
            // loading を立てて添付タブを一旦アンマウントし、GET が一時失敗すると
            // 成功した添付操作ごとページをエラーに差し替えてしまう(@codex #429 P2)。
            onRegistryMutated={refreshPropertyQuietly}
            canApplyRegistry={canWriteProperty}
            canMoveRegistry={canWriteProperty && property.registryAttachmentCounts != null}
          />
        )}
        {activeTab === "timeline" && (
          <HistoryTimeline url={`/api/properties/${property.id}/timeline`} />
        )}

        {activeTab === "history" && (
          <HistoryTab propertyId={property.id} />
        )}
      </div>

      {/* Edit form modal */}
      {showEditForm && (
        <PropertyEditForm
          property={property}
          // 問い合わせ者の欄は、読めて(owner:read・API が値を返した)氏名を書ける人にだけ出す
          // (PATCH も同じ条件で 403)。
          canEditInquirer={canReadOwner && canWriteOwnerName && property.inquirerName !== undefined}
          onClose={() => setShowEditForm(false)}
          onSaved={(r) => {
            expectBasicFlash();
            setShowEditForm(false);
            setBuildingNotice(r?.buildingLink ?? null);
            fetchProperty();
          }}
        />
      )}
    </div>
  );
}

// ---------- Basic info tab ----------

function BasicTab({
  property,
  onRefresh,
  onRefreshQuietly,
  canWrite,
  onOpenAttachments,
  editLockHeld,
  canCreateDeal = false,
  dmStatus,
}: {
  property: ApiProperty;
  /** 画面に出す DM判断(返事を待っている間は先に見せた値・M13)。上のボタンと同じ値を出す。 */
  dmStatus: string;
  onRefresh: () => void;
  /** 画面を「読み込み中」にしない取り直し(その場で保存する欄の行き違いの知らせを消さない・2026-12-01)。 */
  onRefreshQuietly?: () => void;
  canWrite: boolean;
  onOpenAttachments: () => void;
  /** 取引を作れる(deal:write)。契約予定のときに「この物件で取引を作成」を出す(2026-10-25)。 */
  canCreateDeal?: boolean;
  /** 見ている側(仕様 6.3・Task 9)。物件が他の人の鍵なら案件ステータス・導入ルートを止める。 */
  editLockHeld: boolean;
}) {
  // 旧値 "unit" と新値 "apartment_unit" の両方を区分扱いにする
  const isUnit =
    property.propertyType === "apartment_unit" ||
    property.propertyType === "unit";
  // 現況ラベルは shared 定数 (src/lib/property-types.ts) から参照
  const OCCUPANCY_LABELS = OCCUPANCY_STATUS_LABELS;
  // 物件名から棟へ(発注者の指示 2026-10-11): つながっていれば棟の画面へのリンク、
  // つながっていない区分マンションは確認(候補から選ぶ/新しく作る)を開いてつなぐ。
  const router = useRouter();
  const nameMode = buildingNameLinkMode({
    propertyType: property.propertyType,
    buildingName: property.buildingName,
    building: property.building,
    canWrite,
    lockedByOther: editLockHeld,
  });
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkSaving, setLinkSaving] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const connectBuilding = async (choice: BuildingChoice) => {
    setLinkSaving(true);
    setLinkError(null);
    try {
      const buildingId = await runBuildingLinkPatch(property.id, property.version, choice);
      if (buildingId) {
        router.push(`/buildings/${buildingId}`);
        return;
      }
      setLinkOpen(false);
      onRefresh();
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : "棟につなげませんでした");
    } finally {
      setLinkSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
      <Field label="物件ID" value={property.id} mono />
      <Field label="管理ID" value={property.importSource ?? "—"} mono />
      <Field
        label="種別"
        value={PROPERTY_TYPE_LABELS[property.propertyType] ?? property.propertyType}
      />
      <BusinessTypeField businessType={property.businessType} deals={property.deals} />

      {/* Building link for units(物件名が空の旧データだけ。物件名があれば物件名がリンクになる) */}
      {isUnit && property.building && !property.buildingName && (
        <div className="md:col-span-2">
          <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
            所属マンション
          </dt>
          <dd>
            <Link
              href={`/buildings/${property.building.id}`}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-50 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-100 transition-colors dark:bg-blue-950/40 dark:text-blue-300 dark:hover:bg-blue-900/40"
            >
              <Building2 className="h-4 w-4" />
              {property.building.name}
            </Link>
          </dd>
        </div>
      )}

      <Field label="物件住所" value={displayHalfWidth(property.address)} />
      {/* 物件名は集合住宅の種別でのみ入る (任意)。値があるときだけ出す＝
          土地や戸建の詳細に空欄が増えない。 */}
      {property.buildingName && nameMode === "text" && (
        <Field label="物件名" value={property.buildingName} />
      )}
      {property.buildingName && nameMode !== "text" && (
        <div>
          <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
            物件名
          </dt>
          <dd className="text-sm">
            {nameMode === "link" && property.building ? (
              <Link
                href={`/buildings/${property.building.id}`}
                data-testid="building-name-link"
                className="inline-flex items-center gap-1 font-medium text-blue-600 underline hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
              >
                <Building2 className="h-4 w-4" />
                {property.buildingName}
              </Link>
            ) : (
              // data-ui=raw: 値の欄の下線リンク(隣の Link と同じ見た目・余白を足すと値がずれる)
              <button
                type="button"
                data-ui="raw"
                data-testid="building-name-connect"
                onClick={() => {
                  setLinkError(null);
                  setLinkOpen(true);
                }}
                className="inline-flex items-center gap-1 font-medium text-blue-600 underline hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
                title="棟（マンション1棟）につないで、棟の画面を開きます"
              >
                <Building2 className="h-4 w-4" />
                {property.buildingName}
              </button>
            )}
          </dd>
          {nameMode === "connect" && (
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              まだ棟につながっていません。押すと棟を選んでつなげます。
            </p>
          )}
        </div>
      )}
      {linkOpen && property.buildingName && (
        <BuildingLinkDialog
          buildingName={property.buildingName}
          address={property.address}
          saving={linkSaving}
          error={linkError}
          onConfirm={(c) => void connectBuilding(c)}
          onClose={() => {
            setLinkOpen(false);
            // ⚠失敗のあとは、閉じたときに読み直す(@codex P2)。失敗の直後に読み直すと画面が
            //   読み込み中に切り替わって小窓ごと消え、理由が読めない。版番号の食い違いなども、
            //   閉じて開き直せば新しい版で送れる。
            if (linkError) onRefresh();
          }}
        />
      )}
      {/* 2筆目・2棟目があれば「ほか◯筆」と出し、下に1行ずつ並べる(無ければ今のまま・2026-11-05)。 */}
      <Field label="地番" value={displayHalfWidth(parcelNumberLabel(property.lotNumber, property.extraParcels, "land"))} />
      <Field label="家屋番号" value={displayHalfWidth(parcelNumberLabel(property.buildingNumber, property.extraParcels, "building"))} />
      {readExtraParcels(property.extraParcels).length > 0 && (
        <Field label="ほかの土地・建物" value={displayHalfWidth(extraParcelsText(property.extraParcels))} multiline />
      )}
      {/* 不動産番号は「今後も作らない」運用(本番は0件)。空なら行ごと出さない(実機確認 2026-10-22)。 */}
      {property.realEstateNumber && (
        <Field label="不動産番号" value={property.realEstateNumber} mono />
      )}

      {/* Unit-specific fields */}
      {isUnit && (
        <>
          <Field label="部屋番号" value={property.roomNo} />
          <Field label="階" value={property.floorNo != null ? `${property.floorNo}F` : null} />
          {/* 専有面積は2つ(2026-10-24)。壁芯=パンフレット・登記簿=内法(ほぼ必ず数％ずれる)。 */}
          <Field
            label="専有面積（壁芯・パンフレット）"
            value={property.exclusiveArea != null ? `${Number(property.exclusiveArea).toFixed(2)}m²` : null}
          />
          <Field
            label="専有面積（登記簿）"
            value={property.exclusiveAreaRegistry != null ? `${Number(property.exclusiveAreaRegistry).toFixed(2)}m²` : null}
          />
          <Field
            label="バルコニー面積"
            value={property.balconyArea != null ? `${Number(property.balconyArea).toFixed(2)}m²` : null}
          />
          <Field label="間取り" value={property.layoutType} />
          <Field label="向き" value={property.orientation} />
          <Field
            label="管理費"
            value={property.managementFee != null ? `${property.managementFee.toLocaleString()}円/月` : null}
          />
          <Field
            label="修繕積立金"
            value={property.repairReserveFee != null ? `${property.repairReserveFee.toLocaleString()}円/月` : null}
          />
          <Field
            label="入居状況"
            value={property.occupancyStatus ? OCCUPANCY_LABELS[property.occupancyStatus] ?? property.occupancyStatus : null}
          />
          <Field label="持分メモ" value={property.ownershipShareNote} />
          {/* 棟の項目(構造・階数・総戸数・築年月)。棟につながっていれば棟の値、棟の欄が空ならこの物件の欄の値
              (unit-building-facts.ts・2026-11-15)。前は棟につながった区分では出していなかった。 */}
          {(() => {
            const facts = unitBuildingFacts(property, property.building);
            return (
              <>
                <Field label="構造" value={facts.structureType} />
                <Field label="地上階" value={facts.totalFloors != null ? `${facts.totalFloors}階` : null} />
                <Field label="地下階" value={facts.basementFloors != null ? `${facts.basementFloors}階` : null} />
                <Field label="総戸数" value={facts.totalUnits != null ? `${facts.totalUnits}戸` : null} />
                <Field label="築年月" value={formatBuiltYearMonth(facts.builtYear, facts.builtMonth) || null} />
              </>
            );
          })()}
        </>
      )}

      {/* 戸建・土地・一棟の土地面積・建物面積(従業員の指摘⑧ 2026-10-25)。
          値は販売用の欄に入っていたが、基本情報に出ていなかった。出す欄は編集画面の「販売」区分と同じ規則。 */}
      {landBuildingAreaRows(property).map((row) => (
        <Field key={row.label} label={row.label} value={row.value} />
      ))}
      {/* 土地の現況(更地・古屋あり・賃貸中・不明・2026-11-11)。区分マンションは上の「入居状況」で出す。 */}
      {property.propertyType === "land" && (
        <Field
          label="現況"
          value={property.occupancyStatus ? OCCUPANCY_LABELS[property.occupancyStatus] ?? property.occupancyStatus : null}
        />
      )}

      <Field
        label="登記状況"
        value={property.registryStatus}
        badgeStyle={registryBadgeStyles[property.registryStatus]}
        badgeLabel={REGISTRY_STATUS_LABELS[property.registryStatus]}
        note={registryObtainedDateLabel(property.registryStatus, property.registryObtainedAt)}
      />
      {/* 謄本(registry)添付の件数。⚠registryAttachmentCounts が null のとき
          (謄本を見る権限が無い閲覧者)は行自体を出さない。件数と種別だけを出し、
          ファイル名/所在は出さない(サーバも件数しか返さない)。「添付を見る」で
          同じ画面の添付タブへ切り替える(別ページに飛ばさない)。 */}
      {property.registryAttachmentCounts != null && (
        <RegistryCountField
          counts={property.registryAttachmentCounts}
          onOpenAttachments={onOpenAttachments}
        />
      )}
      <Field
        label="DM判断"
        value={dmStatus}
        badgeStyle={dmBadgeStyles[dmStatus]}
        badgeLabel={DM_STATUS_LABELS[dmStatus]}
      />
      <CaseStatusField
        property={property}
        onRefresh={onRefresh}
        onRefreshQuietly={onRefreshQuietly}
        canWrite={canWrite}
        editLockHeld={editLockHeld}
      />
      {/* 契約予定日・決済予定日(契約予定/契約完了/決済完了のときだけ出る・2026-10-23)。見せるだけ=取引から入る(2026-11-26)。 */}
      <CaseDatesField property={property} />
      {/* 契約予定になった物件は、ここから取引を作れる(発注者指示 2026-10-25)。
          「その他」メニューの「この物件で取引を作成」と同じ行き先。 */}
      {canCreateDeal && property.caseStatus === "contract_planned" && (
        <div className="md:col-span-2">
          <Link
            href={newDealHref(property.id, property.businessType)}
            className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 dark:focus:ring-offset-gray-900"
          >
            <Handshake className="h-4 w-4" />
            この物件で取引を作成
          </Link>
        </div>
      )}
      <IntroductionRouteField
        property={property}
        onRefresh={onRefresh}
        onRefreshQuietly={onRefreshQuietly}
        canWrite={canWrite}
        editLockHeld={editLockHeld}
      />
      {/* 一括査定の会社(導入ルートの隣・導入ルートが一括査定のときだけ選べる・2026-11-30)。 */}
      <BulkAssessmentSiteField
        property={property}
        onRefresh={onRefresh}
        onRefreshQuietly={onRefreshQuietly}
        canWrite={canWrite}
        editLockHeld={editLockHeld}
      />
      {/* 問い合わせ者(反響の申込者・2026-10-24)。owner:read が無いと行ごと出ない。 */}
      <InquirerNameField value={property.inquirerName} />
      {/* 除外申請(一括査定の物件・状態がある物件だけ開いて出す・2026-10-24)。 */}
      <LeadExclusionField
        property={property}
        onRefresh={onRefresh}
        onRefreshQuietly={onRefreshQuietly}
        canWrite={canWrite}
        editLockHeld={editLockHeld}
      />
      {/* 追客メールの様子と「追客を止める」(一括査定の物件だけ・所有者のメールを見られる人だけ・2026-11-17)。 */}
      <PropertyLeadFollowupField key={property.id} propertyId={property.id} introductionRoute={property.introductionRoute} canWrite={canWrite} />
      <DmScenarioField
        property={property}
        onRefresh={onRefresh}
        onRefreshQuietly={onRefreshQuietly}
        canWrite={canWrite}
        editLockHeld={editLockHeld}
      />
      <Field label="担当者" value={property.assignee?.name ?? null} />
      <Field label="登録者" value={property.creator?.name ?? null} />
      <Field
        label="登録日"
        value={new Date(property.createdAt).toLocaleDateString("ja-JP")}
      />
      {/* 更新日・版は保存のたびに変わる=直した欄ではないので光らせない(M10)。 */}
      <Field
        label="更新日"
        value={new Date(property.updatedAt).toLocaleDateString("ja-JP")}
        watch={false}
      />
      <Field label="バージョン" value={String(property.version)} watch={false} />
      {property.gpsLat != null && property.gpsLng != null && (
        <Field
          label="GPS座標"
          value={`${property.gpsLat}, ${property.gpsLng}`}
        />
      )}
      {/* キーボックス(2026-11-26 発注者)。反響の受付の窓・反響タブにも出す。 */}
      <Field label="キーボックスの設置場所" value={property.keyBoxLocation} />
      <Field label="キーボックスの解除番号" value={property.keyBoxCode} />
      <div className="md:col-span-2">
        <Field label="備考" value={property.note} multiline />
      </div>

      {/* Candidates */}
      <div className="md:col-span-2 mt-2">
        <dt className="mb-2 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
          候補物件
        </dt>
        <CandidateList propertyId={property.id} />
      </div>
    </div>
  );
}

// (InvestigationTab extracted to src/components/properties/investigation-tab.tsx)

// ---------- Owner tab ----------

function OwnerTab({
  owners,
  propertyId,
  registryOwnerAttachmentCount,
  canApplyRegistryOwners,
  canWriteOwnerAddress,
  canRead,
  canWrite,
  canRemoveOwnerLink,
  editableFields,
  canCreateMemo,
  corporateLookupConfigured,
  onRefresh,
  onRefreshQuietly,
  editLockTokenReady,
  editLockStatusByKey,
  onEditLockReleased,
}: {
  owners: ApiPropertyOwner[];
  propertyId: string;
  /**
   * 添付されている**所有者事項・全部事項**の謄本の件数(2026-12-31 から全部事項も数える)。
   * 0 のときは「謄本から所有者を反映」を出さない(反映元が無いため)。
   * ⚠null(謄本の閲覧権限が無い人)は呼び出し側で 0 に畳んでいる。
   */
  registryOwnerAttachmentCount: number;
  /** server 側と同じ import:write + owner_name。無い人にはボタンを出さない(押しても403のため)。 */
  canApplyRegistryOwners: boolean;
  /**
   * 所有者の住所を書く権限(owner_address の full/edit)。
   * ⚠ボタンの出し分けには使わない。server は住所のある所有者にだけ求めるので、
   *   下見の結果に住所があるときだけ確認画面で止める。
   */
  canWriteOwnerAddress: boolean;
  canRead: boolean;
  canWrite: boolean;
  /** 「この物件から外す」を出してよいか(= 管理者)。server 側と同じ条件。 */
  canRemoveOwnerLink: boolean;
  editableFields: OwnerEditableFields;
  canCreateMemo: boolean;
  corporateLookupConfigured: boolean;
  onRefresh: () => Promise<void>;
  /** 画面を「読み込み中」にしない読み直し。取り直せたら true(謄本から所有者を反映の直後に使う)。 */
  onRefreshQuietly: () => Promise<boolean>;
  /** 複製タブ確認(親=物件詳細画面で1回だけ実施)が済んだか(Task 6)。 */
  editLockTokenReady: boolean;
  /** 見ている側(仕様 6.3・Task 9)。所有者ごとの状態行を引く(親のuseEditLockStatus)。 */
  editLockStatusByKey: (resourceType: "property" | "owner", resourceId: string) => EditLockStatusRow | undefined;
  /** 管理者がカードの帯で「鍵を外す」を押した直後に呼ぶ(仕様 6.3=即座に取り直す)。 */
  onEditLockReleased: () => void;
}) {
  const [linkModalOpen, setLinkModalOpen] = useState(false);

  // owner:read がない場合、API は owner を { id } のみで返すため詳細表示・編集は不可。
  // 編集ボタンも出さない（OwnerCard 側の canEditOwner でも防御するが、ここで早期に閉じる）。
  if (!canRead) {
    return (
      <p className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
        所有者情報を閲覧する権限がありません
      </p>
    );
  }

  // 追加導線（既存紐付け / 新規作成して紐付け）は owner:write がある場合のみ。
  // owner:write が無いユーザー（field_staff 等）には導線を一切出さない（canShowAddOwner）。
  const showAdd = canShowAddOwner(canRead, canWrite);
  const isShared = owners.length > 1;

  return (
    <div className="space-y-4">
      {/* 追加導線: 0 件時も既存所有者がいる時も常設（共有名義の追加に対応） */}
      {showAdd && (
        <div className="flex justify-end gap-2">
          {/*
            謄本はあるのに所有者が空の物件を、追加の費用なしで埋めるための導線。
            ボタンは**所有者が0件のときだけ**出す(既にいる物件への二重登録を避ける。server 側も 409)。
            ⚠出し分けは部品の hasOwners で行い、部品そのものは所有者がいても置いておく
            (登録直後に所有者が出た瞬間に、成功の窓まで消さない=2026-12-24 実機確認)。
          */}
          {registryOwnerAttachmentCount > 0 &&
            canApplyRegistryOwners && (
              <RegistryOwnerApplyButton
                propertyId={propertyId}
                canWriteOwnerAddress={canWriteOwnerAddress}
                hasOwners={owners.length > 0}
                onAppliedQuietly={onRefreshQuietly}
                onApplied={onRefresh}
              />
            )}
          <Button variant="secondary" size="sm"
            onClick={() => setLinkModalOpen(true)}
            aria-label="所有者を追加（既存の所有者を紐付け / 新規作成して紐付け）"
            title="この物件に所有者を追加（既存紐付け / 新規作成）"
          >
            <UserPlus className="h-3.5 w-3.5" />
            所有者を追加
          </Button>
        </div>
      )}

      {owners.length === 0 ? (
        <div className="rounded-lg border border-dashed border-gray-300 py-10 text-center dark:border-gray-700">
          <p className="text-sm text-gray-500 dark:text-gray-400">所有者が紐付けされていません</p>
          {showAdd ? (
            <Button variant="primary"
              onClick={() => setLinkModalOpen(true)}
              aria-label="所有者を追加（既存の所有者を紐付け / 新規作成して紐付け）"
              className="mt-3"
            >
              <UserPlus className="h-4 w-4" />
              所有者を追加
            </Button>
          ) : (
            <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">
              所有者を追加するには所有者の編集権限（owner:write）が必要です。
            </p>
          )}
        </div>
      ) : (
        <>
          {isShared && (
            <p className="text-xs text-gray-500 dark:text-gray-400">
              共有名義: {owners.length} 名（メモは所有者ごと・物件単位で保持されます）
            </p>
          )}
          {owners.map((po, idx) => (
            <OwnerCard
              key={po.id}
              po={po}
              propertyId={propertyId}
              idx={idx}
              total={owners.length}
              canRead={canRead}
              canWrite={canWrite}
              canRemoveOwnerLink={canRemoveOwnerLink}
              editableFields={editableFields}
              canCreateMemo={canCreateMemo}
              corporateLookupConfigured={corporateLookupConfigured}
              onRefresh={onRefresh}
              editLockTokenReady={editLockTokenReady}
              editLockStatusRow={editLockStatusByKey("owner", po.ownerId)}
              onEditLockReleased={onEditLockReleased}
            />
          ))}
        </>
      )}

      {/* 追加モーダル（owner:write がある時のみ開ける） */}
      {showAdd && linkModalOpen && (
        <OwnerLinkModal
          propertyId={propertyId}
          existingOwnerIds={owners.map((po) => po.ownerId)}
          onClose={() => setLinkModalOpen(false)}
          onLinked={onRefresh}
        />
      )}
    </div>
  );
}

// ---------- Owner card (表示 + インライン編集) ----------

/**
 * 所有者カードの鍵取得(仕様 6.2・Task 6)。
 *
 * ⚠複製タブ確認(`ensureUniqueScreenToken`)はこの関数の外(物件詳細画面=親)で
 *   画面ごとに1回だけ済ませてある。カードはその結果(`editLockTokenReady`)を
 *   信じて、確認そのものはやり直さない(所有者が何名もいる物件でカードの数だけ
 *   300ms待たせない・Task 6の要件)。
 * ⚠(fail open・Task5と同じ判断) 取得(`acquire`)自体は401(未ログイン)・
 *   403(担当外)・404(削除済)・500・オフライン等いつでも正当な理由で失敗しうる。
 *   サーバ(`api/owners/[id]`)は「誰かが鍵を持っている」ときだけ保存を拒む契約
 *   なので、鍵を**表示できない**こと自体は保存を止める理由にならない。この関数
 *   自体は例外を投げない(呼び出し側の `void runOwnerLockAcquire(...)` が
 *   unhandled rejection を残さない)。
 */
export async function runOwnerLockAcquire(
  acquire: () => Promise<void>,
  setLockUnavailable: (unavailable: boolean) => void,
): Promise<void> {
  try {
    await acquire();
    setLockUnavailable(false);
  } catch {
    setLockUnavailable(true);
  }
}

function OwnerCard({
  po,
  propertyId,
  idx,
  total,
  canRead,
  canWrite,
  canRemoveOwnerLink,
  editableFields,
  canCreateMemo,
  corporateLookupConfigured,
  onRefresh,
  editLockTokenReady,
  editLockStatusRow,
  onEditLockReleased,
}: {
  po: ApiPropertyOwner;
  propertyId: string;
  idx: number;
  total: number;
  canRead: boolean;
  canWrite: boolean;
  /** 「この物件から外す」を出してよいか(= 管理者)。 */
  canRemoveOwnerLink: boolean;
  editableFields: OwnerEditableFields;
  canCreateMemo: boolean;
  corporateLookupConfigured: boolean;
  onRefresh: () => Promise<void>;
  /** 複製タブ確認(親=物件詳細画面で1回だけ実施)が済んだか(Task 6)。 */
  editLockTokenReady: boolean;
  /** 見ている側(仕様 6.3・Task 9)。この所有者の状態行(親のuseEditLockStatus)。 */
  editLockStatusRow: EditLockStatusRow | undefined;
  /** 管理者がこのカードの帯で「鍵を外す」を押した直後に呼ぶ。 */
  onEditLockReleased: () => void;
}) {
  // 見ている側(仕様 6.3)。このカードの所有者が他の人(または自分の別画面)の鍵なら
  // 「所有者情報を編集」だけを止める(帯もこのカードの中にだけ出す)。
  const editLockHeld = isEditLockHeldByOther(editLockStatusRow);
  const editLockIsAdmin = editLockStatusRow?.lockId !== undefined;
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // 編集中の鍵(仕様 6.1・6.2)。⚠**所有者ごとに1つ**(resourceId=po.ownerId)。
  //   共有名義でカードが複数あっても、他の所有者の鍵の状態はこのカードに影響しない
  //   (資源IDが違えば別の鍵=Task 2/3で既に固定済みの契約、ここでは資源IDを
  //   混ぜない・カード間で使い回さないことだけを守る)。
  // ⚠`enabled` は「このカードが編集中か」(editing)かつ「複製タブ確認が済んでいるか」
  //   (editLockTokenReady・親から配られる)。確認が済むまでは意図してcontrollerを
  //   作らない(useEditLockのenabled=falseは事故ではなく仕様)。
  const lock = useEditLock({
    resourceType: "owner",
    resourceId: po.ownerId,
    enabled: editing && editLockTokenReady,
  });
  // ⚠(fail open・Task5と同じ判断) 取得(acquire)が失敗しても保存を詰まらせない。
  //   サーバは鍵が無くても保存を受け付けるため、鍵を表示できないこと自体を理由に
  //   保存ボタンを永久にdisabledのままにしてはいけない。
  const [lockUnavailable, setLockUnavailable] = useState(false);
  useEffect(() => {
    // 複製タブ確認は親で1回だけ済ませてあるので、ここでは待たない。編集を始めた
    // (editing=true)かつ確認済み(editLockTokenReady=true)になった時点で取得する。
    if (!editing || !editLockTokenReady) return;
    let alive = true;
    void runOwnerLockAcquire(
      () => lock.acquire(),
      (unavailable) => {
        if (alive) setLockUnavailable(unavailable);
      },
    );
    return () => {
      alive = false;
    };
    // lock.acquire は controller(=[editing, editLockTokenReady]で作り直す)経由の
    // 安定した呼び出しなので依存に含めない(含めると controller 生成のたびに
    // 二重に走る)。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, editLockTokenReady]);
  // 住所補完の user-edit signal（Codex P2-G）。住所 input をユーザーが直接編集した時だけ
  // true。編集開始（handleEdit）の保存値ロードや候補 apply では立てない＝開いただけで
  // provider へ住所 PII を送らない。
  const [addressEdited, setAddressEdited] = useState(false);
  // 誤紐づき修正モーダル（Phase 2-C）。owner:write 権限がない場合は出さない。
  const [mislinkOpen, setMislinkOpen] = useState(false);
  // 「この物件から外す」。⚠押し間違いが起きる場所なので、確認してから実行する。
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  // 宛先不明の解除(2026-11-13): 「この住所を宛先にする」で開いた編集のときだけ、チェックを出す。
  // 保存できたあとに解除を呼ぶ(保存に失敗したら解除しない)。
  const [viaRegistryAddress, setViaRegistryAddress] = useState(false);
  const [clearUndeliverable, setClearUndeliverable] = useState(false);
  const [undeliverableNotice, setUndeliverableNotice] = useState<string | null>(null);

  // email が API レスポンスに含まれているか（hidden の場合キーが存在しない）
  const emailReturned = "email" in po.owner;

  // 少なくとも1項目でも full 編集可能かどうか
  const hasAnyEditable =
    editableFields.name ||
    editableFields.nameKana ||
    editableFields.phone ||
    editableFields.zip ||
    editableFields.address ||
    editableFields.email ||
    editableFields.corporateNumber;

  // 編集ボタン表示条件: canEditOwner pure helper を使用。
  // owner:read がない場合は API レスポンスが { id } のみで version も undefined になるため編集不可。
  const editAllowed = canEditOwner(canRead, canWrite, hasAnyEditable, po.owner.version);

  const [form, setForm] = useState({
    name: po.owner.name ?? "",
    nameKana: po.owner.nameKana ?? "",
    phone: po.owner.phone ?? "",
    zip: po.owner.zip ?? "",
    address: po.owner.address ?? "",
    // ⚠API が返した値で初期化する。返っていない（select 漏れ）と空で初期化され、
    //   そのまま保存して登録済みの現住所を消す。
    currentAddress: po.owner.currentAddress ?? "",
    currentZip: po.owner.currentZip ?? "",
    email: po.owner.email ?? "",
    corporateNumber: po.owner.corporateNumber ?? "",
    companyRegistryNumber: po.owner.companyRegistryNumber ?? "",
  });

  /**
   * 現住所を「登記上住所」と分けて表示しているか。
   *
   * ⚠**既に現住所が入っている所有者は、最初から分けた状態で開く**。
   * 1段（登記上だけ）で開くと、フォームの現住所が空のまま保存され、
   * **登録済みの現住所を消す**。
   */
  const [addressSplit, setAddressSplit] = useState(
    (po.owner.currentAddress ?? "").trim() !== "",
  );

  /**
   * ⚠現住所を「分けて編集」できるのは、住所と郵便番号の**両方**を編集できる人だけ。
   * 現住所を書くことは郵便番号を決め直すこと（空にする場合を含む）でもあるため。
   *
   * ⚠住所しか編集できない人から**登記上の住所の編集を奪わない**。
   * 奪うと、今まで住所を直せていた担当者が何も直せなくなる（この欄は登記上と現住所を
   * 1つの入力で切り替える作りなので、欄ごと隠すと登記上も消える）。
   * その人には**分ける導線だけ出さない**。
   */
  const canSplitCurrentAddress = editableFields.address && editableFields.zip;

  // 通知 段階1(N2): 編集中に、開いた時点の値から変わった欄があるか(外れた知らせの一言だけに使う)。
  const hasUnsavedOwnerInput =
    editing &&
    (Object.keys(form) as (keyof typeof form)[]).some(
      (key) => form[key] !== ((po.owner as unknown as Record<string, unknown>)[key] ?? ""),
    );
  const splitActive = addressSplit && canSplitCurrentAddress;

  const handleEdit = () => {
    setForm({
      name: po.owner.name ?? "",
      nameKana: po.owner.nameKana ?? "",
      phone: po.owner.phone ?? "",
      zip: po.owner.zip ?? "",
      address: po.owner.address ?? "",
      // ⚠編集を開くたびに API の値で組み直す。ここを落とすと、開いて保存しただけで
      //   登録済みの現住所が消える。
      currentAddress: po.owner.currentAddress ?? "",
      currentZip: po.owner.currentZip ?? "",
      email: po.owner.email ?? "",
      corporateNumber: po.owner.corporateNumber ?? "",
      companyRegistryNumber: po.owner.companyRegistryNumber ?? "",
    });
    // ⚠開き直すたびに「分けているか」も現在値から作り直す（現住所があれば分けて開く）。
    setAddressSplit((po.owner.currentAddress ?? "").trim() !== "");
    // 保存値ロードは user-edit ではない＝signal をリセット（開いただけでは検索しない）。
    setAddressEdited(false);
    setSaveError(null);
    // ふつうの編集では、宛先不明の解除のチェックは出さない(住所を替える操作のときだけ)
    setViaRegistryAddress(false);
    setClearUndeliverable(false);
    setEditing(true);
  };

  /**
   * 「この住所を宛先にする」(登記上の記載・2026-11-12 第2回)。
   * 編集を開き、登記上の住所にその行の住所を入れる。郵便番号は空にする(所有者事項に郵便番号は
   * 載っていない=別の場所の郵便番号を残さない)。**ここでは保存しない**=人が「保存」を押して確定する
   * (保存の入口・権限・編集中の鍵・変更履歴は所有者の編集と同じ)。
   */
  const handleUseRegistryAddress = (address: string) => {
    handleEdit();
    setForm((f) => ({ ...f, address, zip: "" }));
    // 宛先不明の解除: 解除できる記録があるときは、最初からチェックを入れておく(外せる)
    setViaRegistryAddress(true);
    setClearUndeliverable((po.dmUndeliverable?.clearable ?? 0) > 0);
    setUndeliverableNotice(null);
    // ⚠住所の候補の自動の検索は起こさない(起こすのは、人が住所の欄を打ったときだけ=
    //   owner-address-lookup-integration のテストが守る決まり)。handleEdit が印を下ろしたまま。
  };

  const handleCancel = () => {
    void lock.release();
    setEditing(false);
    setSaveError(null);
    // 宛先不明の解除のチェックも戻す(取り消したら解除しない)
    setViaRegistryAddress(false);
    setClearUndeliverable(false);
    // ⚠(branch review #4) カードを閉じたら消す。消さないと、前回の取得が失敗した
    //   まま(lockUnavailable=true)再度「編集」を押したとき、新しい取得が終わる前の
    //   一瞬だけ古いfail open通知が出て保存ボタンも押せてしまう。
    setLockUnavailable(false);
  };

  /**
   * 「この物件から外す」。⚠**所有者そのものは消えない**——消えるのはこの物件との
   * 紐付け(関係・主所有者・**物件×所有者のメモ**)だけ。文面でそこを明示する
   * (「本当に削除しますか」だけだと、所有者ごと消えると誤解される)。
   * ⚠戻せない操作なので、押し間違い防止に確認を挟む。
   */
  const handleRemoveLink = async () => {
    const name = po.owner.name ?? "（氏名未登録）";
    const ok = window.confirm(
      [
        `${name} をこの物件から外します。`,
        "",
        "・所有者の情報そのものは残ります（他の物件との紐付けや履歴も残ります）",
        "・この物件でのメモ（物件ごとに持つメモ）と、主所有者などの設定は消えます",
        "",
        "外しますか？",
      ].join("\n"),
    );
    if (!ok) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      await unlinkPropertyOwner(propertyId, po.ownerId);
      await onRefresh();
    } catch (err) {
      setRemoveError(
        err instanceof Error ? err.message : "外す操作に失敗しました",
      );
    } finally {
      // ⚠onRefresh が親を差し替えてもこのカードは残り得る(共有名義)。
      // 失敗時に押せないまま固まらないよう、必ず戻す。
      setRemoving(false);
    }
  };

  const handleSave = async () => {
    // 編集ボタン非表示時の異常呼び出しガード:
    // owner:read がない・version 未返却の場合は保存不可。
    if (typeof po.owner.version !== "number") {
      setSaveError("保存に必要な情報が取得できていません。画面を再読み込みしてください。");
      return;
    }
    const version = po.owner.version;
    setSaving(true);
    setSaveError(null);
    try {
      // full 権限のある項目だけ payload に含める。masked/hidden 項目は送信しない。
      const payload = buildOwnerUpdatePayload(form, editableFields, version);
      // ⚠鍵を持っているとき(lock.lockId)だけ X-Edit-Lock が乗る(editLockHeaders経由・
      //   updateOwner側の契約)。持っていなければ合言葉だけ送る=fail openと矛盾しない。
      await updateOwner(po.ownerId, payload as Parameters<typeof updateOwner>[1], {
        lockId: lock.lockId,
      });
      void lock.release();
      setEditing(false);
      // ⚠(branch review #4) 保存できた=鍵の可否と無関係に閉じるので、次に開いたときの
      //   ためにフラグも戻しておく(handleCancelと同じ理由)。
      setLockUnavailable(false);
      // 宛先不明の解除(2026-11-13): 住所の保存が**できたあと**にだけ呼ぶ。解除に失敗しても
      // 住所の保存は済んでいるので、知らせだけ出す(保存の失敗として扱わない)。
      // ⚠実際の宛先(現住所があれば現住所)が変わったときだけ解除する(@codex P2)。変わらないのに
      //   解除すると、届かなかった同じ住所へまた送ることになる。
      if (viaRegistryAddress && clearUndeliverable && mailingAddressChanges(po.owner, form)) {
        try {
          const r = await clearOwnerDmUndeliverable(propertyId, po.ownerId);
          setUndeliverableNotice(undeliverableClearResultMessage(r));
        } catch (clearErr) {
          setUndeliverableNotice(
            `住所は保存しましたが、宛先不明の解除はできませんでした（${clearErr instanceof Error ? clearErr.message : "失敗しました"}）。`,
          );
        }
      }
      setViaRegistryAddress(false);
      setClearUndeliverable(false);
      await onRefresh();
    } catch (err) {
      // ⚠コードの写像(期限切れ・強制解除・他の人が取った 等)はTask2の純関数に任せる。
      //   ここでは apiErrorCode で読んだコードをそのまま渡すだけ(updateOwnerは
      //   apiFetch経由なのでcodeFromErrorBodyは既にtoApiErrorが内部で通している)。
      const code = apiErrorCode(err);
      lock.noteSaveError(code, null);
      const msg = err instanceof Error ? err.message : "保存に失敗しました";
      if (code === "EDIT_LOCKED") {
        // ⚠(横断レビュー I2) 段階1の窓口の423は氏名も時刻も返さない(「他の画面で
        //   編集中です」だけ)。鍵を持たない3入口とまったく同じ helper で状態窓口を
        //   1回だけ引き、届いたら「{氏名}さんが編集中です({HH:mm}〜)」へ差し替える
        //   (await しない=控えは即座に解放される)。
        // ⚠(仕上げround2) その**同じ1回**の結果で帯の氏名も直す(帯が「他の利用者さん」と
        //   言ったまま、すぐ下のエラー表示が実名を名乗る食い違いを出さない)。
        showComposedEditLockedMessage("owner", po.ownerId, msg, setSaveError, (holder) =>
          lock.noteSaveErrorHolder(holder.holderName, holder.since),
        );
        return;
      }
      setSaveError(msg.includes("CONFLICT") ? "他のユーザーが先に更新しました。画面を再読み込みしてください。" : msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-gray-900">
      {/* 見ている側の帯(仕様 6.3)。この所有者が他の人(または自分の別画面)の鍵なら
          このカードの中にだけ出す(一覧全体には広げない)。 */}
      {editLockHeld && editLockStatusRow && (
        <div className="mb-3">
          <EditLockHolderBanner
            row={editLockStatusRow}
            isAdmin={editLockIsAdmin}
            onReleased={onEditLockReleased}
          />
        </div>
      )}
      {/* 見出し: 番号 + 氏名 + バッジ */}
      <div className="mb-4 flex flex-wrap items-center gap-2 border-b border-gray-100 pb-3 dark:border-gray-800">
        <span className="text-xs font-medium text-gray-500 dark:text-gray-400">
          所有者 {idx + 1}
          {total > 1 ? ` / ${total}` : ""}
        </span>
        <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
          {po.owner.name ?? "（氏名未登録）"}
        </h3>
        {po.isPrimary && (
          <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold text-blue-700">
            主所有者
          </span>
        )}
        {po.relationship && (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium text-gray-700 dark:bg-gray-800 dark:text-gray-200">
            {po.relationship}
          </span>
        )}
        {/* 持分の札(所有者事項から読んだ持分。共有者も含めて全員に出す・2026-11-12) */}
        <RegistryShareBadge registry={po.registry} />
        {/* 編集ボタンは canEditOwner (owner:read + owner:write + 編集可能項目あり + version 取得済み) のみ表示。
            見ている側(仕様 6.3): この所有者が他の人の鍵なら押せなくする(先に取得を試みて失敗させない)。 */}
        {editAllowed && !editing && (
          <Button variant="secondary" size="sm"
            onClick={handleEdit}
            disabled={editLockHeld}
            aria-label={`所有者${idx + 1}/${total} ${po.owner.name ?? "（氏名未登録）"}の所有者情報を編集`}
            title={editLockHeld ? editLockUnavailableTitle(editLockStatusRow) : "所有者情報を編集"}
            className="ml-auto"
          >
            <Edit className="h-3 w-3" />
            所有者情報を編集
          </Button>
        )}
        {/* 付け替え: owner:write があれば事務担当でも使える。
            ⚠旧名は「誤紐づき修正」。**その名前では「外す」機能を誰も見つけられず**
            (本番の監査ログで利用 0 件)、発注者から「削除ができない」と報告された。
            名前は**やることそのもの**にする。 */}
        {canWrite && !editing && (
          // 実機確認 2026-10-22(220): 第7回の置き換え漏れ(琥珀の手書きボタン)。補助の操作=secondary。
          <Button variant="secondary" size="sm"
            onClick={() => setMislinkOpen(true)}
            title="この所有者を、別の所有者に付け替える"
            aria-label={`所有者${idx + 1}/${total} ${po.owner.name ?? "（氏名未登録）"}を別の所有者に付け替える`}
            className={editAllowed ? "" : "ml-auto"}
          >
            別の所有者に付け替える
          </Button>
        )}
        {/* 外す: **管理者だけ**(発注者判断 2026-08-21「事務担当は付け替えだけに」)。
            条件は server (DELETE /api/properties/[id]/owners/[ownerId]) と同一。 */}
        {canRemoveOwnerLink && !editing && (
          <Button variant="danger" size="sm"
            disabled={removing}
            onClick={handleRemoveLink}
            title="この所有者を、この物件から外す（所有者の情報そのものは残ります）"
            aria-label={`所有者${idx + 1}/${total} ${po.owner.name ?? "（氏名未登録）"}をこの物件から外す`}
          >
            {removing ? "外しています..." : "この物件から外す"}
          </Button>
        )}
      </div>

      {/* 登記上の記載の内訳(同じ方が住所違い・持分ごとに何行も載っているときだけ) */}
      {/* 「この住所を宛先にする」は、住所と郵便番号の両方を編集できる人にだけ・編集中でないときだけ出す
          (郵便番号を空にするので両方が要る)。押すと編集が開く=保存は所有者の編集と同じ入口。 */}
      <RegistryEntriesPanel
        registry={po.registry}
        ownerAddress={po.owner.address ?? null}
        hasCurrentAddress={(po.owner.currentAddress ?? "").trim() !== ""}
        onUseAddress={
          editAllowed && !editing && !editLockHeld && editableFields.address && editableFields.zip
            ? handleUseRegistryAddress
            : undefined
        }
      />

      {undeliverableNotice && (
        <p
          role="status"
          className="mb-3 rounded border border-green-300 bg-green-50 p-2 text-xs text-green-800 dark:border-green-800 dark:bg-green-950/40 dark:text-green-200"
        >
          {undeliverableNotice}
        </p>
      )}

      {removeError && (
        <p
          role="alert"
          className="mb-3 rounded border border-red-300 bg-red-50 p-2 text-xs text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300"
        >
          {removeError}
        </p>
      )}

      {mislinkOpen && (
        <OwnerMislinkModal
          propertyId={propertyId}
          propertyOwnerId={po.id}
          currentOwnerId={po.ownerId}
          currentOwnerLabel={po.owner.name ?? po.ownerId.slice(0, 8) + "…"}
          onClose={() => setMislinkOpen(false)}
          onExecuted={() => {
            setMislinkOpen(false);
            void onRefresh();
          }}
        />
      )}

      {editing ? (
        /* ── 編集フォーム（full 権限のある項目のみ input を表示） ── */
        <div
          className="space-y-4"
          // ⚠入力・キー・ポインタの一番外側でnoteActivityを呼ぶ(期限切れの取り直しの
          //   引き金・仕様6.2)。文字の選択・コピー自体はブロックしない(bubblingイベントを
          //   聞くだけ)。property-edit-form.tsx と同じ配線。
          onInput={() => lock.noteActivity()}
          onKeyDown={() => lock.noteActivity()}
          onPointerDown={() => lock.noteActivity()}
        >
          {/* ⚠(fail open) 鍵が取れなくても保存は通常どおり行える、という別の通知。
              lock.state は idle のまま(新しいstate kindは増やさない)なので、
              EditLockBanner とは別に出す。idle の間だけ出す(実際の鍵の帯と矛盾させない・
              shouldShowLockUnavailableNotice)。 */}
          {shouldShowLockUnavailableNotice(lockUnavailable, lock.state.kind) && (
            <div className={`${EDIT_LOCK_BAND} mb-4`}>
              編集中の表示を取得できませんでした。保存は通常どおり行えます
            </div>
          )}
          <EditLockBanner state={lock.state} warnIdle={lock.warnIdle} />
          {/* 通知 段階1(N1・N2): 別の画面を見ているときだけベル・OS の通知に出す。帯はそのまま */}
          <EditLockNotices
            state={lock.state}
            warnIdle={lock.warnIdle}
            resourceType="owner"
            resourceId={po.ownerId}
            hasUnsavedInput={hasUnsavedOwnerInput}
          />
          {/* 複数物件紐づき警告 */}
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" />
            <span>
              所有者情報の変更は、この所有者が紐付けられているすべての物件に反映されます。
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {editableFields.name && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
                  所有者名 <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    value={form.name}
                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    className="w-full rounded-md border border-gray-300 py-1.5 pl-3 pr-8 text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500"
                  />
                  {/* 発注者指摘(2026-09-26)「名前が入っていて邪魔」=打ち直すときに1回で空にできる。
                      空のまま保存しようとした場合は、これまでどおり必須の検査で止まる。 */}
                  {form.name !== "" && (
                    // data-ui=raw: 入力欄の右端に重ねた消去の×(欄の中に収める形・共通ボタンの余白が合わない)
                    <button data-ui="raw"
                      type="button"
                      aria-label="所有者名を消す"
                      title="所有者名を消す"
                      onClick={() => setForm((f) => ({ ...f, name: "" }))}
                      className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}
            {editableFields.nameKana && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
                  氏名カナ（任意）
                </label>
                <input
                  type="text"
                  value={form.nameKana}
                  onChange={(e) => setForm((f) => ({ ...f, nameKana: e.target.value }))}
                  className="w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                />
              </div>
            )}
            {editableFields.phone && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-gray-700 dark:text-gray-200">電話番号</label>
                {/* 発注者決定(2026-09-26): ハイフンありで統一。ハイフンなしで入れたら欄を離れたときに入れる
                    (携帯と固定で区切る位置が違う=市外局番の表で判定)。正しくない番号は入力どおり残す。
                    M24: 桁の知らせは欄を離れたときだけ・合えばチェック(このままでも保存できる)。 */}
                <ContactCheck
                  kind="tel"
                  value={form.phone}
                  onBlur={() => setForm((f) => ({ ...f, phone: formatPhoneJp(f.phone).value }))}
                >
                  {(check) => (
                    <input
                      type="tel"
                      value={form.phone}
                      onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                      {...check}
                      placeholder="例: 09012345678"
                      className="w-full rounded-md border border-gray-300 px-3 py-1.5 pr-8 font-mono text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                    />
                  )}
                </ContactCheck>
              </div>
            )}
            {editableFields.zip && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
                  {splitActive ? "郵便番号（現住所）" : "郵便番号"}
                </label>
                {/* M24: 7けたでなければ離れたときに知らせる(海外の番号もあるので保存は止めない)。 */}
                <ContactCheck
                  key={splitActive ? "current-zip" : "zip"}
                  kind="zip"
                  value={splitActive ? form.currentZip : form.zip}
                >
                  {(check) => (
                    <input
                      type="text"
                      value={splitActive ? form.currentZip : form.zip}
                      onChange={(e) =>
                        setForm((f) =>
                          splitActive
                            ? { ...f, currentZip: e.target.value }
                            : { ...f, zip: e.target.value },
                        )
                      }
                      {...check}
                      className="w-full rounded-md border border-gray-300 px-3 py-1.5 pr-8 font-mono text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                    />
                  )}
                </ContactCheck>
                {/* 発注者指定(2026-09-26): 「郵便番号から住所を自動入力」は郵便番号の欄のすぐ下に置く。
                    ⚠部品は1つのまま(郵便番号→住所と住所→郵便番号候補で、取消と「自動入力は再検索しない」の見張りを共有するため・@codex #447 R1)。
                    zip と address の双方が編集可能なときだけ(候補確定で zip/address をペア反映するため)。
                    ⚠分けているときは**現住所側にだけ**効かせる(登記の記載を書き換えない)。 */}
                {editableFields.zip && editableFields.address && (
                  <AddressLookupControls
                    zip={splitActive ? form.currentZip : form.zip}
                    address={splitActive ? form.currentAddress : form.address}
                    onZipChange={(z) =>
                      setForm((f) =>
                        splitActive ? { ...f, currentZip: z } : { ...f, zip: z },
                      )
                    }
                    onAddressChange={(a) =>
                      setForm((f) =>
                        splitActive
                          ? { ...f, currentAddress: a }
                          : { ...f, address: a },
                      )
                    }
                    addressEdited={addressEdited}
                    disabled={saving}
                    mode="both"
                  />
                )}
                {splitActive && (
                  <div className="space-y-1">
                    <label className="text-xs text-gray-500 dark:text-gray-400">
                      郵便番号（登記上）
                    </label>
                    <input
                      type="text"
                      value={form.zip}
                      readOnly
                      className="w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-1.5 font-mono text-sm text-gray-600 dark:border-gray-800 dark:bg-gray-900/60 dark:text-gray-400"
                    />
                  </div>
                )}
              </div>
            )}
            {editableFields.address && (
              <div className="space-y-1 md:col-span-2">
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-gray-700 dark:text-gray-200">現住所</label>
                  {canSplitCurrentAddress && !splitActive && (
                    <Button variant="secondary" size="sm"
                      // ⚠ホバーで理由を出す（発注者指定の文言）。
                      title="登記上の住所と現在の所在が違う場合はクリックしてください"
                      onClick={() => {
                        // ⚠登記上の住所と郵便番号を**ペアでコピー**して開始する。
                        // 郵便番号をコピーしないと、住所を直さずに保存した時点で
                        // 「宛先は変わっていないのに郵便番号だけ消える」状態になる。
                        setForm((f) => ({
                          ...f,
                          currentAddress: f.address,
                          currentZip: f.zip,
                        }));
                        setAddressSplit(true);
                      }}
                    >
                      ⇅ 現住所を分ける
                    </Button>
                  )}
                </div>
                <input
                  type="text"
                  value={splitActive ? form.currentAddress : form.address}
                  onChange={(e) => {
                    // ユーザーの直接編集＝user-edit signal を立てる（住所検索のトリガー）。
                    setAddressEdited(true);
                    setForm((f) =>
                      splitActive
                        ? {
                            ...f,
                            currentAddress: e.target.value,
                            // ⚠住所を編集した時点で現住所の郵便番号を空にする。
                            // 前の住所に対応した番号を残すと、宛先の解決が
                            // 「新しい住所＋古い郵便番号」というズレたペアを採用する。
                            currentZip: "",
                          }
                        : { ...f, address: e.target.value },
                    );
                  }}
                  className="w-full rounded-md border border-gray-300 px-3 py-1.5 text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                />
                {addressSplit && !canSplitCurrentAddress && (
                  <div className="space-y-1">
                    <label className="text-xs text-gray-500 dark:text-gray-400">
                      現住所（編集には郵便番号の編集権限が必要です）
                    </label>
                    <input
                      type="text"
                      value={form.currentAddress}
                      readOnly
                      className="w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-1.5 text-sm text-gray-600 dark:border-gray-800 dark:bg-gray-900/60 dark:text-gray-400"
                    />
                  </div>
                )}
                {splitActive && (
                  <div className="space-y-1">
                    <label className="text-xs text-gray-500 dark:text-gray-400">登記上住所</label>
                    <input
                      type="text"
                      value={form.address}
                      readOnly
                      className="w-full rounded-md border border-gray-200 bg-gray-50 px-3 py-1.5 text-sm text-gray-600 dark:border-gray-800 dark:bg-gray-900/60 dark:text-gray-400"
                    />
                    <p className="text-[11px] text-gray-500 dark:text-gray-400">
                      登記上の住所は取込で入る値です（ここでは変更しません）。DMは現住所へ送ります。
                    </p>
                  </div>
                )}
                {/* 保存を妨げない注意（番号が分からないまま登録できないと運用が止まるため）。 */}
                {splitActive &&
                  form.currentAddress.trim() !== "" &&
                  form.currentZip.trim() === "" && (
                    <p className="text-[11px] text-amber-700 dark:text-amber-300">
                      現住所の郵便番号が空です。分かる場合は入れてください（空のままでも保存できます）。
                    </p>
                  )}
              </div>
            )}
            {/* email は full 権限かつ API レスポンスに含まれる場合のみ入力フィールドを表示 */}
            {editableFields.email && emailReturned && (
              <div className="space-y-1 md:col-span-2">
                <label className="text-xs font-medium text-gray-700 dark:text-gray-200">メールアドレス</label>
                {/* M24: サーバーも同じ決まりで保存しない(updateOwnerSchema の email)=saveChecks。 */}
                <ContactCheck kind="email" value={form.email} saveChecks>
                  {(check) => (
                    <input
                      type="email"
                      value={form.email}
                      onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                      {...check}
                      className="w-full rounded-md border border-gray-300 px-3 py-1.5 pr-8 text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                    />
                  )}
                </ContactCheck>
              </div>
            )}
            {/* 法人番号（任意）。13桁数字のみ。クライアント検証: 空 or 13桁数字以外で送信不可。
                サーバ側でも updateOwnerSchema が再度検証する。
                ハイフン・空白・全角数字を含めた入力を許容するため maxLength は付けない
                （送信時に normalizeCorporateNumber が 13桁へ正規化する）。 */}
            {editableFields.corporateNumber && (
              <div className="space-y-1 md:col-span-2">
                <CorporateNumberCandidateBanner
                  owner={po.owner}
                  currentInput={form.corporateNumber}
                  onTransfer={(candidate) =>
                    setForm((f) => ({ ...f, corporateNumber: candidate }))
                  }
                />
                <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
                  法人番号（任意 / 13桁）
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={form.corporateNumber}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, corporateNumber: e.target.value }))
                  }
                  placeholder="例: 1234567890123"
                  className="w-full rounded-md border border-gray-300 px-3 py-1.5 font-mono text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500"
                />
                {/* 赤エラーは「保存ガード/サーバ検証(normalizeCorporateNumber=13桁)で弾かれる入力」と
                    一致させる。13桁は CD 検証せず受理する既存仕様に揃え、有効な12桁(会社法人等番号)は
                    検索/専用欄へ誘導するため赤を出さない。 */}
                {form.corporateNumber.trim() !== "" &&
                  classifyCorporateIdentifier(form.corporateNumber) !==
                    "company_corporate_number_12" &&
                  normalizeCorporateNumber(form.corporateNumber) === null && (
                    <p className="text-xs text-red-600 dark:text-red-400">
                      法人番号は13桁の数字で入力してください（12桁の会社法人等番号は下の欄、または「法人情報を検索」をご利用ください）
                    </p>
                  )}
                {/* 法人情報を検索（国税庁 法人番号 Web-API / preview のみ）。
                    Owner.name / Owner.address への自動反映はしない（Phase B のスコープ）。
                    13桁正規化できない場合・lookup capability 無効時はボタンが disabled。 */}
                <CorporateLookupPanel
                  ownerId={po.ownerId}
                  rawCorporateNumber={form.corporateNumber}
                  configured={corporateLookupConfigured}
                  ownerVersion={po.owner.version}
                  fieldEditable={{
                    name: editableFields.name,
                    address: editableFields.address,
                    zip: editableFields.zip,
                    corporateNumber: editableFields.corporateNumber,
                  }}
                  // ⚠このカードが持つ鍵の世代を渡す(Task 8)。持っているとき
                  //   (lock.lockId)だけ反映の保存にX-Edit-Lockが乗る(editLockHeaders経由・
                  //   applyOwnerCorporate側の契約・updateOwnerと同型)。
                  lockId={lock.lockId}
                  // ⚠反映の失敗をこのカードの鍵コントローラへも伝える(review round1
                  //   Important #3)。カード自身のhandleSaveと同型
                  //   (apiErrorCode(err)をそのままnoteSaveErrorへ渡すだけ)。
                  onLockRefused={(code) => lock.noteSaveError(code, null)}
                  // ⚠(外部レビュー@codex P2 round6) 反映ボタンもカードの保存ボタンと同じ判断で止める。
                  //   lockId を渡すだけだと、鍵が期限切れ/管理者に外された後も反映が押せて
                  //   lockId=null で送られる(保存ボタンは閉じ、帯は「保存できません」なのに)。
                  applyBlocked={
                    !canSubmitSave({
                      tokenReady: editLockTokenReady,
                      canSave: lock.canSave,
                      saving,
                      lockUnavailable,
                      stateKind: lock.state.kind,
                    })
                  }
                  onApplied={async () => {
                    // 反映成功 → 親側で owner を再フェッチし、最新値・version を反映する
                    await onRefresh();
                    // ⚠(branch review round2 N2) handleCancel・handleSaveと同じく
                    //   明示的にrelease()する。beaconだけに頼ると(unmount/enabled=false
                    //   切替時のonHidden())、sendBeaconが拒否される環境ではこの記録が
                    //   猶予時間いっぱいこの画面に握られたままになる(api-client.tsの
                    //   releaseEditLockByBeaconのコメントどおりbest-effort)。
                    void lock.release();
                    setEditing(false);
                    setLockUnavailable(false);
                  }}
                />
              </div>
            )}

            {/* 会社法人等番号（12桁・登記の番号）。法人番号(13桁)とは別カラム。
                権限は corporateNumber と同じ owner_corporate_number を共用。 */}
            {editableFields.corporateNumber && (
              <div className="space-y-1 md:col-span-2">
                <CompanyRegistryNumberCandidateBanner
                  owner={po.owner}
                  currentRegistryInput={form.companyRegistryNumber}
                  currentSearchInput={form.corporateNumber}
                  onTransferRegistry={(candidate) =>
                    setForm((f) => ({ ...f, companyRegistryNumber: candidate }))
                  }
                  onTransferSearch={(candidate) =>
                    setForm((f) => ({ ...f, corporateNumber: candidate }))
                  }
                />
                <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
                  会社法人等番号（任意 / 12桁・登記の番号）
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={form.companyRegistryNumber}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      companyRegistryNumber: e.target.value,
                    }))
                  }
                  placeholder="例: 123456789012"
                  className="w-full rounded-md border border-gray-300 px-3 py-1.5 font-mono text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500"
                />
                {form.companyRegistryNumber.trim() !== "" &&
                  normalizeCompanyRegistryNumber(form.companyRegistryNumber) ===
                    null && (
                    <p className="text-xs text-red-600 dark:text-red-400">
                      会社法人等番号は12桁の数字で入力してください（ハイフン・空白・全角数字は自動で除去されます）
                    </p>
                  )}
                <p className="text-[10px] text-gray-500 dark:text-gray-400">
                  法人番号（13桁）とは別物です。不動産登記の12桁番号をそのまま入力してください。
                </p>
              </div>
            )}
          </div>

          {/* 宛先不明の解除(「この住所を宛先にする」で開いたときだけ) */}
          {viaRegistryAddress && (
            <UndeliverableClearNotice
              summary={po.dmUndeliverable}
              checked={clearUndeliverable}
              onChange={setClearUndeliverable}
              mailingChanges={mailingAddressChanges(po.owner, form)}
            />
          )}

          {saveError && (
            <p className="text-xs text-red-600 dark:text-red-400">{saveError}</p>
          )}

          <div className="flex gap-2">
            <Button variant="primary" size="sm"
              onClick={handleSave}
              // ⚠鍵の可否(canSubmitSave・複製タブ確認待ち/取得中の他ユーザー保持を含む・
              //   fail openならlockUnavailableで押せる)と、この画面既存の入力検証を
              //   両方満たさないと押せない。canSubmitSave が saving も見るため、
              //   ここで別途 saving を足さない(二重管理にしない)。
              // ⚠(横断レビュー I1) fail openが効くのは鍵の状態が idle の間だけ。
              //   状態(lock.state.kind)を必ず渡す=取得の失敗後に423で帯が出たら
              //   ボタンも一緒に閉じる(帯と矛盾させない)。
              disabled={
                !canSubmitSave({
                  tokenReady: editLockTokenReady,
                  canSave: lock.canSave,
                  saving,
                  lockUnavailable,
                  stateKind: lock.state.kind,
                }) ||
                (editableFields.name && !form.name.trim()) ||
                (editableFields.corporateNumber &&
                  form.corporateNumber.trim() !== "" &&
                  normalizeCorporateNumber(form.corporateNumber) === null) ||
                (editableFields.corporateNumber &&
                  form.companyRegistryNumber.trim() !== "" &&
                  normalizeCompanyRegistryNumber(form.companyRegistryNumber) ===
                    null)
              }
            >
              {saving ? "保存中..." : "保存"}
            </Button>
            <Button variant="secondary" size="sm"
              onClick={handleCancel}
              disabled={saving}
            >
              キャンセル
            </Button>
          </div>
        </div>
      ) : (
        /* ── 表示ビュー ── */
        <dl className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <OwnerField label="氏名カナ" value={po.owner.nameKana} />
          <OwnerField label="電話番号" value={po.owner.phone} mono />
          {(po.owner.currentAddress ?? "").trim() === "" && (
            <OwnerField label="郵便番号" value={po.owner.zip} mono />
          )}
          {emailReturned && (
            <OwnerField label="メールアドレス" value={po.owner.email} />
          )}
          <div className="md:col-span-2">
            {/* ⚠現住所が入っていれば**それを主に出す**（DMはそちらへ送るため）。
                ⚠郵便番号と住所は**必ず組で**出す。現住所の隣に登記上の郵便番号を
                並べると、実際に刷られる宛先を読み違える。 */}
            {(po.owner.currentAddress ?? "").trim() !== "" ? (
              <>
                <OwnerField label="郵便番号（現住所）" value={po.owner.currentZip} mono />
                <OwnerField label="現住所" value={displayHalfWidth(po.owner.currentAddress)} />
                <OwnerField label="郵便番号（登記上）" value={po.owner.zip} mono />
                <OwnerField label="登記上住所" value={displayHalfWidth(po.owner.address)} />
              </>
            ) : (
              <OwnerField label="現住所" value={displayHalfWidth(po.owner.address)} />
            )}
          </div>
          {/* 法人番号: display-level に応じて null（hidden）/ masked / full のいずれかが返る。
              将来 (Phase B) に検索ボタンを置く場所として「現住所」直下に固定配置。 */}
          {po.owner.corporateNumber !== undefined && (
            <div className="md:col-span-2">
              <OwnerField label="法人番号" value={po.owner.corporateNumber ?? null} mono />
            </div>
          )}
          {/* 会社法人等番号(12桁): corporateNumber と同じ display-level でマスク/非表示。 */}
          {po.owner.companyRegistryNumber !== undefined && (
            <div className="md:col-span-2">
              <OwnerField
                label="会社法人等番号"
                value={po.owner.companyRegistryNumber ?? null}
                mono
              />
            </div>
          )}
          {/* 候補検出: corporateNumber 未設定 + name/address に法人番号らしき文字列が含まれる場合のみ表示。
              候補値そのものは表示せず「含まれている」事実のみ伝える（自動上書きはしない）。
              注: po.owner.name / address はマスク済の値が来る可能性があるが、本ヘルパーは
              13桁数字の完全一致パターンを見るのでマスク済値では誤検出しにくい。 */}
          <CorporateNumberSuspectBanner owner={po.owner} />
          {/* 会社法人等番号(12桁) の候補検出（ラベル付きのみ）。値は表示しない。 */}
          <CompanyRegistrySuspectBanner owner={po.owner} />
          {/* 所有者の備考(Owner.note)。Excel取込のコメント・見込度・担当などはここに入る
              (従業員の指摘 2026-10-24「コメントが引き継がれていない」=保存はされていたが画面に出ていなかった)。
              owner_note の表示レベルで API がマスク/非表示にした値をそのまま出す。 */}
          <OwnerNoteField note={po.owner.note} />
        </dl>
      )}

      {/* メモ: PropertyOwner 単位（常時表示） */}
      <div className="mt-5 border-t border-gray-100 pt-4 dark:border-gray-800">
        <PropertyOwnerNoteEditor po={po} />
      </div>

      {/* メモ履歴: Owner 単位（追記のみ） */}
      {canRead && (
        <div className="mt-5 border-t border-gray-100 pt-4 dark:border-gray-800">
          <OwnerMemoHistory
            ownerId={po.ownerId}
            propertyId={propertyId}
            canCreate={canCreateMemo}
          />
        </div>
      )}
    </div>
  );
}

// ---------- Property-Owner note editor ----------
// 物件×所有者単位のメモ（PropertyOwner.note）。
// 共有名義でも所有者ごと、同じ Owner が別物件にいても物件ごとに別メモを保持する。
function PropertyOwnerNoteEditor({ po }: { po: ApiPropertyOwner }) {
  const [value, setValue] = useState(po.note ?? "");
  const [savedValue, setSavedValue] = useState(po.note ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const dirty = value !== savedValue;

  const persist = async (next: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await updatePropertyOwner(po.propertyId, po.ownerId, { note: next });
      setSavedValue(next ?? "");
      setValue(next ?? "");
      setSavedAt(Date.now());
    } catch (e) {
      const msg = e instanceof Error ? e.message : "保存に失敗しました";
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
        メモ（この物件における所有者メモ）
      </dt>
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        rows={3}
        placeholder="例: 連絡時間帯、相続関係、現地でのやり取りなど"
        className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500"
      />
      <div className="mt-2 flex items-center gap-2">
        <Button variant="primary" size="sm"
          disabled={!dirty || saving}
          onClick={() => persist(value.trim() === "" ? null : value)}
        >
          {saving ? "保存中..." : "保存"}
        </Button>
        <Button variant="secondary" size="sm"
          disabled={saving || (savedValue === "" && value === "")}
          onClick={() => persist(null)}
        >
          削除
        </Button>
        {error && <span className="text-xs text-red-600 dark:text-red-400">{error}</span>}
        {!error && savedAt && !dirty && !saving && (
          <span className="text-xs text-green-600 dark:text-green-400">保存しました</span>
        )}
      </div>
    </div>
  );
}

/**
 * 物件名から棟につなぐ保存(基本情報の物件名の確認から)。棟の選び方だけを送る=物件の他の項目は変えない。
 * 編集の鍵はほかの保存と同じヘッダで渡し、ほかの人が編集中ならサーバーが止める。
 * @returns つないだ棟の id(つながらなかったときは null)
 */
export async function runBuildingLinkPatch(
  propertyId: string,
  version: number,
  choice: BuildingChoice,
): Promise<string | null> {
  const body = (await patchPropertyNoLock(propertyId, version, { buildingChoice: choice })) as
    | { buildingLink?: { building?: { id?: string } | null } | null }
    | null;
  return body?.buildingLink?.building?.id ?? null;
}

/**
 * 物件の画面から、編集ウィンドウを開かずに保存する窓口(この画面で PATCH を叩くのはここだけ)。
 * ⚠編集の鍵のヘッダは必ずここで付ける(保存の入口の走査はこの1箇所を見る)。
 * 失敗はサーバーの文言と code を持たせて投げる。成功時は応答の本文を返す。
 */
async function patchPropertyNoLock(
  propertyId: string,
  version: number,
  patch: Record<string, unknown>,
): Promise<unknown> {
  const res = await fetch(`/api/properties/${propertyId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...editLockHeaders() },
    body: JSON.stringify({ ...patch, version }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw Object.assign(new Error(body?.error?.message ?? `エラー: ${res.status}`), {
      code: codeFromErrorBody(body),
    });
  }
  return body;
}

/**
 * 鍵を持たない入口(案件ステータス・導入ルートのプルダウン)の保存(仕様 6.5)。
 * ⚠合言葉は必ず `editLockHeaders()`(世代なし=このプルダウンは鍵を取らない)を通す
 *   (仕様 6.1・6入口すべてが通す契約)。
 * ⚠`EDIT_LOCKED` は `composeEditLockedMessage` で氏名+時刻の文を組み立てて出す
 *   (仕様 6.5・fix round 1)。窓口(`assertNotEditLockedByOther`)の423自体は
 *   氏名・時刻を返さないため、状態の窓口へ1回だけ問い合わせる。失敗・該当なし・
 *   「他の人が持っている」以外は封筒の `message` にフォールバックする。
 *   他のコードの表示(`err.message`)は従来どおり変えない。
 * ⚠**封筒の message は同期的に即座に表示し、組み立てた文は後から差し替える**
 *   (review round2 Important A)。`await composeEditLockedMessage(...)` を
 *   `catch` の中に置くと、状態窓口が固まったとき `finally { setSaving(false) }`
 *   まで塞がれ、控え(disabled/spinner)もエラー表示も数十秒固まる。ここでは
 *   `await` せず `.then(...)` で後から届いた結果だけ反映する
 *   (`catch` は同期的に終わるので `finally` はすぐ走る。review round2
 *   Minor E: `catch` の中に `await` が無くなったので、compose が万一投げても
 *   unhandled rejection の経路にはならない=念のため `.catch` は要らない
 *   `composeEditLockedMessage` 自体が reject しない設計のため)。
 * ⚠**古い組み立てが新しい状態を上書きしない世代の見張り**(review round2
 *   Important G)。控えが即座に解放されるようになった副作用として、組み立てが
 *   届く前(最大 `EDIT_LOCK_MESSAGE_LOOKUP_TIMEOUT_MS`)に利用者が選び直して
 *   保存を成功させ得る(`setError(null)` → 200 → `onRefresh()`)。そこへ古い
 *   組み立てがそのまま `setError(m)` すると、保存が成功して消えたはずの
 *   エラー欄に「{氏名}さんが編集中です」が後から生える。`setError` を React の
 *   更新関数の形(`Dispatch<SetStateAction<...>>`)で受け、「今出ている値が
 *   まだこの試行の封筒のmessageのままなら」だけ差し替える
 *   (`prev === envelopeMessage` の一致を条件にする)。既に別の値(成功でnull・
 *   別の試行のmessage)に変わっていれば何もしない。
 * ⚠**呼び出し元が持つ世代(caller-owned sequence number・review round3 K)**。
 *   上の一致条件だけでは、後着の refusal が**先着と同じ封筒文言**(この窓口の
 *   423は氏名・時刻を返さない定数文言)を出したとき、先着の古い組み立てが
 *   後着の`prev===envelopeMessage`を満たしたまま先に上書きしてしまい、
 *   後着自身の組み立てが「もう封筒のままではない」と誤判定されて捨てられる
 *   (older-wins)。呼び出し元(コンポーネント)が `useRef(0)` で持つ
 *   `seqRef` をこの関数の**呼び出しごとに先頭でインクリメント**し、組み立てが
 *   届いた時点で「自分の番号がまだ最新か」を先に確認する。呼び出し元が
 *   `seqRef` を省略した場合(この関数を単発で呼ぶテスト等)は、呼び出しごとに
 *   新しい `{ current: 0 }` を割り当てる=従来どおり常に「自分が最新」になる。
 * ⚠**この画面が持っている状態の行は再利用しない(Task 9で試み、review round2
 *   N2で撤去)**。この入口(プルダウン)が渡せる行は、その入口の保存ボタン
 *   自体を無効化している行(`editLockHeld`)と同じであり、保存が実際に実行
 *   できてこの関数に届く時点では、その行が「他の人が持っている」であることは
 *   構造的にあり得ない(使えるときは呼ばれず、呼ばれるときは使えない死んだ
 *   最適化だった)。`composeEditLockedMessage` は常に1回問い合わせる。
 */
/** 版の行き違いで断られたときに送り直すための材料(画面が持っていた物件と、選んだ値の名前)。 */
export interface NoLockRetryContext {
  /** 画面が持っていた物件(送る前に見ていた値)。 */
  shown: object;
  chosenLabel?: string | null;
  /** 知らせを出したまま画面を最新にする取り直し(「読み込み中」にしない=知らせが消えない)。無ければ onRefresh。 */
  refreshQuietly?: () => void;
}

export async function runNoLockPropertyPatch(
  propertyId: string,
  version: number,
  patch: Record<string, unknown>,
  setSaving: (v: boolean) => void,
  setError: Dispatch<SetStateAction<string | null>>,
  onRefresh: () => void,
  seqRef: { current: number } = { current: 0 },
  retry?: NoLockRetryContext,
): Promise<void> {
  const mySeq = ++seqRef.current;
  setSaving(true);
  setError(null);
  try {
    try {
      await patchPropertyNoLock(propertyId, version, patch);
    } catch (first) {
      // 版の行き違い(作った直後の調査情報の自動取得・ほかの人の保存)。最新を読み直し、
      // 送った欄がほかで変わっていなければ新しい版でもう1回だけ送る(2026-12-01 発注者)。
      if (!retry || apiErrorCode(first) !== "VERSION_CONFLICT") throw first;
      let latest: Record<string, unknown>;
      try {
        latest = (await fetchPropertyDetail(propertyId)) as unknown as Record<string, unknown>;
      } catch {
        throw first;
      }
      const decision = decideNoLockRetry(patch, retry.shown as Record<string, unknown>, latest);
      if (!decision.retry) {
        // 同じ欄がほかで変わっていた=送らない(黙って上書きしない)。画面を最新にして、選んだ値を添えて知らせる。
        setError(noLockChangedMessage(decision.changedLabels, retry.chosenLabel));
        (retry.refreshQuietly ?? onRefresh)();
        return;
      }
      await patchPropertyNoLock(propertyId, decision.version, patch);
    }
    onRefresh();
  } catch (err) {
    if (apiErrorCode(err) === "EDIT_LOCKED" && err instanceof Error) {
      const envelopeMessage = err.message;
      // ⚠即座に(状態窓口の応答を待たずに)封筒のmessageを出す。組み立てが
      //   届いたら(または上限時間で諦めたら)差し替える。await しない=この
      //   catchはすぐ終わり、finallyがすぐ走って控えの disabled/spinner も解除される。
      setError(envelopeMessage);
      void composeEditLockedMessage("property", propertyId, envelopeMessage).then((m) => {
        if (seqRef.current !== mySeq) return; // 後発の試行が既に始まっている＝この組み立ては古い
        setError((prev) => (prev === envelopeMessage ? m : prev));
      });
      return;
    }
    setError(err instanceof Error ? err.message : "保存に失敗しました");
  } finally {
    setSaving(false);
  }
}

// ---------- Case status inline dropdown ----------

function CaseStatusField({
  property,
  onRefresh,
  onRefreshQuietly,
  canWrite,
  editLockHeld,
}: {
  property: ApiProperty;
  onRefresh: () => void;
  onRefreshQuietly?: () => void;
  canWrite: boolean;
  /** 見ている側(仕様 6.3・Task 9)。物件が他の人の鍵ならプルダウンを止める。 */
  editLockHeld: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 呼び出し元が持つ世代(review round3 K)。後着の refusal が先着の古い組み立てに
  // 上書きされないようにするカウンタ。
  const saveSeqRef = useRef(0);

  const handleChange = (value: string) =>
    runNoLockPropertyPatch(
      property.id,
      property.version,
      { caseStatus: value },
      setSaving,
      setError,
      onRefresh,
      saveSeqRef,
      { shown: property, chosenLabel: CASE_STATUS_LABELS[value] ?? value, refreshQuietly: onRefreshQuietly },
    );

  const label = CASE_STATUS_LABELS[property.caseStatus] ?? property.caseStatus;

  if (!canWrite) {
    return (
      <div>
        <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
          案件ステータス
        </dt>
        <dd className="text-sm text-gray-900 dark:text-gray-100">{label}</dd>
      </div>
    );
  }

  // deprecated 値を持つ既存レコードでも選択肢に表示する
  const options = CASE_STATUS_OPTIONS.some((o) => o.value === property.caseStatus)
    ? CASE_STATUS_OPTIONS
    : [
        ...CASE_STATUS_OPTIONS,
        { value: property.caseStatus, label },
      ];

  return (
    <div>
      <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
        案件ステータス
      </dt>
      <dd>
        <select
          value={property.caseStatus}
          onChange={(e) => handleChange(e.target.value)}
          disabled={saving || editLockHeld}
          className="rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {saving && <Loader2 className="ml-2 inline h-3.5 w-3.5 animate-spin text-gray-400 dark:text-gray-500" />}
        {error && <span className="ml-2 text-xs text-red-600 dark:text-red-400">{error}</span>}
      </dd>
    </div>
  );
}

// ---------- Introduction route inline dropdown ----------

function IntroductionRouteField({
  property,
  onRefresh,
  onRefreshQuietly,
  canWrite,
  editLockHeld,
}: {
  property: ApiProperty;
  onRefresh: () => void;
  onRefreshQuietly?: () => void;
  canWrite: boolean;
  /** 見ている側(仕様 6.3・Task 9)。物件が他の人の鍵ならプルダウンを止める。 */
  editLockHeld: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 呼び出し元が持つ世代(review round3 K)。後着の refusal が先着の古い組み立てに
  // 上書きされないようにするカウンタ。
  const saveSeqRef = useRef(0);

  const handleChange = (value: string) =>
    runNoLockPropertyPatch(
      property.id,
      property.version,
      { introductionRoute: value || null },
      setSaving,
      setError,
      onRefresh,
      saveSeqRef,
      {
        shown: property,
        chosenLabel: value ? (INTRODUCTION_ROUTE_LABELS[value] ?? value) : "未設定",
        refreshQuietly: onRefreshQuietly,
      },
    );

  const label = property.introductionRoute
    ? (INTRODUCTION_ROUTE_LABELS[property.introductionRoute] ?? property.introductionRoute)
    : "—";

  if (!canWrite) {
    return (
      <div>
        <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
          導入ルート
        </dt>
        <dd className="text-sm text-gray-900 dark:text-gray-100">{label}</dd>
      </div>
    );
  }

  return (
    <div>
      <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
        導入ルート
      </dt>
      <dd>
        <select
          value={property.introductionRoute ?? ""}
          onChange={(e) => handleChange(e.target.value)}
          disabled={saving || editLockHeld}
          className="rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">未設定</option>
          {INTRODUCTION_ROUTE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {saving && <Loader2 className="ml-2 inline h-3.5 w-3.5 animate-spin text-gray-400 dark:text-gray-500" />}
        {error && <span className="ml-2 text-xs text-red-600 dark:text-red-400">{error}</span>}
      </dd>
    </div>
  );
}

/**
 * 一括査定の会社(2026-11-30 発注者)。取り込みで送り元が分かれば自動で入る。ここで選び直せる。
 * 見た目は部品(bulk-assessment-site-field.tsx)。保存は導入ルートと同じ鍵を持たない入口の保存。
 */
function BulkAssessmentSiteField({
  property,
  onRefresh,
  onRefreshQuietly,
  canWrite,
  editLockHeld,
}: {
  property: ApiProperty;
  onRefresh: () => void;
  onRefreshQuietly?: () => void;
  canWrite: boolean;
  editLockHeld: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveSeqRef = useRef(0);

  return (
    <BulkAssessmentSiteFieldView
      site={property.bulkAssessmentSite ?? null}
      introductionRoute={property.introductionRoute}
      canWrite={canWrite}
      disabled={saving || editLockHeld}
      saving={saving}
      error={error}
      onChange={(value) =>
        runNoLockPropertyPatch(
          property.id,
          property.version,
          { bulkAssessmentSite: value },
          setSaving,
          setError,
          onRefresh,
          saveSeqRef,
          {
            shown: property,
            chosenLabel: value ? (BULK_ASSESSMENT_SITE_LABELS[value] ?? value) : BULK_ASSESSMENT_SITE_NONE_LABEL,
            refreshQuietly: onRefreshQuietly,
          },
        )
      }
    />
  );
}

// ---------- Shared field components ----------

function Field({
  label,
  value,
  mono,
  multiline,
  badgeStyle,
  badgeLabel,
  note,
  watch = true,
}: {
  label: string;
  value: string | null | undefined;
  /** 保存のあとに変わったら光らせる欄か(画面の動きの改善 P2 M10)。更新日・版のように毎回変わる欄は false。 */
  watch?: boolean;
  mono?: boolean;
  /** 保存された改行どおりに出す(備考など・実機確認 2026-10-28)。 */
  multiline?: boolean;
  badgeStyle?: string;
  badgeLabel?: string;
  /** バッジの右に添える小さな文字(登記状況の取得日・2026-11-06)。 */
  note?: string | null;
}) {
  return (
    <div>
      <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
        {label}
      </dt>
      <dd
        data-pm-watch={watch ? "" : undefined}
        className={`rounded text-sm text-gray-900 dark:text-gray-100 ${mono ? "font-mono" : ""} ${
          multiline ? "whitespace-pre-wrap break-words" : ""
        }`}
      >
        {badgeStyle ? (
          <span
            className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${badgeStyle}`}
          >
            {badgeLabel ?? value}
          </span>
        ) : (
          value || "—"
        )}
        {badgeStyle && note ? (
          <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">{note}</span>
        ) : null}
      </dd>
    </div>
  );
}

// 基本情報の「謄本 ○件」行。件数と種別(所有者事項/全部事項/その他)だけを出し、
// ファイル名や所在は出さない(サーバも件数しか返さない)。「添付を見る」で同じ画面の
// 添付タブへ切り替える。0件のときも「謄本 0件」を出す(投入前の正直な表示)。
function RegistryCountField({
  counts,
  onOpenAttachments,
}: {
  counts: { owner: number; all: number; other: number };
  onOpenAttachments: () => void;
}) {
  const parts = [`所有者事項 ${counts.owner}件`, `全部事項 ${counts.all}件`];
  if (counts.other > 0) parts.push(`その他 ${counts.other}件`);
  const total = counts.owner + counts.all + counts.other;
  return (
    <div>
      <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
        謄本
      </dt>
      <dd className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-900 dark:text-gray-100">
        <span>{total > 0 ? parts.join(" ／ ") : "謄本 0件"}</span>
        {total > 0 && (
          // data-ui=raw: 値の欄の下線リンク(余白を足すと行が高くなる)
          <button
            type="button"
            data-ui="raw"
            onClick={onOpenAttachments}
            className="text-blue-700 underline underline-offset-2 hover:text-blue-900 dark:text-blue-300 dark:hover:text-blue-200"
          >
            添付を見る
          </button>
        )}
      </dd>
    </div>
  );
}

function OwnerField({
  label,
  value,
  mono,
}: {
  label: string;
  value: string | null | undefined;
  mono?: boolean;
}) {
  const hasValue = value != null && String(value).trim() !== "";
  return (
    <div>
      <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
        {label}
      </dt>
      <dd
        className={`text-sm ${hasValue ? "text-gray-900 dark:text-gray-100" : "text-gray-400 dark:text-gray-500"} ${
          mono ? "font-mono" : ""
        }`}
      >
        {hasValue ? value : "未登録"}
      </dd>
    </div>
  );
}

function OwnerNoteField({ note }: { note: string | null | undefined }) {
  if (note == null || note.trim() === "") return null;
  return (
    <div className="md:col-span-2">
      <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
        所有者の備考
      </dt>
      <dd className="whitespace-pre-wrap break-words text-sm text-gray-900 dark:text-gray-100">
        {note}
      </dd>
    </div>
  );
}

function CorporateNumberSuspectBanner({ owner }: { owner: ApiOwner }) {
  // 法人番号が未設定 + name/address に法人番号らしき文字列が含まれる場合のみ警告表示。
  // 候補値そのものは表示しない（自動上書きしないユーザー確定方針に従う）。
  if (owner.corporateNumber) return null;
  const detection = detectCorporateNumberInOwnerLike({
    name: owner.name,
    address: owner.address,
    note: owner.note,
  });
  if (detection.candidates.length === 0) return null;
  return (
    <div className="md:col-span-2">
      <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <div>
          氏名・現住所・備考欄に法人番号らしき文字列が含まれています。
          編集モードで「法人番号」欄に転記してください（自動上書きはしません）。
        </div>
      </div>
    </div>
  );
}

/**
 * 編集モード内で、Owner の name/address/note から検出した法人番号候補を
 * ユーザー操作で input に転記するためのバナー。
 *
 * - 候補が無い → 描画しない
 * - owner 本体に法人番号がある → 描画しない（display 側と同方針）
 * - 入力欄に既に何らかの値がある → 描画しない（手入力した別法人番号を誤って上書きしないため）
 * - 候補は最大 3 件まで（dedup 済 / 13桁数字）。
 * - 押下時に form.corporateNumber を上書きするだけで、lookup は自動実行しない（明示性確保）。
 * - 自動保存もしない（保存はユーザーの「保存」操作）。
 */
function CorporateNumberCandidateBanner({
  owner,
  currentInput,
  onTransfer,
}: {
  owner: ApiOwner;
  currentInput: string;
  onTransfer: (candidate: string) => void;
}) {
  // 既に owner 本体に法人番号があるなら検出バナーは出さない（display 側と同方針）。
  if (owner.corporateNumber) return null;
  // 入力欄に何らかの値が入っている時点で候補バナーを完全に隠す。
  // 候補と一致しない別の13桁を手入力済みのケースで、誤って上書きする導線を残さないため
  // (Codex P3 / "Suppress candidate banner once any corporate number is typed")。
  if (currentInput.trim() !== "") return null;
  const detection = detectCorporateNumberInOwnerLike({
    name: owner.name,
    address: owner.address,
    note: owner.note,
  });
  const candidates = detection.candidates.slice(0, 3);
  if (candidates.length === 0) return null;
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
      <div className="mb-1 flex items-start gap-1.5">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          氏名・現住所・備考欄から法人番号らしき値を検出しました。
          下のボタンを押すと「法人番号」欄に転記します（自動上書き・自動保存・自動検索はしません）。
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {candidates.map((c) => (
          // data-ui=raw: 琥珀の注意枠の中の転記ボタン(琥珀の枠・合う variant が無い)
          <button data-ui="raw"
            key={c}
            type="button"
            onClick={() => onTransfer(c)}
            className="rounded-md border border-amber-300 bg-white px-2 py-0.5 font-mono text-[11px] text-amber-900 hover:bg-amber-100"
          >
            {c} を法人番号欄に転記
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * 会社法人等番号(12桁) 検出の display バナー。
 * owner.companyRegistryNumber が未設定 + name/address/note にラベル付き12桁が含まれる場合のみ警告。
 * 候補値そのものは表示しない（自動上書きしないユーザー確定方針）。
 */
function CompanyRegistrySuspectBanner({ owner }: { owner: ApiOwner }) {
  if (owner.companyRegistryNumber) return null;
  const detection = detectCompanyRegistryNumberInOwnerLike({
    name: owner.name,
    address: owner.address,
    note: owner.note,
  });
  if (detection.candidates.length === 0) return null;
  return (
    <div className="md:col-span-2">
      <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <div>
          氏名・現住所・備考欄に会社法人等番号（12桁）らしき文字列が含まれています。
          編集モードで「会社法人等番号」欄に転記してください（自動上書きはしません）。
        </div>
      </div>
    </div>
  );
}

/**
 * 編集モード内で、Owner の name/address/note から検出した会社法人等番号(12桁)候補を
 * ユーザー操作で転記/検索するためのバナー（13桁バナーと同方針）。
 *
 * - 候補が無い / owner 本体に会社法人等番号がある / 入力欄に既に値がある → 描画しない。
 * - 候補は最大 3 件（ラベル付き12桁・dedup 済）。候補値そのものは表示する（編集者の確認用）。
 * - 「会社法人等番号欄に転記」: form.companyRegistryNumber を埋める（保存はユーザー操作）。
 * - 「この番号で検索」: 検索欄(form.corporateNumber)に渡す。12桁は lookup で 13桁算出→国税庁検索でき、
 *   反映時に会社法人等番号も保存される（案2）。自動 lookup/保存はしない。
 */
function CompanyRegistryNumberCandidateBanner({
  owner,
  currentRegistryInput,
  currentSearchInput,
  onTransferRegistry,
  onTransferSearch,
}: {
  owner: ApiOwner;
  currentRegistryInput: string;
  /** 検索欄(法人番号 input)の現在値。値があるときは「検索」転記で上書きしない。 */
  currentSearchInput: string;
  onTransferRegistry: (candidate: string) => void;
  onTransferSearch: (candidate: string) => void;
}) {
  if (owner.companyRegistryNumber) return null;
  if (currentRegistryInput.trim() !== "") return null;
  const detection = detectCompanyRegistryNumberInOwnerLike({
    name: owner.name,
    address: owner.address,
    note: owner.note,
  });
  const candidates = detection.candidates.slice(0, 3);
  if (candidates.length === 0) return null;
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
      <div className="mb-1 flex items-start gap-1.5">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          氏名・現住所・備考欄から会社法人等番号（12桁）らしき値を検出しました。
          「転記」で会社法人等番号欄へ、「検索」で法人情報の検索（12桁→法人番号13桁）に使えます
          （自動上書き・自動保存・自動検索はしません）。
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        {candidates.map((c) => (
          <div key={c} className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] text-amber-900">{c}</span>
            {/* data-ui=raw: 琥珀の注意枠の中の転記ボタン(琥珀の枠・合う variant が無い) */}
            <button data-ui="raw"
              type="button"
              onClick={() => onTransferRegistry(c)}
              className="rounded-md border border-amber-300 bg-white px-2 py-0.5 text-[11px] text-amber-900 hover:bg-amber-100"
            >
              会社法人等番号欄に転記
            </button>
            {currentSearchInput.trim() === "" && (
              <Button variant="secondary" size="sm"
                onClick={() => onTransferSearch(c)}
              >
                この番号で検索
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

