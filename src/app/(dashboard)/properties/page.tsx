"use client";

import { useState, useEffect, useCallback, useLayoutEffect, useMemo, useRef, Suspense, type ChangeEvent } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { bulkChangeConfirm, type BulkChange } from "@/lib/properties/bulk-change-confirm";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { CollapsePanel } from "@/components/ui/collapse-panel";
import { ReasonButton } from "@/components/ui/reason-button";
import { useRememberedOpen } from "@/hooks/use-remembered-open";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import Link from "next/link";
import { Search, Loader2, Plus, Trash2, AlertTriangle, RotateCcw, Download, CheckCircle2, ArrowUpDown, ArrowUp, ArrowDown, SlidersHorizontal } from "lucide-react";
import { MenuButton } from "@/components/ui/menu-button";
import { Pagination } from "@/components/ui/pagination";
import { SkeletonRows } from "@/components/ui/skeleton";
import { fetchProperties as apiFetchProperties, bulkUpdateProperties, deleteProperty, fetchQualityCheck, fetchUsers, fetchPropertySuggestions, createSaleDmCampaign, clearSaleDmUndeliverable, createDmBatch } from "@/lib/api-client";
import { classifyPropertySearch, toMgmtIdQuery } from "@/lib/property-search-classify";
import { canCreateSaleDm, buildSaleDmPartialNotice } from "@/lib/sale-dm-letter/list-ui";
import { debounce } from "@/lib/debounce";
import { EXPORT_COLUMNS } from "@/lib/property-export-columns";
import NewPropertyModal from "@/components/properties/new-property-modal";
import { useDraftExists } from "@/hooks/use-draft";
import { draftKey } from "@/lib/drafts/draft-store";
import DmBatchConfirmModal from "@/components/properties/dm-batch-confirm-modal";
import { RegistryBulkFetchButton } from "@/components/properties/registry-bulk-fetch-button";
import { SaleDmCreateCampaignDialog } from "@/components/sale-dm/create-campaign-dialog";
import { useScreenProtection } from "@/components/screen-protection/screen-protection-provider";
import { useSession } from "next-auth/react";
import { useEditScreenToken } from "@/hooks/use-edit-screen-token";
import { InlineEditCell } from "@/components/ui/inline-edit-cell";
import { InlineSaveError, inlineSaveNeedsRefetch, saveInlinePropertyField } from "@/lib/properties/inline-save";
import { isPropertyScopedRole } from "@/lib/property-access";
import { canInlineEditPropertyRow } from "@/lib/properties/inline-edit-access";
import StatusBadge, {
  badgeIntentClass,
  REGISTRY_STATUS_INTENT,
  DM_STATUS_INTENT,
} from "@/components/ui/status-badge";

// ---------- Label maps ----------

import {
  PROPERTY_TYPE_LABELS,
  PROPERTY_TYPE_OPTIONS,
  CASE_STATUS_LABELS,
  CASE_STATUS_OPTIONS,
  INTRODUCTION_ROUTE_LABELS,
  INTRODUCTION_ROUTE_OPTIONS,
  REGISTRY_STATUS_LABELS,
  DM_STATUS_LABELS,
} from "@/lib/property-types";
import { caseDatesSummary } from "@/lib/case-dates";
import { PROPERTY_BUSINESS_TYPE_FILTER_OPTIONS } from "@/lib/property-business-type";
import { BULK_ASSESSMENT_SITE_FILTER_OPTIONS } from "@/lib/bulk-assessment-site";
import { InquirerOrOwnerNames, LeadExclusionListBadge } from "@/components/properties/property-list-cells";
import { ownerColumnDisplay } from "@/lib/inquirer-name";
import { LEAD_EXCLUSION_FILTER_OPTIONS, jstTodayDateOnly } from "@/lib/lead-exclusion";
import { displayHalfWidth, searchVariants } from "@/lib/notation";
import { HighlightText } from "@/components/ui/highlight-text";
import { suggestBoldTerms, suggestNameBoldTerms } from "@/lib/ui/suggest-bold";
import { dmExclusionCountsText, dmSecondLetterDemotedText } from "@/lib/dm-batch/exclusion-notice";
import { confirmDmCsvTargetIfSelected, readListTotal } from "@/lib/dm-batch/selection-confirm";
import { TABLE_CROSSHAIR } from "@/components/ui/table-crosshair";
import { useRowSlide } from "@/hooks/use-row-slide";
import { useReturnSpot } from "@/hooks/use-return-spot";
import { ariaSortOf, nextHeaderSort, type HeaderSortColumn } from "@/lib/ui/table-motion";
import { changeHadShift, preventShiftTextSelect, rangeSelect } from "@/lib/ui/range-select";

// v2: バッジ色は共通レシピ(status-badge.tsx)の intent に集約。
// scheduled は yellow → amber(warning)に統一。
// 一覧テーブルのセルは <StatusBadge>(dot 付き)を直接使用。
// サジェストのミニバッジ(独自サイズ)のみ色クラスを参照する。
const dmStatusStyles: Record<string, string> = {
  send: badgeIntentClass(DM_STATUS_INTENT.send),
  no_send: badgeIntentClass(DM_STATUS_INTENT.no_send),
  hold: badgeIntentClass(DM_STATUS_INTENT.hold),
};

// ---------- Types ----------

interface ApiProperty {
  id: string;
  propertyType: string;
  address: string;
  /** 物件名(マンション名)。集合住宅以外はふつう null。 */
  buildingName?: string | null;
  lotNumber: string | null;
  buildingNumber: string | null;
  realEstateNumber: string | null;
  registryStatus: string;
  dmStatus: string;
  dmUndeliverableAt?: string | null;
  caseStatus: string;
  /** 契約予定日・決済予定日("YYYY-MM-DD"・未定は null)。案件ステータス 8〜10 のときだけ一覧に出す。 */
  contractPlannedOn?: string | null;
  settlementPlannedOn?: string | null;
  introductionRoute?: string | null;
  /** 問い合わせ者(owner:read が無いと API が返さない)。 */
  inquirerName?: string | null;
  /** 除外申請(requested/approved/rejected・null=なし)と申請した日("YYYY-MM-DD")。 */
  leadExclusionStatus?: string | null;
  leadExclusionRequestedAt?: string | null;
  isArchived: boolean;
  createdAt?: string;
  updatedAt: string;
  assignedTo: string | null;
  assignee: { id: string; name: string } | null;
  /** 画面の動きの改善 P6(M66): その場で直すときに送る版と、現地担当が直せる行かを決める作った人。 */
  version?: number;
  createdBy?: string;
  dmSentCount?: number;
  ownerNames?: string[];
}

interface SuggestResult {
  id: string;
  address: string;
  dmStatus: string;
  importSource: string | null;
  owners: Array<{
    name: string | null;
    address: string | null;
    phone: string | null;
    zip: string | null;
    currentAddress: string | null;
    currentZip: string | null;
  }>;
}

interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

// ---------- Component ----------

// Next.js 16 では useSearchParams を使うクライアントコンポーネントを Suspense で
// 包む必要がある。インナーに本体を置き、default export 側で Suspense ラップする。
// 既定の並び=登録日の新しい順(従業員の指摘 2026-10-24: 更新日順だと触った物件が上に来て管理しにくい)。
// リセット・URL・件数バッジがすべてこの1か所を見る。
const DEFAULT_SORT = "createdAt:desc";

/**
 * 画面の動きの改善 P3-1(M57): 横に動かしても左に残す列(チェックの箱=幅 2rem・住所=その右)。
 * 残した列は下の行が透けないよう背景を持つ。行に乗せたときの色も行と同じにする。
 */
const STICKY_CHECK = "sticky left-0 z-10 w-8 min-w-8";
const STICKY_ADDRESS = "sticky left-8 z-10";
const STICKY_ROW_BG = "bg-white group-hover:bg-gray-50 dark:bg-gray-900 dark:group-hover:bg-gray-800";

/**
 * 画面の動きの改善 P3-1(M23): 見出しで並び替える。選べるのは今の「並び替え」にある順だけ
 * (src/lib/ui/table-motion.ts の HEADER_SORTS)。見出しの aria-sort は th に付ける。
 */
function SortHeader({ label, active, onSort }: { label: string; active: "ascending" | "descending" | undefined; onSort: () => void }) {
  const Icon = active === "ascending" ? ArrowUp : active === "descending" ? ArrowDown : ArrowUpDown;
  return (
    // data-ui=raw: 表の見出しそのものが押せる面(ボタンの形ではない)
    <button
      data-ui="raw"
      type="button"
      onClick={onSort}
      title={`${label}で並び替え`}
      className="inline-flex items-center gap-1 rounded hover:text-gray-900 focus-visible:outline-2 focus-visible:outline-indigo-500 dark:hover:text-gray-100"
    >
      {label}
      <Icon className={`h-3.5 w-3.5 ${active ? "text-indigo-600 dark:text-indigo-400" : "text-gray-400 dark:text-gray-500"}`} aria-hidden />
    </button>
  );
}
/** 「まとめて変更」の担当者で「担当者なしにする」を表す値(ユーザーの id と重ならない)。 */
const BULK_UNASSIGN = "__unassign__";

export default function PropertiesPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-gray-500 dark:text-gray-400">読み込み中...</div>}>
      <PropertiesPageInner />
    </Suspense>
  );
}

function PropertiesPageInner() {
  const [properties, setProperties] = useState<ApiProperty[]>([]);
  const [pagination, setPagination] = useState<Pagination>({
    page: 1,
    limit: 50,
    total: 0,
    totalPages: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // P6(M66): 担当者をその場で直したとき、先に保存されていた知らせ。一覧を読み直すと表が作り直されて
  // 欄の中の知らせが消えるので、画面の上に残す(@codex #883 P2)。次にその場で保存できたら消す。
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  // URL query params (state の初期値とブラウザ更新後の復元に使う)
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  // Filters — URL から初期化することでブックマーク・更新・共有が可能。
  // searchText: 一覧検索語（/api/properties keyword・URL query に流す）。URL keyword から復元する。
  // searchInput: 候補検索専用の入力中文字列（/api/properties/suggest のみに送る）。
  //   URL keyword は /api/properties 用の確定語なので searchInput には入れない。
  //   入力中の所有者名・電話番号が property_list audit の raw keyword に残らないよう分離する。
  const [searchText, setSearchText] = useState(() => sp.get("keyword") ?? "");
  // ⚠旧UI(検索窓2本)のブックマークは keyword と mgmtId を両方持ち得る。
  //   統合窓は1本しか表示できないため、**見える方(keyword)だけ**を復元する
  //   (@codex #404 R1 P2: 見えない管理ID絞り込みが裏で効くと、外し方が無い)。
  const [mgmtIdText, setMgmtIdText] = useState(() =>
    sp.get("keyword") ? "" : (sp.get("mgmtId") ?? ""),
  );
  // 一覧検索の入力中文字列（即時反映で入力レスポンスを維持）。300ms debounce 後に
  // 確定値 searchText / mgmtIdText へコミットし、/api/properties 再取得・URL同期は
  // その確定値だけで動く（毎キーストロークの再取得＝property_list audit 量産を防ぐ）。
  // URL からの復元値で初期化する。
  // UI一貫性 第1弾(1): 検索窓を1本に統合。入力は classifyPropertySearch で見分け、
  // 管理IDの構文(「120行」等)だけ mgmtId へ、それ以外は keyword+所有者サジェストへ流す。
  // URL からの復元は keyword 優先(両方あることは通常ない)。
  const [searchAllDraft, setSearchAllDraft] = useState(() => {
    const kw = sp.get("keyword");
    if (kw) return kw;
    const mid = sp.get("mgmtId") ?? "";
    if (!mid) return "";
    // ⚠管理IDの復元は**見分けが付く形**で(@codex #404 R7 P2)。「id:MGMT-001」で
    //   検索すると server へは剥がした「MGMT-001」が渡り URL にもそれが残る。
    //   素の値のまま窓に戻すと、次の編集で text 扱いに落ちて keyword(=監査に
    //   生値)へ流れてしまう。構文で見分けられない値には接頭辞を付け直す。
    return classifyPropertySearch(mid) === "mgmtId" ? mid : `id:${mid}`;
  });
  const [searchInput, setSearchInput] = useState("");
  const [typeFilter, setTypeFilter] = useState(() => sp.get("propertyType") ?? "");
  const [registryFilter, setRegistryFilter] = useState(() => sp.get("registryStatus") ?? "");
  const [dmFilter, setDmFilter] = useState(() => sp.get("dmStatus") ?? "");
  const [caseFilter, setCaseFilter] = useState(() => sp.get("caseStatus") ?? "");
  const [introductionRouteFilter, setIntroductionRouteFilter] = useState(() => sp.get("introductionRoute") ?? "");
  // 取扱区分(仲介 / 買取再販 / 未定・2026-11-04)。空=すべて。
  const [businessTypeFilter, setBusinessTypeFilter] = useState(() => sp.get("businessType") ?? "");
  // 一括査定の会社(会社 / none=不明・2026-11-30)。空=すべて。
  const [bulkAssessmentSiteFilter, setBulkAssessmentSiteFilter] = useState(() => sp.get("bulkAssessmentSite") ?? "");
  // 除外申請(申請中 / 申請中で7日以上 / 除外された / 認められなかった)。空=すべて。
  const [leadExclusionFilter, setLeadExclusionFilter] = useState(() => sp.get("leadExclusion") ?? "");
  const [assigneeFilter, setAssigneeFilter] = useState(() => sp.get("assignedTo") ?? "");
  // 所有者での絞り込み。所有者詳細・所有者補正候補からのリンクで入ってくる値で、
  // この画面に入力欄は無い(解除だけできる)。
  const [ownerFilter, setOwnerFilter] = useState(() => sp.get("ownerId") ?? "");
  const [updatedFromFilter, setUpdatedFromFilter] = useState(() => sp.get("updatedFrom") ?? "");
  const [updatedToFilter, setUpdatedToFilter] = useState(() => sp.get("updatedTo") ?? "");
  const [warningOnly, setWarningOnly] = useState(() => sp.get("hasWarning") === "true");
  const [undeliverableOnly, setUndeliverableOnly] = useState(() => sp.get("undeliverable") === "1");
  // 再送候補のみ(設計§4)。判定はサーバ側 dm-resend/candidacy.ts が単一定義元。
  const [resendOnly, setResendOnly] = useState(() => sp.get("resendOnly") === "1");
  // DM送信回数「N回以下」で絞り込む(空=絞らない)。
  const [sendCountMaxFilter, setSendCountMaxFilter] = useState(() => sp.get("dmSentMax") ?? "");
  // 並び替え。 "<sortBy>:<sortOrder>" を1つの値として保持する。
  const [sort, setSort] = useState<string>(() => sp.get("sort") ?? DEFAULT_SORT);
  // 画面の動きの改善 P3-1(M23): 見出しで並び替えたときだけ、読み直しの間も今の表を残し(灰色の枠に替えない)、
  // 新しい並びが来たら今のページに残った行を滑らせる。ふだんの読み直しは今のまま。
  const [sortSliding, setSortSliding] = useState(false);
  const tableBodyRef = useRef<HTMLTableSectionElement>(null);
  const { capture: captureRows, play: playRows } = useRowSlide();
  // 画面の動きの改善 P3-4(M43): 行を押して詳細へ移るときに行の ID と縦の位置だけを覚え、戻ったら位置を戻して光らせる。
  const rememberRow = useReturnSpot("properties", {
    ready: !loading && properties.length > 0,
    rowIds: properties.map((p) => p.id),
  });
  const [page, setPageState] = useState(() => Math.max(1, parseInt(sp.get("page") ?? "1") || 1));

  // UI一貫性 第1弾(5): 詳細条件の折りたたみ(PC/モバイル共通)。
  // 開いた状態で読み込むのは「詳細条件が適用されている」とき——
  // 畳んだまま適用されていると、なぜ絞れているのか分からなくなるため。
  const [advancedOpen, setAdvancedOpen] = useState(() =>
    Boolean(
      sp.get("dmStatus") ||
        sp.get("assignedTo") ||
        sp.get("propertyType") ||
        sp.get("registryStatus") ||
        sp.get("dmSentMax") ||
        sp.get("caseStatus") ||
        sp.get("introductionRoute") ||
        sp.get("bulkAssessmentSite") ||
        sp.get("businessType") ||
        sp.get("leadExclusion") ||
        sp.get("updatedFrom") ||
        sp.get("updatedTo") ||
        sp.get("hasWarning") === "true" ||
        sp.get("undeliverable") === "1" ||
        sp.get("resendOnly") === "1",
    ),
  );
  // 画面の動きの改善 P1b(M18): 詳細条件の開閉をこの端末に覚える(鍵は決まった名前だけ)。
  //   適用中で開いて読み込んだときは、覚えた値によらず開く(上の決まり)。押したら、その形を覚える。
  const [advancedRemembered, setAdvancedRemembered] = useRememberedOpen("property-list:advanced", false);
  const [advancedTouched, setAdvancedTouched] = useState(false);
  const advancedShown = advancedOpen || (!advancedTouched && advancedRemembered);
  const toggleAdvanced = () => {
    const next = !advancedShown;
    setAdvancedOpen(next);
    setAdvancedTouched(true);
    setAdvancedRemembered(next);
  };

  // CSVエクスポートの列ピッカー。既定=全列選択。ゼロ列選択時は出力ボタンを無効化する。
  const [showColumnPicker, setShowColumnPicker] = useState(false);
  const [selectedExportColumns, setSelectedExportColumns] = useState<Set<string>>(
    () => new Set(EXPORT_COLUMNS.map((c) => c.key)),
  );

  // 担当者プルダウン用ユーザー一覧
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);

  // F12-2(17-C): /api/me/permissions は ScreenProtectionProvider（dashboard 全体を覆う）
  // が mount 時に 1 回取得して context 配布するため、ページ独自の重複 fetch は撤去し
  // provider 配布値から導出する。未取得・取得失敗時は permissions=null → 全て false の
  // まま＝ボタン非表示（従来の「取得失敗時は false」と同じ fail-safe・緩めない）。
  const {
    permissions: mePermissions,
    permissionsLoading,
    refetchPermissions,
    capabilities,
  } = useScreenProtection();
  // P6(M66): 担当者をその場で直す。行ごとに直せるか(現地担当=自分が作った・担当の行だけ)を決めるための自分。
  const { data: authSession } = useSession();
  const me = authSession?.user as { id?: string; role?: string } | undefined;
  // 鍵のヘッダ(画面の印)を送る画面は必ず呼ぶ(save-entrypoints の決まり)。
  useEditScreenToken();

  // F12-2 Codex 対応(2): 権限鮮度の再確認。App Router の layout は client navigation で
  // 保持されるため、provider の mount 時 1 回 fetch だけでは dashboard 滞在中の
  // 権限付与・剥奪に追従できない（旧実装はこのページが mount 毎に独自 fetch して
  // いたため、properties に戻ったタイミングで最新権限を拾えていた）。その鮮度を
  // provider 経由で復元する: このページ進入（mount）あたり最大 1 回だけ
  // refetchPermissions() を呼ぶ。初回の transient 失敗からの復旧導線も兼ねる。
  // - provider の取得が進行中（permissionsLoading）の間は呼ばない＝初回 dashboard
  //   mount 時の fetch と重複させない（同時 2 本に戻さない）。
  // - mount 時に進行中だった取得が成功した場合は、その結果がこのページ進入分の
  //   鮮度を満たすため追加 fetch しない。失敗した場合（permissions===null）は
  //   復旧として 1 回だけ再取得する。
  // - mount 時点で取得完了済みだった場合（client navigation での再訪）は stale の
  //   可能性があるため 1 回だけ再確認する。
  // - ref ガード＋provider 側 in-flight dedupe の二重防御で多重 fetch・無限リトライなし。
  // 再取得失敗時は permissions=null のまま（fail-safe＝ボタン非表示・広げない）。
  // ページは /api/me/permissions を直接 fetch しない（provider 経由のみ）。
  const permissionsRefreshRequestedRef = useRef(false);
  // mount 時点で provider 取得が進行中だったか（初回 render で一度だけ確定する）。
  const permissionsLoadingAtMountRef = useRef<boolean | null>(null);
  if (permissionsLoadingAtMountRef.current === null) {
    permissionsLoadingAtMountRef.current = permissionsLoading;
  }
  // F12-2 Codex 対応(3): 進入時 refresh が完了するまで stale な granted permissions で
  // CSV/DM ボタンを出さない（一瞬表示・クリック可能の回帰防止）。mount 時点で取得
  // 完了済み（= この後 entry refresh が走る）の場合は最初の描画から pending=true で
  // 開始し、旧 page-local fetch 時代の「mount 時は hidden から開始」と同じ挙動にする。
  // refresh 完了（finally）で解除し、最新 permissions からのみ導出する。
  const [permissionsRefreshPending, setPermissionsRefreshPending] = useState(
    () => !permissionsLoading,
  );
  useEffect(() => {
    if (permissionsRefreshRequestedRef.current) return;
    // 進行中は完了を待つ（追加 fetch しない・ref はまだ立てない）。
    if (permissionsLoading) return;
    if (permissionsLoadingAtMountRef.current === true && mePermissions !== null) {
      // mount 時に進行中だった取得が成功 → このページが見ているデータは最新。
      permissionsRefreshRequestedRef.current = true;
      return;
    }
    // mount 時点で取得完了済みだった（stale の可能性）、または mount 時に進行中
    // だった取得が失敗した（permissions===null・復旧）→ 1 回だけ再確認する。
    permissionsRefreshRequestedRef.current = true;
    setPermissionsRefreshPending(true);
    refetchPermissions().finally(() => {
      setPermissionsRefreshPending(false);
    });
  }, [permissionsLoading, mePermissions, refetchPermissions]);

  // CSV 出力可否。export API が csv_export:read と csv_export_personal:read の
  // 両方を必須にしているため、UI 側も同条件で判定し、権限がなければボタンを非表示にする。
  // DM差込CSV の出力可否。dm-export API は csv_export:read / csv_export_personal:read に
  // 加えて owner:read（所有者個人情報を含むため）を必須にする。UI も同条件で判定する。
  const {
    canExportCsv,
    canExportDm,
    canCreateDm,
    canWriteProperty,
    canDeleteProperty,
    canBulkRegistry,
  } = useMemo(() => {
    // F12-2 Codex 対応(3): 進入時 refresh 中（pending）・provider 取得中（loading）は
    // stale な granted permissions を使わず空配列に倒す＝ボタン非表示（fail-safe 側）。
    // refresh 完了後の最新 permissions からのみ true になり得る。
    const effectivePermissions =
      permissionsRefreshPending || permissionsLoading
        ? []
        : (mePermissions ?? []);
    const has = (resource: string) =>
      effectivePermissions.some(
        (p) => p.resource === resource && p.action === "read" && p.granted,
      );
    const hasWrite = (resource: string) =>
      effectivePermissions.some(
        (p) => p.resource === resource && p.action === "write" && p.granted,
      );
    const hasDelete = (resource: string) =>
      effectivePermissions.some(
        (p) => p.resource === resource && p.action === "delete" && p.granted,
      );
    const canCsv = has("csv_export") && has("csv_export_personal");
    return {
      canExportCsv: canCsv,
      canExportDm: canCsv && has("owner"),
      // 売却DM作成の表示可否(csv_export + csv_export_personal + owner=canExportDm と同条件)。
      canCreateDm: canCreateSaleDm(effectivePermissions),
      // 宛先不明の手動解除は物件を書き換えるため property:write 必須(server も 403 で要求)。
      canWriteProperty: hasWrite("property"),
      // 物件削除は DELETE /api/properties/[id] が property:delete を要求する。
      // 押しても必ず 403 になるボタンを出さないよう UI も同条件に揃える。
      canDeleteProperty: hasDelete("property"),
      // 謄本の一括取得(registry:auto_fetch)。課金スイッチ+校正(capabilities.registryPurchase)
      // との AND で最終的にボタンを出す(下の描画側)。
      canBulkRegistry: effectivePermissions.some(
        (p) => p.resource === "registry" && p.action === "auto_fetch" && p.granted,
      ),
    };
  }, [permissionsRefreshPending, permissionsLoading, mePermissions]);

  // 入力中候補表示
  const [suggestResults, setSuggestResults] = useState<SuggestResult[]>([]);
  // 候補のキーボード選択(@codex #404 R2 P2)。-1 = 未選択(Enter は先頭を選ぶ)。
  const [activeSuggest, setActiveSuggest] = useState(-1);
  // 所有者検索の小窓(@codex #404 R4 P1)。所有者名・電話は**この専用入力だけ**が
  // 受け、POST の suggest のみに流れる=絞り込み(keyword=URL/監査)へは
  // **構造的に**流れない。自由入力の1本化では「打ち間違えた名前(候補0件)の
  // Enter」を絞り込みから守れない(R1→R2→R3→R4 と塞いでも別の穴が開いた)ため、
  // 経路そのものを分けた。
  const [ownerSearchOpen, setOwnerSearchOpen] = useState(false);
  // 検索語が管理IDに**なりかけ**のまま止まっているか(@codex #404 R11 P1)。
  // 保留中は絞り込みを空にするため、そのままCSV/DM出力を許すと**全件**が対象に
  // なってしまう。完成するか消すまで、絞り込み依存の出力を止める。
  const [searchPending, setSearchPending] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const suggestTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 最後に発行した suggest query を記録する。in-flight の古いレスポンスを弾くために使う。
  const suggestQueryRef = useRef<string>("");

  // 警告 (quality-check) を propertyId 単位で集計。
  // /api/properties/quality-check の scoped モード（propertyIds=表示中の物件）を使う（17-C F2）。
  // severity = "info" は粒度が細かいため一覧ではバッジ対象外 (error / warning のみ)。
  const [warningsByProperty, setWarningsByProperty] = useState<
    Map<string, { severity: "error" | "warning"; messages: string[] }>
  >(new Map());
  // 「警告ありのみ」チップに出す全体件数（warningPropertiesTotal=警告あり物件の実数）。
  const [warningPropertyCount, setWarningPropertyCount] = useState(0);

  // モバイルカード: 所有者展開状態（property.id の Set）
  const [expandedOwners, setExpandedOwners] = useState<Set<string>>(new Set());

  // Bulk selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // 画面の動きの改善 P3-2(M52): Shift で間の行をまとめて選ぶときの起点=前に押した行の ID(ID だけを覚える)。
  const [selectAnchor, setSelectAnchor] = useState<string | null>(null);

  // 表示条件(検索/フィルタ/並べ替え/ページ)を変えたら、選択(チェック)を同期的にクリアする。
  // すべての表示条件変更は setPage(1) か setPage(p±1) を通るため setPage を包んで一箇所で断つ=
  // 前ページ/前フィルタの(今は見えていない)選択のまま有料DM作成が走る競合を、再フェッチ完了を待たず
  // その場で防ぐ(Codex R7/R11/R12)。バルク操作系(fetchProperties 直呼び)は setPage を通らず影響を受けない。
  const setPage = useCallback((updater: number | ((p: number) => number)) => {
    // 空→空は同一参照で bail out(なりかけ入力の毎打鍵からも呼ばれるため)。
    setSelectedIds((prev) => (prev.size === 0 ? prev : new Set()));
    // 表示条件を変えたら、まとめて選ぶ起点も忘れる(前の並びの行から範囲を作らない)。
    setSelectAnchor(null);
    setPageState(updater);
  }, []);
  const [bulkUpdating, setBulkUpdating] = useState(false);
  // まとめて変更は、選んだあと確認の小窓で「変更する」を押してから送る(2026-12-09 発注者)。
  const [pendingBulk, setPendingBulk] = useState<BulkChange | null>(null);
  const [showNewModal, setShowNewModal] = useState(false);
  // 新規登録の途中で別のメニューへ移って戻ったら、小窓を開き直す(設計書 2026-10-13 §3-3)。
  const newPropertyDraftExists = useDraftExists(draftKey("new-property:properties"));
  // ⚠開いた状態として保つ(控えが消えても閉じない=「最初からやり直す」・全部消したときに小窓が消えない)。
  // ⚠この画面に来るたびに1回だけ開く(送信途中の控えを残して閉じたとき、すぐ開き直さない)。
  // ⚠物件の書き込み権限が確かめられてから開く(権限を外された人には開かない・控えは残す・@codex P2)。
  const [newDraftAutoOpened, setNewDraftAutoOpened] = useState(false);
  if (newPropertyDraftExists && canWriteProperty && !newDraftAutoOpened) {
    setNewDraftAutoOpened(true);
    setShowNewModal(true);
  }
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  // 一括削除の結果サマリ。null のときは表示しない。
  const [bulkDeleteResult, setBulkDeleteResult] = useState<{
    successCount: number;
    failureCount: number;
    failures: Array<{ id: string; address: string; reason: string }>;
  } | null>(null);

  // 一覧 API / CSV export に渡す検索条件パラメータ（page/limit を除く）。
  // 一覧と export で条件ズレが起きないよう、組み立てを単一関数に集約する。
  // sort ("<sortBy>:<sortOrder>") は API 形式の sortBy / sortOrder に展開する。
  const buildFilterParams = useCallback(() => {
    const params: Record<string, string> = {};
    if (searchText) params.keyword = searchText;
    if (mgmtIdText) params.mgmtId = mgmtIdText;
    if (typeFilter) params.propertyType = typeFilter;
    if (registryFilter) params.registryStatus = registryFilter;
    if (dmFilter) params.dmStatus = dmFilter;
    if (caseFilter) params.caseStatus = caseFilter;
    if (introductionRouteFilter) params.introductionRoute = introductionRouteFilter;
    if (businessTypeFilter) params.businessType = businessTypeFilter;
    if (bulkAssessmentSiteFilter) params.bulkAssessmentSite = bulkAssessmentSiteFilter;
    if (leadExclusionFilter) params.leadExclusion = leadExclusionFilter;
    if (assigneeFilter) params.assignedTo = assigneeFilter;
    if (ownerFilter) params.ownerId = ownerFilter;
    if (updatedFromFilter) params.updatedFrom = updatedFromFilter;
    if (updatedToFilter) params.updatedTo = updatedToFilter;
    if (warningOnly) params.hasWarning = "true";
    if (undeliverableOnly) params.undeliverable = "1";
    if (resendOnly) params.resendOnly = "1";
    if (sendCountMaxFilter) params.dmSentMax = sendCountMaxFilter;
    const [sortBy, sortOrder] = sort.split(":");
    if (sortBy) params.sortBy = sortBy;
    if (sortOrder) params.sortOrder = sortOrder;
    return params;
  }, [searchText, mgmtIdText, typeFilter, registryFilter, dmFilter, caseFilter, introductionRouteFilter, bulkAssessmentSiteFilter, businessTypeFilter, leadExclusionFilter, assigneeFilter, ownerFilter, updatedFromFilter, updatedToFilter, warningOnly, undeliverableOnly, resendOnly, sendCountMaxFilter, sort]);

  // 売却促進DM: 現在の検索条件で「送付可」物件から下書きを作成し、作業画面へ遷移する。
  // 差出人は env 既定を route が補完(初版・調整は作業画面)。集計・型は variant 基準。
  const [creatingDm, setCreatingDm] = useState(false);
  // 二重作成(再送信/別タブ/連打)防止の冪等性キー。1回の作成試行で1つ生成し、失敗時は再利用(同キーで
  // 再送=サーバーが二重生成しない)、成功で破棄して次の作成は新しいキーにする。
  const saleDmIdemKeyRef = useRef<string | null>(null);
  // 「売却DMを作成」は作成画面(DMの種類の既定を選ぶ小さな窓)を開く(設計 2026-09-27 §2.3・2026-09-28 発注者決定)。
  const [saleDmDialogOpen, setSaleDmDialogOpen] = useState(false);
  const openCreateSaleDm = () => {
    if (creatingDm || searchPending) return;
    if (properties.filter((p) => selectedIds.has(p.id)).length === 0) return;
    setSaleDmDialogOpen(true);
  };
  // 作成画面の「作成」。defaultScenarioId=null は種類を使わない(今までどおり=型A)。
  // 失敗は throw して作成画面にそのまま出す(API のメッセージ・管理者には「DMの種類を開く」)。
  const handleCreateSaleDm = async (defaultScenarioId: string | null) => {
    if (creatingDm || searchPending) return;
    // 送信対象は「今読み込んでいる物件」に選択(チェック)を intersect して確定する。フィルタ/ページ変更の
    // 読み込み中に古いページのIDが混ざって送られる競合(Codex R7/R11)を、送信の瞬間にも断つ。
    const ids = properties.filter((p) => selectedIds.has(p.id)).map((p) => p.id);
    // ⚠AI直結は廃止した(設計 §2.1)ので、課金もオーナー情報の外部送信も起きない。
    //   種類を使わない発送は**本文が空の宛先一覧**を作り、文面は型ごとにプロンプトを表示 → 手元のAIで
    //   作成 → 貼り付け → 適用、の流れで入れる。種類つきの発送は種類の手紙が作成時に差し込まれる。
    if (ids.length === 0) {
      setSaleDmDialogOpen(false);
      return;
    }
    // 作成試行ごとに安定したキーを用意(secure context 外では randomUUID 不在ゆえ簡易フォールバック)。
    if (!saleDmIdemKeyRef.current) {
      saleDmIdemKeyRef.current =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    setCreatingDm(true);
    setError(null);
    try {
      // 名前・options は今までの固定値のまま(種類つきの発送では options は使われない)。
      const res = await createSaleDmCampaign({
        name: `売却DM ${new Date().toLocaleDateString("ja-JP")}`,
        options: {
          designTemplate: "formal",
          tone: "formal",
          length: "medium",
          appeal: "price",
          strength: "low",
        },
        propertyIds: ids,
        idempotencyKey: saleDmIdemKeyRef.current,
        ...(defaultScenarioId ? { defaultScenarioId } : {}),
      });
      saleDmIdemKeyRef.current = null; // 成功 → 次の作成は新しいキー
      // 一部失敗(空本文=failed)や、選択したが対象外(住所なし等)で作成されなかった物件を遷移前に明示する。
      // 対象外は「物件数」で数える(選択物件数 − 生成対象になった物件数 matchedProperties)。requested(手紙数)は
      // 共有者ぶんで物件数より多くなり得るため、除外判定には使わない。
      const excluded = Math.max(0, ids.length - (res.matchedProperties ?? ids.length));
      const partialNotice = buildSaleDmPartialNotice({
        generated: res.generated, failed: res.failed, truncated: res.truncated, excluded,
        skippedByUnlink: res.skippedByUnlink,
        // 拒否・宛先不明の自動除外(A=宛名CSVと同じ規則)。黙って外さない。
        excludedTerminal: res.excludedTerminal,
        // 所有者が業者と同じ名前の自動除外(住所に関係なく・2026-11-09)。
        excludedAgentName: res.excludedAgentName,
        // 所有者の名前に謄本の外字がある自動除外(宛名が □ になる・2026-11-11)。
        excludedGaijiName: res.excludedGaijiName,
        // 所有者が自治体・国の自動除外(2026-11-24)。
        excludedPublicName: res.excludedPublicName,
        // 同じ所有者あての2通目の自動除外と、そのために「送付不可」にした物件数(2026-11-16)。
        excludedSecondLetter: res.excludedSecondLetter,
        demotedSecondLetter: res.demotedSecondLetter,
        // 種類つきの発送: 本文を差し込めなかった宛先・LPが未登録の種類。
        blankBodyCount: res.blankBodyCount,
        lpMissingScenarios: res.lpMissingScenarios,
      });
      setSaleDmDialogOpen(false);
      if (partialNotice) window.alert(partialNotice);
      router.push(`/properties/sale-dm/${res.campaignId}`);
    } finally {
      // 失敗 → キーは保持(同キーで再試行すればサーバーが二重生成しない)。理由は作成画面がその場で出す
      // (対象外の物件だけを選んだとき=NO_ELIGIBLE_RECIPIENTS・種類の登録不足=SCENARIO_NOT_READY など)。
      setCreatingDm(false);
    }
  };

  // 宛先不明(dmUndeliverableAt)の手動解除。任意で DM 状態を「送付可」に戻す(差し戻し)。物件を書き換えるため
  // property:write 必須(server も 403 で要求)。実行後に一覧を再取得して反映する。
  const [clearingUndelivId, setClearingUndelivId] = useState<string | null>(null);
  const handleClearUndeliverable = async (propertyId: string) => {
    if (clearingUndelivId) return;
    if (!window.confirm("この物件の「宛先不明」を解除しますか？")) return;
    // 解除後の DM 状態は選択式。backend は restoreDmStatus 省略時に dmStatus を据え置く(現状維持)。
    // send を渡したときだけ「送付可」に戻す(再送可能にする)。
    const restore = window.confirm(
      "解除後、この物件のDM状態を「送付可」に戻しますか？\nOK = 送付可に戻す / キャンセル = 現在のDM状態のまま解除",
    );
    setClearingUndelivId(propertyId);
    setError(null);
    try {
      await clearSaleDmUndeliverable(propertyId, restore ? { restoreDmStatus: "send" } : undefined);
      await fetchProperties();
    } catch (err) {
      setError(err instanceof Error ? err.message : "宛先不明の解除に失敗しました");
    } finally {
      setClearingUndelivId(null);
    }
  };

  // ⚠取得の世代ガード(@codex #404 R8 P1)。応答の追い越しで**古い結果が新しい
  //   絞り込みを上書き**しないよう、最新の呼び出しだけが state を書く。
  const fetchSeqRef = useRef(0);
  const fetchProperties = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setError(null);

    const params: Record<string, string> = {
      page: String(page),
      limit: "50",
      ...buildFilterParams(),
    };

    try {
      const json = await apiFetchProperties(params);
      if (seq !== fetchSeqRef.current) return; // 追い越された古い応答は捨てる
      setProperties(json.data);
      // 選択(チェック)は「今表示している物件」だけに保つ。フィルタ/ページ/検索の変更で見えなくなった物件が
      // selectedIds に残ると、売却DM作成時に意図しない物件へ有料AI生成+オーナーPII送信になり得る(Codex R7)。
      const loadedIds = new Set((json.data as ApiProperty[]).map((p) => p.id));
      setSelectedIds((prev) => {
        const next = new Set([...prev].filter((id) => loadedIds.has(id)));
        return next.size === prev.size ? prev : next; // 変化が無ければ同一参照で無駄な再描画を避ける
      });
      setPagination(json.pagination as Pagination);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return; // 古い失敗で新しい結果を消さない
      setError(err instanceof Error ? err.message : "データ取得に失敗しました");
      setProperties([]);
    } finally {
      // ⚠loading の解除は**最新の呼び出しだけ**が行う(古い決着が新しい取得中の
      //   「読み込み中」を早消ししない)。最新はこの後必ず finally に到達するので
      //   立ちっぱなしにはならない([[refresh-coordinator]] と同じ考え方)。
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setSortSliding(false);
      }
    }
  }, [page, buildFilterParams]);

  // 画面の動きの改善 P3-1(M23): 見出しで並び替えたあとの新しい行が描かれたら、前の位置から滑らせる。
  // ⚠依存は行の配列と(変わらない)playRows だけ。押した直後の作り直しで走らせない(@codex #871 P2)。
  useLayoutEffect(() => {
    playRows(tableBodyRef.current);
  }, [properties, playRows]);
  const sortByHeader = (column: HeaderSortColumn) => {
    const next = nextHeaderSort(sort, column);
    if (next === sort) return;
    captureRows(tableBodyRef.current);
    setSortSliding(true);
    setSort(next);
    setPage(1);
  };

  // CSV 出力: 現在の検索条件（buildFilterParams）+ 選択列を引き継いで export API を開く。
  // page/limit は付けないため、条件一致の全件が対象になる。
  // 全列選択時は columns を省略（無指定=全列の後方互換）。1列も無い場合は何もしない
  //（呼び出し側で出力ボタンを無効化済み・防御）。
  const handleExportCsv = () => {
    const selectedKeys = EXPORT_COLUMNS.filter((c) =>
      selectedExportColumns.has(c.key),
    ).map((c) => c.key);
    if (selectedKeys.length === 0) return;

    const params = new URLSearchParams(buildFilterParams());
    if (selectedKeys.length < EXPORT_COLUMNS.length) {
      params.set("columns", selectedKeys.join(","));
    }
    const qs = params.toString();
    setShowColumnPicker(false);
    window.location.href = `/api/properties/export${qs ? `?${qs}` : ""}`;
  };

  const toggleExportColumn = (key: string) => {
    setSelectedExportColumns((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // DM差込CSV の出力(2段階・設計§2.1): POST で控え(バッチ)を作成し、返った batchId の
  // CSV ダウンロード URL へ遷移する。控えがあることで、投函後に「実際に出力した相手にだけ」
  // 送付記録を確定できる。サーバ側で dmStatus=send / isArchived=false を強制するため、
  // 画面の dmStatus フィルタが hold/no_send でもそのまま渡してよい。
  const [exportingDm, setExportingDm] = useState(false);
  const [dmConfirmOpen, setDmConfirmOpen] = useState(false);
  const handleExportDm = async () => {
    if (exportingDm) return;
    setExportingDm(true);
    setError(null);
    try {
      // 数える条件と出力の条件は同じ1つの値から(途中で検索条件が変わってもずれない)。
      const filters = buildFilterParams();
      // チェックした物件ではなく、今の検索条件の送付可 物件が出る(2026-12-13 発注者決定)。
      // チェックがあるときだけ件数を数えて確かめる。やめたら控えも作らない・数えられなければ出さない。
      const proceed = await confirmDmCsvTargetIfSelected({
        selectedCount: selectedIds.size,
        filters,
        countSendable: async (params) => readListTotal(await apiFetchProperties(params)),
        confirm: (message) => window.confirm(message),
      });
      if (!proceed) return;
      const res = await createDmBatch(filters);
      // 自動で外した宛先(拒否・宛先不明/所有者が業者と同じ名前)を理由ごとに1文で。
      const excluded = dmExclusionCountsText(
        res.excludedTerminalCount,
        res.excludedAgentNameCount,
        res.excludedGaijiNameCount,
        // 同じ所有者あての2通目(登録の新しい物件から送る・2026-11-16)。
        res.excludedSecondLetterCount,
        // 所有者が自治体・国(2026-11-24)。
        res.excludedPublicNameCount,
      );
      // 2通目として宛先が残らなかった物件は、DM判断を「送付不可」にしている。黙って変えない。
      const demoted = dmSecondLetterDemotedText(res.demotedSecondLetterCount);
      if (res.rowCount === 0) {
        setError(
          excluded
            ? `出力対象がありません(${excluded}は自動で除外されました)${demoted ? ` ${demoted}` : ""}`
            : "出力対象がありません。検索条件を確認してください",
        );
        // 「送付不可」にした物件があれば、一覧の表示も合わせる。
        if (demoted) fetchProperties();
        return;
      }
      if (excluded) {
        // 除外は黙って行わない。CSV は同一ページで DL されるため alert が見える(売却DMの部分成功通知と同型)。
        window.alert(`${excluded}の宛先は自動で除外しました${demoted ? `\n${demoted}` : ""}`);
      }
      if (res.unsubscribeUrlAvailable === false) {
        // 配信停止URLの頭(追跡URL)が無いと、列を空のまま配ることになる。初回ダウンロードで
        // 控えに固定されるので、知らせるだけでは遅い=ダウンロードの前にやめられるようにする。
        if (
          !window.confirm(
            "売却DM設定の追跡URLが未設定のため、配信停止URLの列は空になります(手紙に配信停止のQRを刷れません)。あとで設定しても、この出力のURLは空のままです。このまま出力しますか?(やめる場合は、追跡URLを設定してから出力し直してください)",
          )
        ) {
          return;
        }
      }
      window.location.href = `/api/properties/dm-batches/${res.batchId}/csv`;
    } catch (err) {
      setError(err instanceof Error ? err.message : "DM差込CSVの出力に失敗しました");
    } finally {
      setExportingDm(false);
    }
  };

  useEffect(() => {
    fetchProperties();
  }, [fetchProperties]);

  // CSV/DM 出力権限の取得は ScreenProtectionProvider の context 配布に集約した
  // （F12-2・上の useMemo を参照）。ページ独自の /api/me/permissions fetch は持たない。

  // P6(M66): 担当者をその場で直す。送る中身は担当者と版だけ(今の保存の窓口・権限・記録はそのまま)。
  // 先に保存されていたら一覧を読み直す(新しい版で直し直せる)。
  const saveAssigneeInline = async (row: ApiProperty, value: string) => {
    if (typeof row.version !== "number") throw new Error("画面を読み直してください");
    const next = value === "" ? null : value;
    try {
      const r = await saveInlinePropertyField(row.id, "assignedTo", next, row.version);
      setInlineNotice(null);
      // 絞り込み・並び・件数が担当者に左右されるときは読み直す(表示・件数・選択・CSV の範囲をそろえる・@codex #883 P2)。
      if (inlineSaveNeedsRefetch({
        assigneeFilter, updatedFrom: updatedFromFilter, updatedTo: updatedToFilter, sort,
        scopedRole: !!me?.role && isPropertyScopedRole(me.role),
      })) {
        void fetchProperties();
        return;
      }
      const name = next ? (users.find((u) => u.id === next)?.name ?? row.assignee?.name ?? "") : "";
      setProperties((prev) =>
        prev.map((x) =>
          x.id === row.id
            ? { ...x, assignedTo: next, assignee: next ? { id: next, name } : null, version: r.version ?? (x.version ?? 0) + 1, updatedAt: r.updatedAt ?? x.updatedAt }
            : x,
        ),
      );
    } catch (e) {
      if (e instanceof InlineSaveError && e.code === "VERSION_CONFLICT") {
        setInlineNotice(e.message);
        void fetchProperties();
      }
      throw e;
    }
  };

  // 担当者プルダウン用にユーザー一覧を初回のみ取得（失敗時はサイレントに無視）
  useEffect(() => {
    fetchUsers()
      .then((res) => {
        const data = (res as { data?: { id: string; name: string }[] }).data ?? [];
        setUsers(data);
      })
      .catch(() => {});
  }, []);

  // state を URL query params に同期（router.replace なのでページ遷移なし）
  useEffect(() => {
    const params = new URLSearchParams();
    if (searchText) params.set("keyword", searchText);
    if (mgmtIdText) params.set("mgmtId", mgmtIdText);
    if (typeFilter) params.set("propertyType", typeFilter);
    if (registryFilter) params.set("registryStatus", registryFilter);
    if (dmFilter) params.set("dmStatus", dmFilter);
    if (caseFilter) params.set("caseStatus", caseFilter);
    if (introductionRouteFilter) params.set("introductionRoute", introductionRouteFilter);
    if (businessTypeFilter) params.set("businessType", businessTypeFilter);
    if (bulkAssessmentSiteFilter) params.set("bulkAssessmentSite", bulkAssessmentSiteFilter);
    if (leadExclusionFilter) params.set("leadExclusion", leadExclusionFilter);
    if (assigneeFilter) params.set("assignedTo", assigneeFilter);
    if (ownerFilter) params.set("ownerId", ownerFilter);
    if (updatedFromFilter) params.set("updatedFrom", updatedFromFilter);
    if (updatedToFilter) params.set("updatedTo", updatedToFilter);
    if (warningOnly) params.set("hasWarning", "true");
    if (undeliverableOnly) params.set("undeliverable", "1");
    if (resendOnly) params.set("resendOnly", "1");
    if (sendCountMaxFilter) params.set("dmSentMax", sendCountMaxFilter);
    if (sort !== DEFAULT_SORT) params.set("sort", sort);
    if (page > 1) params.set("page", String(page));
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [searchText, mgmtIdText, typeFilter, registryFilter, dmFilter, caseFilter, introductionRouteFilter, bulkAssessmentSiteFilter, businessTypeFilter, leadExclusionFilter, assigneeFilter, ownerFilter, updatedFromFilter, updatedToFilter, warningOnly, undeliverableOnly, resendOnly, sendCountMaxFilter, sort, page, pathname, router]);

  // 警告バッジは「現在ページに表示中の物件」だけに scope して取得する（17-C F2）。
  // properties が変わるたび（page/filter/sort 変更・mutation 後の再取得）に追従するため、
  // 旧 mount 時 1 回方式と違いバッジが stale にならず、ページを跨いだ取りこぼしも起きない
  // （scope 内は常に全件判定＝旧「残りの警告を読み込む」補完は不要になり撤去）。
  // 「警告ありのみ」チップの件数は warningPropertiesTotal（警告あり物件の全体実数）を使う。
  // 失敗してもバッジが出ないだけで一覧本体は表示できる設計（best-effort）。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const json = await fetchQualityCheck({
          propertyIds: properties.map((p) => p.id),
        });
        if (cancelled) return;
        const data = (json as {
          data?: Array<{
            propertyId: string;
            severity: "error" | "warning" | "info";
            message: string;
          }>;
        }).data ?? [];
        const next = new Map<
          string,
          { severity: "error" | "warning"; messages: string[] }
        >();
        for (const issue of data) {
          if (issue.severity === "info") continue;
          const cur = next.get(issue.propertyId);
          if (cur) {
            cur.messages.push(issue.message);
            // error が混ざれば error に昇格
            if (issue.severity === "error") cur.severity = "error";
          } else {
            next.set(issue.propertyId, {
              severity: issue.severity,
              messages: [issue.message],
            });
          }
        }
        setWarningsByProperty(next);
        setWarningPropertyCount(
          (json as { warningPropertiesTotal?: number }).warningPropertiesTotal ??
            0,
        );
      } catch {
        // best-effort: 失敗しても無視
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [properties]);

  // 入力中候補: searchInput に 300ms debounce をかけて suggest API を呼ぶ。
  // searchInput は確定検索（/api/properties keyword）には流れないため、
  // 入力中の Owner PII が property_list audit に残らない。
  // stale 対策: レスポンス反映前に query が最新と一致するか確認する。
  // debounce 後に複数リクエストが in-flight になった場合、古いレスポンスで
  // dropdown を上書きしないようにする。
  useEffect(() => {
    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
    suggestQueryRef.current = searchInput;
    if (searchInput.length < 2) {
      // 前からある作り(短い入力で候補を閉じる)。M66 で同じ画面に部品を足したら確かめに出るようになった=動きは変えない。
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSuggestResults([]);
      setSuggestOpen(false);
      return;
    }
    const query = searchInput;
    suggestTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetchPropertySuggestions(query);
        if (query !== suggestQueryRef.current) return;
        setSuggestResults(res.data);
        setActiveSuggest(-1);
        setSuggestOpen(res.data.length > 0);
      } catch {
        if (query !== suggestQueryRef.current) return;
        setSuggestResults([]);
        setSuggestOpen(false);
      }
    }, 300);
    return () => {
      if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
    };
  }, [searchInput]);

  // 一覧検索 (keyword / 管理ID) の確定コミットを 300ms debounce する。
  // 入力ドラフト (searchAllDraft) は即時更新し、確定値への反映と
  // page リセットだけを遅延させる。suggest (searchInput) の debounce とは別インスタンス
  // なので互いに干渉しない。setState の identity は安定なので deps は空でよい。
  // ⚠keyword と mgmtId の確定は**1本の debounce で同時に**行う(@codex #404 R8 P1)。
  //   2本の独立タイマーだと、種別をまたぐ打ち替え(住所→管理ID等)で
  //   「片方消えただけ」と「両方確定」の2回の取得が走り、**広い方の古い結果が
  //   後から着いて新しい絞り込みを上書き**し得る(その行を選んで一括操作すると実害)。
  const commitSearch = useMemo(
    () =>
      debounce((keyword: string, mgmtId: string) => {
        setSearchText(keyword);
        setMgmtIdText(mgmtId);
        // ⚠保留の解除は**確定が実際に入るここ**で行う(@codex #404 R12 P1)。
        //   完成した瞬間(ハンドラ側)で解除すると、この300msの待ちの間は
        //   「絞り込み空+出力ボタン有効」=全件出力の窓が開く。
        setSearchPending(false);
        setPage(1);
      }, 300),
    [setPage],
  );
  // アンマウント時に保留中の確定コミットを破棄する。
  useEffect(() => {
    return () => {
      commitSearch.cancel();
    };
  }, [commitSearch]);

  /**
   * 統合検索窓の入力(UI一貫性 第1弾(1))。
   * - 管理IDの構文(「120行」「◯.xlsx:120」)のときだけ mgmtId 検索へ。
   *   曖昧な入力(素の数字・ファイル名だけ)は keyword 側=安全側
   *   (素の「120」は地番の一部であり得る)。
   * - text は keyword(住所・地番の一覧絞り込み)と所有者サジェストの両方に流す。
   *   所有者名だと一覧は0件になり得るが、下の候補から物件へ飛べる。
   * - 片方に流すとき、もう片方の確定値は必ず空にする(古い絞り込みが残らない)。
   */
  const handleUnifiedSearchChange = (value: string) => {
    setSearchAllDraft(value);
    const kind = classifyPropertySearch(value);
    // ⚠保留(searchPending)と選択解除は**分岐の前**=全経路共通(@codex #404
    //   R13→R15 P1)。完全形の貼り付け(「id:MGMT-001」が1イベントで入る)は
    //   partial を経由せず 300ms の確定待ちに入るため、その間も「窓の見た目と
    //   違う集合」への出力・一括・有料操作を封じる。解除は確定が実際に入る
    //   commitSearch callback とリセットだけ。選択解除は表示条件変更の一元窓口
    //   setPage(1) を通す(空→空は同一参照で bail out=打鍵ごとの再描画なし)。
    setSearchPending(true);
    setPage(1);
    if (kind === "mgmtId") {
      commitSearch("", toMgmtIdQuery(value));
      return;
    }
    // ⚠管理IDに**なりかけ**の形は確定を保留(@codex #404 R9 P2)。「受付帳.xl」で
    //   300ms 止まると部分文字列が keyword=URL/監査に確定してしまうため、
    //   予約済みの確定も取り下げて完成を待つ(空に戻せば empty で消える)。
    if (kind === "mgmtIdPartial") {
      commitSearch.cancel();
      // ⚠確定済みの古い絞り込みも**即座に**消す(@codex #404 R10 P2)。残すと
      //   窓には新しい値・一覧/CSV/DMは**見えない古い条件**という食い違いのまま
      //   固定され、意図しない集合へ一括操作しかねない。
      if (searchText !== "" || mgmtIdText !== "") {
        setSearchText("");
        setMgmtIdText("");
      }
      return;
    }
    // ⚠この窓は**所有者検索を受けない**(@codex #404 R4 P1)。所有者名・電話は
    //   専用の「所有者で探す」小窓(POST の suggest のみ)が受け、keyword=
    //   URL/property_list 監査へは構造的に流れない。placeholder もその2用途
    //   (住所・地番/管理ID)だけを案内する。ゆえにここの text は非PII前提で
    //   従来どおり入力しながら即時絞り込みに流せる。
    commitSearch(kind === "text" ? value : "", "");
  };

  // Debounce search: reset page on filter change
  const handleFilterChange = (setter: (v: string) => void) => (
    e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>,
  ) => {
    setter(e.target.value);
    setPage(1);
  };

  // 「再送候補のみ」と両立しない絞り込みを選んだら、再送候補を解除する。
  // ⚠逆方向（トグルONで他を合わせる）だけ直すと、あとから DM判断や送信回数を
  //   切り替えて「必ず0件」の組み合わせが作れてしまう（@codex #374 R3）。両方向を塞ぐ。
  //   再送候補は「DM判断=送付可」かつ「送付記録が1件以上ある」が条件（設計§4-1/§4-2）。
  const handleDmFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const v = e.target.value;
    setDmFilter(v);
    // "" (すべて) は矛盾しない（where 側で送付可に絞られる）ので解除しない。
    if (v !== "" && v !== "send") setResendOnly(false);
    setPage(1);
  };

  const handleSendCountMaxChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const v = e.target.value;
    setSendCountMaxFilter(v);
    if (v === "0") setResendOnly(false);
    setPage(1);
  };

  // 全フィルタを一括リセット（並び順は既定に戻し、page=1）
  const handleResetFilters = () => {
    // 保留中の検索 debounce を破棄してからリセットする
    // （後から確定コミットが走って検索語が復活しないように）。
    commitSearch.cancel();
    setSearchPending(false);
    setSuggestOpen(false);
    setSuggestResults([]);
    setOwnerSearchOpen(false);
    setSearchInput("");
    setSearchAllDraft("");
    setSearchText("");
    setMgmtIdText("");
    setTypeFilter("");
    setRegistryFilter("");
    setDmFilter("");
    setCaseFilter("");
    setIntroductionRouteFilter("");
    setBusinessTypeFilter("");
    setBulkAssessmentSiteFilter("");
    setLeadExclusionFilter("");
    setAssigneeFilter("");
    setOwnerFilter("");
    setUpdatedFromFilter("");
    setUpdatedToFilter("");
    setWarningOnly(false);
    setUndeliverableOnly(false);
    setResendOnly(false);
    setSendCountMaxFilter("");
    setSort(DEFAULT_SORT);
    setPage(1);
  };

  // 何らかのフィルタが効いているか（リセットボタン活性化用）
  const hasActiveFilter =
    !!searchInput || !!searchText || !!searchAllDraft || !!mgmtIdText || !!typeFilter || !!registryFilter || !!dmFilter ||
    !!caseFilter || !!introductionRouteFilter || !!bulkAssessmentSiteFilter || !!businessTypeFilter || !!leadExclusionFilter || !!assigneeFilter || !!ownerFilter || !!updatedFromFilter || !!updatedToFilter ||
    warningOnly || undeliverableOnly || resendOnly || !!sendCountMaxFilter || sort !== DEFAULT_SORT;

  // 更新日の開始>終了(逆転)は結果が必ず0件になるので警告する(UI総点検 B-9)。YYYY-MM-DD は文字列比較で日付順になる。
  const dateRangeInvalid = !!updatedFromFilter && !!updatedToFilter && updatedFromFilter > updatedToFilter;

  // アクティブなフィルタ条件数（モバイルトグルバッジ用）
  const activeFilterCount = [
    searchText, mgmtIdText, typeFilter, registryFilter, dmFilter, caseFilter,
    introductionRouteFilter, bulkAssessmentSiteFilter, businessTypeFilter, leadExclusionFilter, assigneeFilter, ownerFilter, updatedFromFilter, updatedToFilter, sendCountMaxFilter,
  ].filter(Boolean).length + (warningOnly ? 1 : 0) + (sort !== DEFAULT_SORT ? 1 : 0);

  // 折りたたみ内(詳細条件)に適用されている件数。畳んでいても見落とさないよう
  // トグルに「(N件適用中)」と出す(UI一貫性 第1弾(5))。
  const advancedFilterCount =
    [
      // 画面すっきり化 第3回(2026-10-16): DM判断・担当者も詳細条件の中へ移した。
      dmFilter, assigneeFilter,
      typeFilter, registryFilter, sendCountMaxFilter, caseFilter,
      introductionRouteFilter, bulkAssessmentSiteFilter, businessTypeFilter, leadExclusionFilter, updatedFromFilter, updatedToFilter,
    ].filter(Boolean).length +
    (warningOnly ? 1 : 0) +
    (undeliverableOnly ? 1 : 0) +
    (resendOnly ? 1 : 0);

  // 画面の動きの改善 P3-2(M52): Shift を押しながら選ぶと、前に押した行からここまでをまとめて選ぶ/外す。
  //   範囲は今画面に出ている行だけ(見えていない物件は選ばない)。Shift なしは今までどおり1行だけ。
  const toggleSelect = (id: string, shift = false) => {
    const order = properties.map((p) => p.id);
    setSelectedIds((prev) => rangeSelect(prev, order, selectAnchor, id, shift).next);
    setSelectAnchor(id);
  };

  // 警告フィルタはサーバ側 (hasWarning=true) で適用する。
  // ここではバッジ表示用に warningsByProperty を併用するだけで、行は filter しない。
  const visibleProperties = properties;
  // 画面の動きの改善 P3-4(M55): 検索した言葉(管理IDでない語)を、出している住所・物件名・地番の中だけで色付けする。
  //   サーバーと同じ書き方の候補(幅・ケ)に、画面の半角の書き方も足す。所有者の欄はこの検索の対象ではないので色付けしない。
  // 画面の動きの改善 P7(M25): 入力中の候補で、打った言葉と合っている部分を太字に(画面に出ている文字の中だけ)。
  const suggestBold = suggestBoldTerms(searchInput);
  const suggestNameBold = suggestNameBoldTerms(searchInput);
  const searchHighlight = searchText ? [...new Set(searchVariants(searchText).flatMap((v) => [v, displayHalfWidth(v)]))] : [];
  // 「除外申請中 N日」の基準(JST の今日)。描画ごとに1回だけ決めて全行で使う。
  const todayJst = jstTodayDateOnly(new Date());

  const toggleSelectAll = () => {
    if (selectedIds.size === visibleProperties.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleProperties.map((p) => p.id)));
    }
  };

  // 物件を一覧から削除する。誤操作防止のため confirm を必須にし、
  // サーバ側の権限制御 + Cascade を踏襲（詳細ページの削除と同じ deleteProperty を再利用）。
  const handleDelete = async (id: string, address: string) => {
    if (deletingId) return;
    if (
      !window.confirm(
        `物件「${address}」を削除します。\nこの操作は取り消せません。\n所有者に紐づくDMの反響・送付履歴は所有者情報に引き継がれます(紐づけの無い記録は削除されます)。よろしいですか？`,
      )
    ) {
      return;
    }
    setDeletingId(id);
    setError(null);
    try {
      await deleteProperty(id);
      setSelectedIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      await fetchProperties();
    } catch (err) {
      setError(err instanceof Error ? err.message : "削除に失敗しました");
    } finally {
      setDeletingId(null);
    }
  };

  // 選択中の物件を一括削除する。既存の単体 deleteProperty を直列ループで再利用し、
  // サーバ側の権限制御 / Cascade をそのまま踏襲する。
  // - 0件選択時はボタン無効
  // - confirm 必須（誤操作防止）
  // - 失敗は ID と住所と日本語メッセージで集計表示
  // - 成功・失敗どちらでも最後に一覧再取得
  const handleBulkDelete = async () => {
    if (bulkDeleting || selectedIds.size === 0 || searchPending) return;
    const targets = properties.filter((p) => selectedIds.has(p.id));
    if (targets.length === 0) return;
    if (
      !window.confirm(
        `選択した ${targets.length} 件の物件を削除します。\nこの操作は取り消せません。\n所有者に紐づくDMの反響・送付履歴は所有者情報に引き継がれます(紐づけの無い記録は削除されます)。よろしいですか？`,
      )
    ) {
      return;
    }
    setBulkDeleting(true);
    setError(null);
    setBulkDeleteResult(null);

    let successCount = 0;
    const failures: Array<{ id: string; address: string; reason: string }> = [];

    // 1件ずつ直列で実行（権限・Cascade を個別に評価し、片方の失敗で残りを止めない）
    for (const p of targets) {
      try {
        await deleteProperty(p.id);
        successCount++;
      } catch (err) {
        failures.push({
          id: p.id,
          address: p.address,
          reason: err instanceof Error ? err.message : "削除に失敗しました",
        });
      }
    }

    // 成功した分は選択から外す（失敗したIDだけ残す）
    setSelectedIds(new Set(failures.map((f) => f.id)));
    setBulkDeleteResult({
      successCount,
      failureCount: failures.length,
      failures,
    });

    await fetchProperties();
    setBulkDeleting(false);
  };

  const handleBulkUpdate = async (updates: BulkChange) => {
    if (selectedIds.size === 0 || searchPending) return;
    setBulkUpdating(true);
    try {
      await bulkUpdateProperties(Array.from(selectedIds), updates);
      setSelectedIds(new Set());
      fetchProperties();
    } catch (err) {
      setError(err instanceof Error ? err.message : "一括更新に失敗しました");
    } finally {
      setBulkUpdating(false);
    }
  };
  // プルダウンで選んだら、表示を「…変更...」に戻してから確認を出す(キャンセルなら何も変えない)。
  const askBulkUpdate = (e: ChangeEvent<HTMLSelectElement>, toChange: (v: string) => BulkChange) => {
    const v = e.target.value;
    e.target.value = "";
    if (!v || selectedIds.size === 0 || searchPending) return;
    setPendingBulk(toChange(v));
  };
  const pendingBulkText = pendingBulk ? bulkChangeConfirm(pendingBulk, selectedIds.size, users) : null;

  return (
    <div>
      <PageHeader title="物件一覧" />

      {ownerFilter && (
        <div
          data-testid="owner-filter-notice"
          className="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200"
        >
          <span>この所有者の物件だけを表示しています</span>
          <Button variant="secondary" size="sm"
            onClick={() => {
              setOwnerFilter("");
              setPage(1);
            }}
          >
            絞り込みを解除
          </Button>
        </div>
      )}

      {/* Action row */}
      <div className="mb-4 flex flex-wrap justify-end gap-2">
        {/* 画面すっきり化 第3回(発注者決定 2026-10-16): 出力の3つは「出力 ▾」1つにまとめる。
            出す条件は並べていたときと同じ。売却DMの作成・謄本の一括取得は、物件を選んだときの帯へ移した。 */}
        <div className="relative">
          <MenuButton
            label="出力"
            icon={Download}
            items={[
              // CSV出力は canExportCsv のときだけ(列を選ぶ小窓を開く)。
              ...(canExportCsv
                ? [{ key: "csv", label: "CSV出力", icon: Download, title: "出力する列を選んでCSV出力", onSelect: () => setShowColumnPicker(true) }]
                : []),
              ...(canExportDm
                ? [{
                    key: "dm-csv",
                    label: "DM差込CSV出力",
                    icon: Download,
                    busy: exportingDm,
                    disabled: exportingDm || searchPending,
                    title: searchPending
                      ? "検索語が入力途中です(管理IDを最後まで入力するか、消してください)"
                      : "今の検索条件で送付可の物件をすべてDM差込CSV出力(チェックした物件だけではありません。控えが作られ、投函後に送付を確定できます)。最後の列に1通ごとの配信停止URLが入ります(QRの作り方は使い方ガイド)",
                    onSelect: () => void handleExportDm(),
                  }]
                : []),
              // 送付の確定: CSV出力(控え)に対して投函日を入れて送付記録を付ける(設計§2.2)。
              // 確定APIは property:write も要求するため、出力可否に加えて write 権限でゲートする。
              ...(canExportDm && canWriteProperty
                ? [{ key: "dm-confirm", label: "送付の確定", icon: CheckCircle2, title: "出力したDMの投函が済んだら、日付を入れて送付記録を付ける", onSelect: () => setDmConfirmOpen(true) }]
                : []),
            ]}
          />
          {canExportCsv && (
          <>
            {showColumnPicker && (
              <div
                className="absolute right-0 z-20 mt-1 w-64 rounded-md border border-gray-200 bg-white p-3 shadow-lg dark:border-gray-800 dark:bg-gray-900"
                role="dialog"
                aria-label="CSV出力する列の選択"
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-medium text-gray-600 dark:text-gray-300">出力する列</span>
                  <Button variant="ghost" size="sm"
                    onClick={() => setShowColumnPicker(false)}
                  >
                    閉じる
                  </Button>
                </div>
                <div className="mb-2 flex items-center justify-end">
                  <div className="flex gap-2">
                    <Button variant="ghost" size="sm"
                      className="text-indigo-600 dark:text-indigo-400"
                      onClick={() =>
                        setSelectedExportColumns(
                          new Set(EXPORT_COLUMNS.map((c) => c.key)),
                        )
                      }
                    >
                      全選択
                    </Button>
                    <Button variant="ghost" size="sm"
                      onClick={() => setSelectedExportColumns(new Set())}
                    >
                      全解除
                    </Button>
                  </div>
                </div>
                <div className="max-h-64 overflow-y-auto">
                  {EXPORT_COLUMNS.map((c) => (
                    <label
                      key={c.key}
                      className="flex cursor-pointer items-center gap-2 py-1 text-sm text-gray-700 dark:text-gray-200"
                    >
                      <input
                        type="checkbox"
                        checked={selectedExportColumns.has(c.key)}
                        onChange={() => toggleExportColumn(c.key)}
                        className="h-4 w-4 rounded border-gray-300 dark:border-gray-700"
                      />
                      {c.header}
                    </label>
                  ))}
                </div>
                <Button variant="primary"
                  onClick={handleExportCsv}
                  disabled={selectedExportColumns.size === 0 || searchPending}
                  className="mt-2 w-full"
                  title={
                    searchPending
                      ? "検索語が入力途中です(管理IDを最後まで入力するか、消してください)"
                      : selectedExportColumns.size === 0
                        ? "1列以上選択してください"
                        : "現在の検索条件で選択列をCSV出力"
                  }
                >
                  <Download className="h-4 w-4" />
                  CSV出力
                </Button>
              </div>
            )}
          </>
          )}
        </div>
        <Button variant="primary"
          onClick={() => {
            // 手で開いたら、この画面の自動の開き直しは済んだことにする(×で控えを残して閉じた直後に開き直さない・@codex P2)。
            setNewDraftAutoOpened(true);
            setShowNewModal(true);
          }}
          className="whitespace-nowrap"
        >
          <Plus className="h-4 w-4" />
          新規物件登録
        </Button>
      </div>

      {showNewModal && (
        <NewPropertyModal
          draftScreen="new-property:properties"
          onClose={() => {
            setNewDraftAutoOpened(true);
            setShowNewModal(false);
          }}
        />
      )}

      <DmBatchConfirmModal open={dmConfirmOpen} onClose={() => setDmConfirmOpen(false)} />

      {/* まとめて変更の確認(件数と変更後の値・2026-12-09)。「変更する」で初めて送る。 */}
      {pendingBulk && pendingBulkText && (
        <ConfirmDialog
          title={pendingBulkText.title}
          message={pendingBulkText.message}
          confirmLabel="変更する"
          confirmVariant="primary"
          busy={bulkUpdating}
          onCancel={() => setPendingBulk(null)}
          onConfirm={() => {
            const change = pendingBulk;
            void handleBulkUpdate(change).finally(() => setPendingBulk(null));
          }}
        />
      )}

      {saleDmDialogOpen && (
        <SaleDmCreateCampaignDialog
          propertyCount={properties.filter((p) => selectedIds.has(p.id)).length}
          busy={creatingDm}
          onSubmit={handleCreateSaleDm}
          onClose={() => setSaleDmDialogOpen(false)}
        />
      )}

      {/* Filter bar (UI一貫性 第1弾: 検索窓を1本に統合・詳細条件は折りたたみ) */}
      <div className="mb-4 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
        {/* よく使う条件(常時表示): 検索・所有者で探す・リセット(絞り込み中だけ)。DM判断・担当者は詳細条件の中(画面すっきり化 第3回) */}
        <div className="flex flex-wrap items-center gap-3">
        <div id="property-list-search" className="relative flex-1 min-w-[240px]">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400 dark:text-gray-500" />
          <input
            type="text"
            placeholder="住所・物件名・地番・管理ID(例: id:120行)で一覧を絞り込み"
            title="管理IDの書き方: 「id:120行」(取込行)・「id:」+コピーした管理ID / ファイル単位は「受付帳.xlsx」「受付帳.xlsx:120」"
            value={searchAllDraft}
            onChange={(e) => handleUnifiedSearchChange(e.target.value)}
            className="w-full rounded-md border border-gray-300 py-2 pl-9 pr-3 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500"
          />
        </div>

        {/* 所有者で探す(@codex #404 R4 P1): 所有者名・電話は**この小窓だけ**が受け、
            POST の suggest のみに流れる=URL・property_list 監査に載らない。
            絞り込み窓と経路を分けることで、打ち間違い(候補0件)でも漏れない。 */}
        <div className="relative">
          <Button variant="secondary"
            onClick={() => {
              setOwnerSearchOpen((v) => {
                const next = !v;
                if (!next) {
                  setSuggestOpen(false);
                  setActiveSuggest(-1);
                }
                return next;
              });
            }}
            aria-expanded={ownerSearchOpen}
            title="所有者名・電話番号から物件を開く(一覧の絞り込みには使いません)"
          >
            所有者で探す{ownerSearchOpen ? " ▴" : " ▾"}
          </Button>
          {ownerSearchOpen && (
            <div className="absolute left-0 top-full z-50 mt-1 w-[360px] max-w-[90vw] rounded-md border border-gray-200 bg-white p-3 shadow-lg dark:border-gray-800 dark:bg-gray-900">
              <p className="mb-2 text-[11px] text-gray-500 dark:text-gray-400">
                所有者名・電話番号で候補を出し、選ぶと物件を開きます(一覧は絞りません)
              </p>
              <div className="relative">
                <input
                  type="text"
                  autoFocus
                  placeholder="所有者名・電話番号で検索"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown" && suggestResults.length > 0) {
                      e.preventDefault();
                      setSuggestOpen(true);
                      setActiveSuggest((i) => Math.min(i + 1, suggestResults.length - 1));
                      return;
                    }
                    if (e.key === "ArrowUp" && suggestOpen) {
                      e.preventDefault();
                      setActiveSuggest((i) => Math.max(i - 1, -1));
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setOwnerSearchOpen(false);
                      setSuggestOpen(false);
                      setActiveSuggest(-1);
                      return;
                    }
                    if (e.key === "Enter") {
                      e.preventDefault();
                      // ⚠候補が無い Enter は**何もしない**(この入力は絞り込みへ
                      //   一切流れない=打ち間違いの名前が URL/監査に残らない)。
                      if (suggestOpen && suggestResults.length > 0) {
                        const pick =
                          suggestResults[activeSuggest >= 0 ? activeSuggest : 0];
                        setOwnerSearchOpen(false);
                        setSuggestOpen(false);
                        setActiveSuggest(-1);
                        router.push(`/properties/${pick.id}`);
                      }
                    }
                  }}
                  onBlur={() => setSuggestOpen(false)}
                  onFocus={() => { if (suggestResults.length > 0) setSuggestOpen(true); }}
                  className="w-full rounded-md border border-gray-300 py-2 px-3 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500"
                />
                {suggestOpen && suggestResults.length > 0 && (
            <ul className="absolute left-0 top-full z-50 mt-1 w-full min-w-[320px] rounded-md border border-gray-200 bg-white shadow-lg dark:border-gray-800 dark:bg-gray-900">
              {suggestResults.map((item) => (
                <li key={item.id}>
                  {/* data-ui=raw: 検索候補の一覧の行全体が押せる面(ボタンの形ではない) */}
                  <button data-ui="raw"
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setSuggestOpen(false);
                      router.push(`/properties/${item.id}`);
                    }}
                    className={`flex w-full flex-col gap-0.5 px-3 py-2 text-left text-sm hover:bg-indigo-50 dark:hover:bg-gray-800 ${suggestResults[activeSuggest]?.id === item.id ? "bg-indigo-50 dark:bg-gray-800" : ""}`}
                  >
                    <div className="flex items-center gap-2">
                      <span className="flex-1 font-medium text-gray-800 truncate dark:text-gray-100"><HighlightText look="bold" text={displayHalfWidth(item.address)} terms={suggestBold} /></span>
                      <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${dmStatusStyles[item.dmStatus] ?? badgeIntentClass("neutral")}`}>
                        {DM_STATUS_LABELS[item.dmStatus] ?? item.dmStatus}
                      </span>
                    </div>
                    {item.importSource && (
                      <span className="font-mono text-[11px] text-gray-400 dark:text-gray-500">{item.importSource}</span>
                    )}
                    {item.owners
                      .filter((o) => o.name || o.phone || o.address || o.currentAddress)
                      .map((o, i) => (
                      // 17-A/Codex P2: suggestion 内の所有者PII(name/phone/address)を owner surface に。
                      // button 全体ではなく PII 行(div)のみを最小限で保護する（guard 側で button 祖先でも有効）。
                      <div
                        key={i}
                        className="flex flex-wrap gap-x-2 text-[11px] text-gray-500 dark:text-gray-400"
                        data-pii-protected
                        data-pii-surface="owner"
                      >
                        {o.name && <span><HighlightText look="bold" text={o.name} terms={suggestNameBold} /></span>}
                        {o.phone && <span><HighlightText look="bold" text={o.phone} terms={suggestBold} /></span>}
                        {/* ⚠現住所があるときは「実際に届く住所」を先に出す。
                            登記上だけを出すと、現住所で検索して当たった人が
                            別人に見えてしまう。 */}
                        {o.currentAddress && (
                          <span className="truncate">現住所: <HighlightText look="bold" text={displayHalfWidth(o.currentAddress)} terms={suggestBold} /></span>
                        )}
                        {o.address && (
                          <span className="truncate">
                            {o.currentAddress ? "登記上: " : ""}
                            <HighlightText look="bold" text={displayHalfWidth(o.address)} terms={suggestBold} />
                          </span>
                        )}
                      </div>
                    ))}
                  </button>
                </li>
              ))}
            </ul>
          )}
              </div>
            </div>
          )}
        </div>

        {/* リセットは絞り込み中だけ出す(画面すっきり化 第3回)。 */}
        {hasActiveFilter && (
        <Button variant="secondary"
          onClick={handleResetFilters}
          title="全フィルタをリセット"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          リセット
        </Button>
        )}

        <Button variant="secondary"
          onClick={toggleAdvanced}
          aria-expanded={advancedShown}
          aria-controls="property-list-advanced"
          title="種別・登記状況・日付などの詳細条件を開閉"
        >
          <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
          詳細条件{advancedFilterCount > 0 ? `（${advancedFilterCount}件適用中）` : ""}
          {advancedShown ? " ▴" : " ▾"}
        </Button>

        {/* 並び替え(従業員の指摘⑦ 2026-10-25): 絞り込みの「詳細条件」と同じ形のボタンが並んで見分けにくかった。
            折りたたみの外に出し、⇅の印と名前を付ける(詳細条件には絞り込みの印)。 */}
        <label className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-300">
          <ArrowUpDown className="h-4 w-4 text-gray-400 dark:text-gray-500" aria-hidden />
          <span className="whitespace-nowrap">並び替え</span>
          <select
            value={sort}
            onChange={(e) => {
              setSort(e.target.value);
              setPage(1);
            }}
            className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            aria-label="並び替え"
            title="一覧の並び順"
          >
            <option value="createdAt:desc">登録日 新しい順</option>
            <option value="createdAt:asc">登録日 古い順</option>
            <option value="updatedAt:desc">更新日 新しい順</option>
            <option value="updatedAt:asc">更新日 古い順</option>
            <option value="caseStatus:asc">案件ステータス順</option>
            <option value="address:asc">住所昇順</option>
            <option value="dmSendCount:asc">DM送信回数 少ない順</option>
            <option value="dmSendCount:desc">DM送信回数 多い順</option>
          </select>
        </label>
        </div>

        {/* 詳細条件(折りたたみ)。適用中はトグルに件数が出るので、畳んでいても
            「なぜ絞れているのか分からない」にはならない。 */}
        {/* 画面の動きの改善 P1b(M18): 伸び縮みで開閉。閉じている間も中身は作ったまま(inert=操作・読み上げから外す) */}
        <CollapsePanel open={advancedShown} id="property-list-advanced">
          <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-gray-100 pt-3 dark:border-gray-800">
        <select
          value={dmFilter}
          onChange={handleDmFilterChange}
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">DM判断: すべて</option>
          <option value="send">送付可</option>
          <option value="no_send">送付不可</option>
          <option value="hold">未判断</option>
        </select>

        <select
          value={assigneeFilter}
          onChange={handleFilterChange(setAssigneeFilter)}
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          title="担当者"
        >
          <option value="">担当者: すべて</option>
          {users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>

        <select
          value={typeFilter}
          onChange={handleFilterChange(setTypeFilter)}
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">種別: すべて</option>
          {PROPERTY_TYPE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        <select
          value={registryFilter}
          onChange={handleFilterChange(setRegistryFilter)}
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">登記状況: すべて</option>
          <option value="obtained">取得済</option>
          <option value="unconfirmed">未取得</option>
          <option value="scheduled">取得中</option>
        </select>

        <select
          value={sendCountMaxFilter}
          onChange={handleSendCountMaxChange}
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          title="DM送信回数で絞り込む"
        >
          <option value="">送信回数: すべて</option>
          <option value="0">未送信（0回）</option>
        </select>

        <label className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          <input
            type="checkbox"
            checked={warningOnly}
            onChange={(e) => {
              setWarningOnly(e.target.checked);
              setPage(1);
            }}
            className="rounded border-amber-300"
          />
          <AlertTriangle className="h-3.5 w-3.5" />
          警告ありのみ
          {warningPropertyCount > 0 && (
            <span className="rounded-full bg-amber-200 px-1.5 text-xs font-semibold">
              {warningPropertyCount}
            </span>
          )}
        </label>

        <label className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300">
          <input
            type="checkbox"
            checked={undeliverableOnly}
            onChange={(e) => {
              setUndeliverableOnly(e.target.checked);
              setPage(1);
            }}
            className="rounded border-red-300"
          />
          宛先不明のみ
        </label>

        <label
          className="flex items-center gap-1.5 whitespace-nowrap rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-900/20 dark:text-emerald-300"
          title="前回の送付から一定期間が過ぎていて、拒否・宛先不明・連絡ありの反響が付いていない物件だけを表示します。所有者が他の物件で拒否・宛先不明になっている場合も除きます。"
        >
          <input
            type="checkbox"
            checked={resendOnly}
            onChange={(e) => {
              const next = e.target.checked;
              setResendOnly(next);
              // 再送候補は「送る」かつ「送付記録が1件以上ある」物件が対象(設計§4-1/§4-2)。
              // ONにしたら DM状況 を「送る」に、送信回数の「未送信(0回)」は解除して、
              // 必ず0件になる組み合わせを画面から作れないようにする。
              if (next) {
                setDmFilter("send");
                setSendCountMaxFilter("");
              }
              setPage(1);
            }}
            className="rounded border-emerald-300"
          />
          再送候補のみ
        </label>

        <select
          value={caseFilter}
          onChange={handleFilterChange(setCaseFilter)}
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">案件ステータス: すべて</option>
          {CASE_STATUS_OPTIONS.map(({ value: v, label }) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>

        <select
          value={introductionRouteFilter}
          onChange={handleFilterChange(setIntroductionRouteFilter)}
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">導入ルート: すべて</option>
          {INTRODUCTION_ROUTE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        {/* 一括査定の会社(どの査定サイトから入った反響か・会社 / 不明・2026-11-30)。 */}
        <select
          value={bulkAssessmentSiteFilter}
          onChange={handleFilterChange(setBulkAssessmentSiteFilter)}
          aria-label="一括査定の会社"
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">一括査定の会社: すべて</option>
          {BULK_ASSESSMENT_SITE_FILTER_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        {/* 取扱区分(仲介 / 買取再販 / 未定・2026-11-04)。 */}
        <select
          value={businessTypeFilter}
          onChange={handleFilterChange(setBusinessTypeFilter)}
          aria-label="取扱区分"
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">取扱区分: すべて</option>
          {PROPERTY_BUSINESS_TYPE_FILTER_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        {/* 除外申請(査定サイトへの課金除外の申し出・2026-10-24)。 */}
        <select
          value={leadExclusionFilter}
          onChange={handleFilterChange(setLeadExclusionFilter)}
          aria-label="除外申請"
          className="rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
          <option value="">除外申請: すべて</option>
          {LEAD_EXCLUSION_FILTER_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        {/* スマホ幅では日付欄を次の行へ折り返す(画面からはみ出さない・実機確認 2026-10-28)。 */}
        <label className="flex max-w-full flex-wrap items-center gap-1 text-sm text-gray-600 dark:text-gray-300">
          <span className="shrink-0 whitespace-nowrap">更新日:</span>
          <input
            type="date"
            value={updatedFromFilter}
            onChange={handleFilterChange(setUpdatedFromFilter)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            title="更新日（開始）"
          />
          <span className="text-gray-400 dark:text-gray-500">〜</span>
          <input
            type="date"
            value={updatedToFilter}
            onChange={handleFilterChange(setUpdatedToFilter)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            title="更新日（終了）"
          />
          {dateRangeInvalid && (
            <span className="ml-1 text-xs text-amber-600 dark:text-amber-400">開始日が終了日より後です</span>
          )}
        </label>
          </div>
        </CollapsePanel>
        {/* 詳細条件ここまで */}
      </div>

      {/* Error */}
      {inlineNotice && (
        <div role="alert" className="mb-4 flex items-start justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <span>担当者: {inlineNotice}</span>
          <Button variant="ghost" size="sm" onClick={() => setInlineNotice(null)} className="shrink-0 text-amber-900 dark:text-amber-200">
            閉じる
          </Button>
        </div>
      )}
      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
          {error}
          <Button variant="ghost" size="sm"
            onClick={fetchProperties}
            className="ml-2 underline hover:no-underline text-red-800 dark:text-red-300"
          >
            再試行
          </Button>
        </div>
      )}

      {/* 選ぶ前の案内(画面すっきり化 第3回): まとめて行う操作は、物件を選んだときに出る帯の中にある。 */}
      {/* ⚠使えない操作の名前は出さない(権限・設定は帯の中のボタンと同じ条件)。 */}
      {/* 画面の動きの改善 P3-2: 帯は画面の下に出るので、選んでいる間もこの行は残して文だけ替える(表を上下にずらさない)。 */}
      {properties.length > 0 && (
        <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
          {selectedIds.size === 0 ? (
            <>
              物件を選ぶと、
              {[
                ...(canCreateDm && capabilities?.saleDmPrintReady ? ["売却DMの作成"] : []),
                ...(canBulkRegistry && capabilities?.registryPurchase ? ["謄本の一括取得"] : []),
                "まとめて変更",
              ].join("・")}
              ができます
            </>
          ) : (
            "選んだ物件の操作は、画面の下の帯にあります"
          )}
          <span className="hidden md:inline">（Shift を押しながら選ぶと、間の物件もまとめて選べます）</span>
        </p>
      )}

      {/* Bulk delete result */}
      {bulkDeleteResult && (
        <div
          className={`mb-4 rounded-lg border p-3 text-sm ${
            bulkDeleteResult.failureCount === 0
              ? "border-green-200 bg-green-50 text-green-800 dark:border-green-800 dark:bg-green-950/40 dark:text-green-300"
              : "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
          }`}
        >
          <div className="flex items-center justify-between">
            <div>
              一括削除結果: 成功 <b>{bulkDeleteResult.successCount}</b> 件 / 失敗{" "}
              <b>{bulkDeleteResult.failureCount}</b> 件
            </div>
            <Button variant="ghost" size="sm"
              onClick={() => setBulkDeleteResult(null)}
              className="underline hover:no-underline text-inherit dark:text-inherit"
            >
              閉じる
            </Button>
          </div>
          {bulkDeleteResult.failures.length > 0 && (
            <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-auto pl-5 text-xs">
              {bulkDeleteResult.failures.map((f) => (
                <li key={f.id}>
                  <span className="font-medium">{displayHalfWidth(f.address)}</span>
                  <span className="ml-2 text-amber-700">{f.reason}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Table (PC のみ: md: 以上) */}
      <div onClickCapture={rememberRow} className="hidden md:block overflow-x-auto rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900">
        {loading && !sortSliding ? (
          <SkeletonRows rows={8} label="物件を読み込み中" />
        ) : (
          // 画面の動きの改善 P3-1: マウスの位置に十字の色(M53)・見出しで並び替えた読み直しの間は薄く(M23)
          <table {...TABLE_CROSSHAIR} aria-busy={loading || undefined} className={`w-full text-left text-sm${loading ? " opacity-60" : ""}`}>
            <thead className="border-b border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-900">
              <tr>
                {/* 画面の動きの改善 P3-1(M57): 横に動かしても、チェックの箱と住所の列は左に残す(発注者決定 2026-12-21)。 */}
                <th className={`whitespace-nowrap px-2 py-3 ${STICKY_CHECK} bg-gray-50 dark:bg-gray-900`}>
                  <input
                    type="checkbox"
                    checked={
                      properties.length > 0 &&
                      selectedIds.size === properties.length
                    }
                    onChange={toggleSelectAll}
                    className="rounded border-gray-300"
                  />
                </th>
                <th className="whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300">
                  種別
                </th>
                <th className="whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300">
                  問い合わせ者／所有者
                </th>
                <th aria-sort={ariaSortOf(sort, "address")} className={`whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300 ${STICKY_ADDRESS} bg-gray-50 dark:bg-gray-900`}>
                  <SortHeader label="住所" active={ariaSortOf(sort, "address")} onSort={() => sortByHeader("address")} />
                </th>
                <th className="whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300">
                  地番
                </th>
                <th className="whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300">
                  登記状況
                </th>
                <th className="whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300">
                  DM判断
                </th>
                <th aria-sort={ariaSortOf(sort, "caseStatus")} className={`whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300`}>
                  <SortHeader label="案件状況" active={ariaSortOf(sort, "caseStatus")} onSort={() => sortByHeader("caseStatus")} />
                </th>
                <th className="whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300">
                  担当者
                </th>
                <th aria-sort={ariaSortOf(sort, "createdAt")} className={`whitespace-nowrap px-4 py-3 font-medium text-gray-600 dark:text-gray-300`}>
                  <SortHeader label="登録日" active={ariaSortOf(sort, "createdAt")} onSort={() => sortByHeader("createdAt")} />
                </th>
                <th className="whitespace-nowrap px-2 py-3 font-medium text-gray-600 dark:text-gray-300">
                  操作
                </th>
              </tr>
            </thead>
            <tbody ref={tableBodyRef} className="divide-y divide-gray-100 dark:divide-gray-800">
              {visibleProperties.map((property) => {
                const warning = warningsByProperty.get(property.id);
                return (
                <tr
                  key={property.id}
                  data-pm-row={property.id}
                  className="group cursor-pointer transition-colors hover:bg-gray-50 dark:hover:bg-gray-800"
                  onClick={(e) => {
                    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                    if ((e.target as HTMLElement).closest("a, button, input, label, select, textarea")) return;
                    router.push(`/properties/${property.id}`);
                  }}
                >
                  <td className={`whitespace-nowrap px-2 py-3 ${STICKY_CHECK} ${STICKY_ROW_BG}`} onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selectedIds.has(property.id)}
                      onMouseDown={preventShiftTextSelect}
                      onChange={(e) => toggleSelect(property.id, changeHadShift(e))}
                      className="rounded border-gray-300"
                    />
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <Link
                      href={`/properties/${property.id}`}
                      className="text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      {PROPERTY_TYPE_LABELS[property.propertyType] ??
                        property.propertyType}
                    </Link>
                  </td>
                  <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-200">
                    {/* 17-A: 所有者名 PII を copy/cut/contextmenu 抑止＋監査の対象に含める。
                        行全体ではなく所有者名セルの表示範囲のみ最小限で囲む。 */}
                    {/* 問い合わせ者があればそれを、無ければ所有者を出し、札(問合せ/所有者)で見分ける。
                        owner の面で囲むのは部品の中(InquirerOrOwnerNames)。 */}
                    <InquirerOrOwnerNames
                      inquirerName={property.inquirerName}
                      ownerNames={property.ownerNames}
                    />
                  </td>
                  <td className={`px-4 py-3 ${STICKY_ADDRESS} ${STICKY_ROW_BG}`}>
                    {warning && (
                      <span
                        title={warning.messages.join("\n")}
                        className={`mr-2 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold align-middle ${
                          warning.severity === "error"
                            ? badgeIntentClass("error")
                            : badgeIntentClass("warning")
                        }`}
                      >
                        <AlertTriangle className="h-3 w-3" />
                        {warning.severity === "error" ? "要対応" : "警告"}
                        {warning.messages.length > 1 && (
                          <span>×{warning.messages.length}</span>
                        )}
                      </span>
                    )}
                    <Link
                      href={`/properties/${property.id}`}
                      className="hover:text-indigo-600"
                    >
                      {property.buildingName && (
                        <span className="block font-medium text-gray-900 dark:text-gray-100">
                          <HighlightText text={property.buildingName} terms={searchHighlight} />
                        </span>
                      )}
                      <HighlightText text={displayHalfWidth(property.address)} terms={searchHighlight} />
                    </Link>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {property.lotNumber != null ? <HighlightText text={displayHalfWidth(property.lotNumber)} terms={searchHighlight} /> : "-"}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <StatusBadge
                      intent={REGISTRY_STATUS_INTENT[property.registryStatus] ?? "neutral"}
                    >
                      {REGISTRY_STATUS_LABELS[property.registryStatus] ??
                        property.registryStatus}
                    </StatusBadge>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <StatusBadge
                      intent={DM_STATUS_INTENT[property.dmStatus] ?? "neutral"}
                    >
                      {DM_STATUS_LABELS[property.dmStatus] ??
                        property.dmStatus}
                    </StatusBadge>
                    {(property.dmSentCount ?? 0) > 0 && (
                      <span className="ml-1 inline-block rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-600 dark:bg-gray-800 dark:text-gray-300" title="DM送信回数">
                        送信{property.dmSentCount}回
                      </span>
                    )}
                    {/* 返送(宛先不明)連動で立った dmUndeliverableAt の可視化 + 手動解除(write 権限時) */}
                    {property.dmUndeliverableAt && (
                      <span className="ml-1 inline-flex items-center gap-1">
                        <span className="inline-block rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700 dark:bg-red-900/40 dark:text-red-300">
                          宛先不明
                        </span>
                        {canWriteProperty && (
                          <Button variant="secondary" size="sm"
                            onClick={() => handleClearUndeliverable(property.id)}
                            disabled={clearingUndelivId === property.id}
                            aria-label="宛先不明を解除"
                          >
                            解除
                          </Button>
                        )}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className="text-xs text-gray-600 dark:text-gray-300">
                      {CASE_STATUS_LABELS[property.caseStatus] ??
                        property.caseStatus}
                    </span>
                    {/* 除外申請中 N日(7日以上は赤で「運営に確認」)・除外済・除外不可。 */}
                    <LeadExclusionListBadge
                      status={property.leadExclusionStatus}
                      requestedOn={property.leadExclusionRequestedAt}
                      today={todayJst}
                    />
                    {/* 契約予定・契約完了・決済完了の物件だけ、契約/決済の日付を2行目に添える(未定は「未定」)。 */}
                    {caseDatesSummary(property.caseStatus, property.contractPlannedOn ?? null, property.settlementPlannedOn ?? null) && (
                      <span className="block text-[11px] text-gray-500 dark:text-gray-400">
                        {caseDatesSummary(property.caseStatus, property.contractPlannedOn ?? null, property.settlementPlannedOn ?? null)}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <InlineEditCell
                      label="担当者"
                      display={property.assignee?.name ?? "-"}
                      initial={property.assignedTo ?? ""}
                      canEdit={canInlineEditPropertyRow({ canWriteProperty, usersReady: users.length > 0, me, row: property })}
                      onSave={(v) => saveAssigneeInline(property, v)}
                      renderEditor={({ value, setValue, onKeyDown, disabled }) => (
                        <select
                          autoFocus
                          aria-label="担当者"
                          value={value}
                          disabled={disabled}
                          onChange={(e) => setValue(e.target.value)}
                          onKeyDown={onKeyDown}
                          className="rounded-md border border-gray-300 px-2 py-1 text-sm dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                        >
                          <option value="">(未設定)</option>
                          {property.assignee && !users.some((u) => u.id === property.assignee?.id) && (
                            <option value={property.assignee.id}>{property.assignee.name}</option>
                          )}
                          {users.map((u) => (
                            <option key={u.id} value={u.id}>{u.name}</option>
                          ))}
                        </select>
                      )}
                    />
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-gray-500 dark:text-gray-400">
                    {property.createdAt ? new Date(property.createdAt).toLocaleDateString("ja-JP") : "-"}
                    {/* 更新日は2行目に小さく残す(更新日での絞り込み・並べ替えも残っている)。 */}
                    <span className="block text-[11px] text-gray-400 dark:text-gray-500">
                      更新 {new Date(property.updatedAt).toLocaleDateString("ja-JP")}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-2 py-3" onClick={(e) => e.stopPropagation()}>
                    {canDeleteProperty && (
                      <Button variant="ghost" size="sm"
                        title="この物件を削除"
                        disabled={deletingId === property.id}
                        onClick={() => handleDelete(property.id, property.address)}
                        className="text-red-600 hover:text-red-700 dark:text-red-400"
                      >
                        {deletingId === property.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Trash2 className="h-4 w-4" />
                        )}
                      </Button>
                    )}
                  </td>
                </tr>
                );
              })}
              {visibleProperties.length === 0 && !loading && (
                <tr>
                  <td
                    colSpan={11}
                    className="px-4 py-8 text-center text-gray-500 dark:text-gray-400"
                  >
                    {warningOnly
                      ? "警告ありの物件はありません"
                      : "該当する物件が見つかりません"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* Card list (モバイル専用: md: 未満) */}
      <div onClickCapture={rememberRow} className="md:hidden mt-2 flex flex-col gap-3">
        {loading ? (
          <SkeletonRows rows={8} label="物件を読み込み中" />
        ) : visibleProperties.length === 0 ? (
          <div className="rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900 px-4 py-8 text-center text-gray-500 dark:text-gray-400 text-sm">
            {warningOnly
              ? "警告ありの物件はありません"
              : "該当する物件が見つかりません"}
          </div>
        ) : (
          visibleProperties.map((property) => {
            // 問い合わせ者があればそれを、無ければ所有者を出す(見出しで見分ける)。
            const ownerCol = ownerColumnDisplay(property.inquirerName, property.ownerNames);
            const owners = ownerCol.names;
            const OWNER_PREVIEW = 3;
            const hasMore = owners.length > OWNER_PREVIEW;
            const isExpanded = expandedOwners.has(property.id);
            const visibleOwners = isExpanded ? owners : owners.slice(0, OWNER_PREVIEW);
            return (
              <div
                key={property.id}
                data-pm-row={property.id}
                className="rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900 cursor-pointer transition-colors hover:bg-gray-50 dark:hover:bg-gray-800"
                onClick={(e) => {
                  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  if ((e.target as HTMLElement).closest("a, button, input, label, select, textarea")) return;
                  router.push(`/properties/${property.id}`);
                }}
              >
                {/* カード上部: チェックボックス + 種別 + 住所 */}
                <div className="flex items-start gap-3 px-4 pt-4 pb-2">
                  <div
                    className="mt-0.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={selectedIds.has(property.id)}
                      onMouseDown={preventShiftTextSelect}
                      onChange={(e) => toggleSelect(property.id, changeHadShift(e))}
                      className="rounded border-gray-300"
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <Link href={`/properties/${property.id}`} className="block">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
                          {PROPERTY_TYPE_LABELS[property.propertyType] ?? property.propertyType}
                        </span>
                      </div>
                      {property.buildingName && (
                        <p className="text-sm font-medium text-gray-900 dark:text-gray-100 break-all">
                          <HighlightText text={property.buildingName} terms={searchHighlight} />
                        </p>
                      )}
                      <p className="text-sm text-gray-900 dark:text-gray-100 break-all">
                        <HighlightText text={displayHalfWidth(property.address)} terms={searchHighlight} />
                      </p>
                    </Link>
                  </div>
                </div>

                {/* 所有者 */}
                <div className="px-4 pb-2">
                  <p className="text-xs font-medium text-gray-600 dark:text-gray-300 mb-1">
                    {ownerCol.kind === "inquirer" ? "問い合わせ者" : "所有者"}
                  </p>
                  <div
                    data-pii-protected
                    data-pii-surface="owner"
                  >
                    {owners.length === 0 ? (
                      <span className="text-sm text-gray-500 dark:text-gray-400">—</span>
                    ) : (
                      <>
                        {visibleOwners.map((name, i) => (
                          <p key={i} className="text-sm text-gray-900 dark:text-gray-100">
                            {name}
                          </p>
                        ))}
                        {hasMore && (
                          <Button variant="ghost" size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedOwners((prev) => {
                                const next = new Set(prev);
                                if (next.has(property.id)) next.delete(property.id);
                                else next.add(property.id);
                                return next;
                              });
                            }}
                            className="mt-1 min-h-[44px] text-indigo-600 dark:text-indigo-400"
                          >
                            {isExpanded
                              ? "▴ 折りたたむ"
                              : `他${owners.length - OWNER_PREVIEW}名 ▾`}
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* 状況: 登記 / DM / 案件 */}
                <div className="px-4 pb-4 flex flex-wrap items-center gap-2">
                  <StatusBadge
                    intent={REGISTRY_STATUS_INTENT[property.registryStatus] ?? "neutral"}
                  >
                    {REGISTRY_STATUS_LABELS[property.registryStatus] ?? property.registryStatus}
                  </StatusBadge>
                  <StatusBadge
                    intent={DM_STATUS_INTENT[property.dmStatus] ?? "neutral"}
                  >
                    {DM_STATUS_LABELS[property.dmStatus] ?? property.dmStatus}
                  </StatusBadge>
                  {(property.dmSentCount ?? 0) > 0 && (
                    <span className="inline-block rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-600 dark:bg-gray-800 dark:text-gray-300" title="DM送信回数">
                      送信{property.dmSentCount}回
                    </span>
                  )}
                  {/* 宛先不明バッジ + 手動解除(モバイルカードでも表示・write 権限時にボタン) */}
                  {property.dmUndeliverableAt && (
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700 dark:bg-red-900/40 dark:text-red-300">
                        宛先不明
                      </span>
                      {canWriteProperty && (
                        <Button variant="secondary" size="sm"
                          onClick={() => handleClearUndeliverable(property.id)}
                          disabled={clearingUndelivId === property.id}
                          aria-label="宛先不明を解除"
                        >
                          解除
                        </Button>
                      )}
                    </span>
                  )}
                  <span className="text-xs text-gray-600 dark:text-gray-300">
                    {CASE_STATUS_LABELS[property.caseStatus] ?? property.caseStatus}
                  </span>
                  <LeadExclusionListBadge
                    status={property.leadExclusionStatus}
                    requestedOn={property.leadExclusionRequestedAt}
                    today={todayJst}
                  />
                  {caseDatesSummary(property.caseStatus, property.contractPlannedOn ?? null, property.settlementPlannedOn ?? null) && (
                    <span className="text-[11px] text-gray-500 dark:text-gray-400">
                      {caseDatesSummary(property.caseStatus, property.contractPlannedOn ?? null, property.settlementPlannedOn ?? null)}
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Pagination(共通部品・第2弾⑨)。busy=loading で読み込み中の連打を防ぐ。 */}
      <Pagination
        className="mt-4 pb-8"
        page={page}
        totalPages={pagination.totalPages}
        total={pagination.total}
        pageSize={pagination.limit}
        busy={loading}
        onPrev={() => setPage((p) => Math.max(1, p - 1))}
        onNext={() => setPage((p) => p + 1)}
      />

      {/* Bulk action bar
          画面の動きの改善 P3-2(M22): 物件を選ぶと、画面の下から帯が上がり、下に残る(写真タブの選択の帯と同じ形)。
          中のボタン・確認・権限は今までのまま。選んだ件数を大きく出し、変わるたびに数字を弾ませる(ボタンの
          保存できた印と同じ動き)。右下に浮かぶボタン(上へ戻る・すぐ移る)に重ならないよう右を空ける。
          視差効果を減らす人には動かさない(帯と件数はそのまま出る)。 */}
      {selectedIds.size > 0 && (
        <div
          role="region"
          aria-label="選んだ物件の操作"
          data-pm-bulk-bar=""
          className="sticky bottom-2 z-20 mr-14 mb-2 flex flex-wrap items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3 shadow-lg animate-pm-sheet-in motion-reduce:animate-none dark:border-blue-800 dark:bg-blue-950"
        >
          <span aria-live="polite" aria-atomic="true" className="text-sm font-medium text-blue-800 dark:text-blue-300">
            <span key={selectedIds.size} className="inline-block text-2xl font-bold leading-none tabular-nums animate-pm-pop motion-reduce:animate-none">
              {selectedIds.size}
            </span>{" "}
            件選択中
          </span>
          {/* 権限(canCreateDm)に加え、文面生成が設定済み(capabilities.saleDmPrintReady)のときだけ出す。
              未設定だと押しても 503 になるため導線自体を隠す。 */}
          {canCreateDm && capabilities?.saleDmPrintReady && (
            // 画面の動きの改善 P1b(M50): 検索語が入力途中で押せないときは、押すと理由を出して検索窓を光らせる
            //   (理由の文は今の title と同じ)。作成中・読み込み中は今までどおり本当に押せない。
            <ReasonButton variant="secondary"
              onClick={openCreateSaleDm}
              disabled={creatingDm || loading || selectedIds.size === 0 || searchPending}
              disabledReason={
                searchPending && !creatingDm && !loading && selectedIds.size > 0
                  ? "検索語が入力途中です(管理IDを最後まで入力するか、消してください)"
                  : null
              }
              reasonTargetId="property-list-search"
              // 帯は画面の下に残るので、理由の文は上に出す(下に出すと画面の外で切れる)。
              reasonPlacement="above"
              className="whitespace-nowrap"
              title={
                searchPending
                  ? "検索語が入力途中です(管理IDを最後まで入力するか、消してください)"
                  : "チェックした物件から売却DM下書きを作成(住所が無い物件は自動で除外)"
              }
            >
              {creatingDm ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              売却DMを作成{selectedIds.size > 0 ? `（${selectedIds.size}件）` : ""}
            </ReasonButton>
          )}
          {/* 謄本の一括取得。権限(registry:auto_fetch)に加え、有料取得が使える設定
              (capabilities.registryPurchase=課金スイッチ+校正)のときだけ出す。休眠中は隠す。 */}
          {canBulkRegistry && capabilities?.registryPurchase && (
            <RegistryBulkFetchButton
              propertyIds={properties
                .filter((p) => selectedIds.has(p.id))
                .map((p) => p.id)}
              disabled={loading || selectedIds.size === 0 || searchPending}
            />
          )}
          <select
            disabled={bulkUpdating || searchPending}
            onChange={(e) => askBulkUpdate(e, (v) => ({ caseStatus: v }))}
            aria-label="案件ステータスをまとめて変更"
            className="rounded-md border border-gray-300 px-2 py-1 text-xs"
          >
            <option value="">案件ステータス変更...</option>
            {CASE_STATUS_OPTIONS.map(({ value: v, label }) => (
              <option key={v} value={v}>{label}</option>
            ))}
          </select>
          <select
            disabled={bulkUpdating || searchPending}
            onChange={(e) => askBulkUpdate(e, (v) => ({ dmStatus: v }))}
            aria-label="DM判断をまとめて変更"
            className="rounded-md border border-gray-300 px-2 py-1 text-xs"
          >
            <option value="">DM判断変更...</option>
            <option value="send">送付可</option>
            <option value="no_send">送付不可</option>
            <option value="hold">未判断</option>
          </select>
          {/* 担当者の振り分け(従業員の指摘⑨ 2026-10-25)。Excel などで取り込んだ物件にまとめて付ける。
              API(bulk-update の assignedTo)は前からあった。null=担当者を外す。 */}
          <select
            disabled={bulkUpdating || searchPending}
            onChange={(e) => askBulkUpdate(e, (v) => ({ assignedTo: v === BULK_UNASSIGN ? null : v }))}
            aria-label="担当者をまとめて変更"
            className="rounded-md border border-gray-300 px-2 py-1 text-xs"
          >
            <option value="">担当者変更...</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>{u.name}</option>
            ))}
            <option value={BULK_UNASSIGN}>担当者なしにする</option>
          </select>
          {canDeleteProperty && (
          <Button variant="danger" size="sm"
            disabled={bulkDeleting || bulkUpdating || searchPending}
            onClick={handleBulkDelete}
          >
            {bulkDeleting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            選択した物件を削除
          </Button>
          )}
          <Button variant="ghost" size="sm"
            onClick={() => setSelectedIds(new Set())}
            disabled={bulkDeleting}
            className="ml-auto"
          >
            選択解除
          </Button>
        </div>
      )}
    </div>
  );
}
