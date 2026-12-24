"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BarChart3, Calculator, Copy, PanelRight } from "lucide-react";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton, SkeletonRows } from "@/components/ui/skeleton";
import { useNotices } from "@/components/notifications/notice-provider";
import { Tabs, tabPanelProps } from "@/components/ui/tabs";
import DealBasicPanel from "@/components/deals/deal-basic-panel";
import DealMailboxPanel from "@/components/deals/deal-mailbox-panel";
import DealDeliveryBoxPanel from "@/components/deals/deal-delivery-box-panel";
import DealKeysPanel from "@/components/deals/deal-keys-panel";
import DealPropertyPanel from "@/components/deals/deal-property-panel";
import DealPartiesPanel from "@/components/deals/deal-parties-panel";
import DealMoneyPanel from "@/components/deals/deal-money-panel";
import DealSettlementPanel from "@/components/deals/deal-settlement-panel";
import DealPaymentsPanel from "@/components/deals/deal-payments-panel";
import { EMPTY_BANK_ACCOUNT } from "@/lib/deals/schemas";
import DealOcPanel from "@/components/deals/deal-oc-panel";
import DealDocumentsPanel from "@/components/deals/deal-documents-panel";
import DealPropertySide from "@/components/deals/deal-property-side";
import DealAttachmentsPanel from "@/components/deals/deal-attachments-panel";
import HistoryTimeline from "@/components/history-timeline/history-timeline";
import { DealRegistryRights } from "@/components/deals/deal-registry-rights";
import { DealCrosscheck } from "@/components/deals/deal-crosscheck";
import { DealSchedule } from "@/components/deals/deal-schedule";
import { DealDocLinks } from "@/components/deals/deal-doc-links";
import { DealResaleSide } from "@/components/deals/deal-resale-side";
import { DealDeleteButton } from "@/components/deals/deal-delete-button";
import { dealsApi, errorText, type DealDetailResponse, type DealOptions, type UserOption } from "@/lib/deals/client";
import type { DealCalc } from "@/lib/deals/calc/deal-calc";
import { MONEY_OVERRIDE_KEYS, SETTLEMENT_OVERRIDE_KEYS, pickOverrides } from "@/lib/deals/money-forms";
import { DEAL_BUSINESS_TYPE_LABELS, DEAL_STATUS_LABELS } from "@/lib/deals/constants";
import { dealTitle } from "@/lib/deals/deal-title";
import { sellerNameMismatch, type CrosscheckResult } from "@/lib/deals/crosscheck";
// 横の物件の編集が鍵のヘッダを送るので、合言葉の一生をこの画面でも持つ。
import { useEditScreenToken } from "@/hooks/use-edit-screen-token";
import { useWideScreen } from "@/hooks/use-wide-screen";
import { useEditedFields } from "@/hooks/use-saved-flash";
import { UnsavedMark } from "@/components/ui/unsaved-mark";
import { DealRemoteUpdateBand, useDealRemoteVersion } from "@/components/deals/deal-remote-update-band";
import { dealRevision } from "@/lib/deals/remote-version-watch";

// 「書類」=発行した書類の履歴(設計 §5・段3で追加)。
const DEAL_TABS = [
  { key: "basic", label: "基本" },
  { key: "property", label: "物件" },
  { key: "parties", label: "当事者" },
  { key: "money", label: "金額・費用" },
  { key: "settlement", label: "精算" },
  // お金ごとの払い方(現金・振込)と振込先(2026-11-16 発注者)。
  { key: "payments", label: "お金の受け渡し" },
  { key: "oc", label: "OC" },
  { key: "documents", label: "書類" },
  // 物件の添付ファイル(この取引の分から出す・2026-11-04 案A)。物件を開ける人だけ。
  { key: "attachments", label: "添付" },
  { key: "timeline", label: "経緯" },
] as const;
const HEADER_LINK_CLS =
  "inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800";
type DealTabKey = (typeof DEAL_TABS)[number]["key"];

/**
 * 画面の動きの改善 P2(M10・M12): 保存のまとまり(data-pm-save-scope)と、それが入っているタブ。
 * 保存していない変更があるタブの名前に「未保存」の印を付ける。
 */
const SAVE_SCOPE_TAB: Record<string, DealTabKey> = {
  basic: "basic",
  property: "property",
  mailbox: "property",
  keys: "property",
  deliveryBox: "property",
  parties: "parties",
  money: "money",
  settlement: "settlement",
  payments: "payments",
  oc: "oc",
};

/** 未保存の変更があるタブ(純関数)。 */
function dirtyDealTabs(dirtyScopes: readonly string[]): Set<DealTabKey> {
  const out = new Set<DealTabKey>();
  for (const scope of dirtyScopes) {
    const tab = SAVE_SCOPE_TAB[scope];
    if (tab) out.add(tab);
  }
  return out;
}

/**
 * 取引の詳しい画面。パネルは全部描いて、選んでいないタブは hidden で隠す(タブを替えても入力が消えない・M3)。
 * 各パネルの key は「そのパネルが表すデータ」の JSON。ほかのパネルの保存で版が変わっても作り直さない=打ちかけが残る。
 */
export default function DealDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  useEditScreenToken();
  const [data, setData] = useState<DealDetailResponse | null>(null);
  const [caseStatusNotChanged, setCaseStatusNotChanged] = useState(false);
  const [calc, setCalc] = useState<DealCalc | null>(null);
  // お金の受け渡しを保存した直後か(部品が作り直されても「保存しました」を残す・2026-12-01)。
  const [paymentsJustSaved, setPaymentsJustSaved] = useState(false);
  const [options, setOptions] = useState<DealOptions | null>(null);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [selected, setSelected] = useState<DealTabKey>("basic");
  const [sideRequested, setSideRequested] = useState(false);
  // 当事者タブでは所有者を自動で横に出す。閉じたら、押して開くまで出さない。
  const [partiesSideClosed, setPartiesSideClosed] = useState(false);
  const [sideEditing, setSideEditing] = useState(false);
  // 外から横の編集を開く合図(0=頼んでいない)。
  const [sideEditRequest, setSideEditRequest] = useState(0);
  const [crosscheckResult, setCrosscheckResult] = useState<CrosscheckResult | null>(null);
  const wideScreen = useWideScreen();
  const [error, setError] = useState<string | null>(null);
  const [calcError, setCalcError] = useState<string | null>(null);
  // 書類を発行したら照合を読み直す。
  const [issuedTick, setIssuedTick] = useState(0);
  const [docLinkTick, setDocLinkTick] = useState(0);
  const { toast } = useNotices();
  // 画面の動きの改善 P2(M10・M12): 直した欄の色付けと「未保存」の印(読み直した内容=data で光らせる)。
  const { rootRef: editedRootRef, dirtyScopes, markSaved } = useEditedFields(data);
  // 画面の動きの改善 P7(M63): ほかで更新されたら上に帯を出す(知らせるだけ・保存の守りは版の番号の 409 のまま)。
  const remoteUpdated = useDealRemoteVersion(id, data ? dealRevision(data.deal.version, data.deal.parties) : null);
  // 帯の「読み直す」は打ちかけを捨てて作り直す(保存のあとの読み直しは打ちかけを残す=別の道・@codex #907 P2)。
  // 残すと、ほかの人が直した欄を自分の古い値で、409 なしに上書きしてしまう(新しい版の番号で保存するため)。
  const [reloadEpoch, setReloadEpoch] = useState(0);

  /** 取引と計算は別々に読み直す。計算だけ失敗しても取引(版の番号)は新しくする(最終レビュー M-3)。 */
  const loadCalc = useCallback(async () => {
    try {
      setCalc((await dealsApi.calc(id)).calc);
      setCalcError(null);
    } catch (e) {
      // 古い計算(前の金額・お支払額)を今の結果として出さない(@codex 3巡目)。
      setCalc(null);
      setCalcError(`計算を読み込めませんでした: ${errorText(e)}`);
    }
  }, [id]);

  const reload = useCallback(async () => {
    try {
      setData(await dealsApi.get(id));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
    await loadCalc();
  }, [id, loadCalc]);
  // M63: 帯の「読み直す」(打ちかけを捨てて作り直す・上の reloadEpoch の説明)。
  // ⚠新しい値と作り直しは同じときに入れる(計算の読み込みを待ってから作り直すと、その間に打った値が消える・@codex #907 P2)。
  const reloadDiscardingDrafts = useCallback(async () => {
    try {
      const next = await dealsApi.get(id);
      setData(next);
      setError(null);
      setReloadEpoch((n) => n + 1);
    } catch (e) {
      setError(errorText(e));
      return;
    }
    await loadCalc();
  }, [id, loadCalc]);

  /**
   * 画面の動きの改善 P1a(M02): タブの保存が終わったら右下に短く知らせる(4秒で消える)。
   * 保存のあとパネルは作り直されるので、知らせは画面が持つ。⚠文に取引名・名前・住所は入れない。
   * 基本タブはボタンが「保存しました」に変わる・お金の受け渡しタブは自分で「保存しました」を出すので使わない。
   */
  const savedThenReload = useCallback(
    (what: string, scope: string | null) => async () => {
      // scope=null は、開いた欄の保存ではない変更(未保存の印・覚えた値をそのままにする)。
      if (scope) markSaved(scope);
      toast({ tone: "green", icon: "check", title: `${what}を保存しました` });
      await reload();
    },
    [toast, reload, markSaved],
  );
  /** 知らせを自分で出すタブ(基本・お金の受け渡し)の保存のあと。 */
  const markThenReload = useCallback(
    (scope: string) => async () => {
      markSaved(scope);
      await reload();
    },
    [reload, markSaved],
  );

  useEffect(() => {
    dealsApi.get(id).then(setData).catch((e) => setError(errorText(e)));
    dealsApi.calc(id).then((c) => setCalc(c.calc)).catch((e) => setCalcError(`計算を読み込めませんでした: ${errorText(e)}`));
    dealsApi.options().then(setOptions).catch(() => {});
    dealsApi.users().then((r) => setUsers(r.data)).catch(() => {});
  }, [id]);

  if (!data) {
    return error ? (
      <p className="p-6 text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>
    ) : (
      // 画面の動きの改善 P1a(M04): 読み込み中は、題名・照合・タブ・中身の形を先に出す。
      <div className="mx-auto max-w-4xl space-y-5" data-testid="deal-detail-skeleton">
        <div className="space-y-2">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
        <Skeleton className="h-20 w-full" />
        <div className="flex gap-4 border-b border-gray-200 pb-2 dark:border-gray-800">
          {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-4 w-14" />)}
        </div>
        <SkeletonRows rows={6} label="取引を読み込み中" />
      </div>
    );
  }
  const { deal } = data;
  const propertyId = data.canOpenProperty && deal.propertyId ? deal.propertyId : null;
  const dirtyTabs = dirtyDealTabs(dirtyScopes);
  const tabs = DEAL_TABS.filter((t) => (deal.hasOc || t.key !== "oc") && (propertyId !== null || t.key !== "attachments")).map((t) =>
    dirtyTabs.has(t.key)
      ? {
          key: t.key,
          label: (
            <>
              {t.label}
              <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-amber-500 align-middle" aria-hidden="true" />
              <span className="sr-only">(未保存)</span>
            </>
          ),
        }
      : t,
  );
  // OC を外したあとに OC タブを選んでいたら、基本タブを出す。
  const tab: DealTabKey = tabs.some((t) => t.key === selected) ? selected : "basic";
  const k = (v: unknown) => JSON.stringify(v);
  // 狭い画面の横の欄は全画面に重なるので、当事者タブでも自動では開かない。
  const sideOpen = propertyId !== null && (sideRequested || (wideScreen && tab === "parties" && !partiesSideClosed));
  // 閉じたら編集の合図も戻す(次に開いたときに勝手に編集を開かない)。
  const closeSide = () => { setSideRequested(false); setSideEditing(false); setSideEditRequest(0); if (tab === "parties") setPartiesSideClosed(true); };
  const openSide = () => { setSideRequested(true); setPartiesSideClosed(false); };
  // 金額・費用タブの「物件の販売価格と消費税」の編集=横に物件の編集を開いて消費税の欄へ(2026-11-04 発注者)。
  const editSaleTax = () => { openSide(); setSideEditing(true); setSideEditRequest((n) => n + 1); };
  const sideView = tab === "parties" ? "owners" : "property";
  // 編集の入力欄は狭いと使いにくいので、編集中だけ左右を半分ずつにする。
  const sideGrid = sideEditing ? "lg:grid-cols-2" : "lg:grid-cols-[minmax(0,1fr)_22rem]";

  return (
    <div ref={editedRootRef} className={`mx-auto space-y-5 ${sideOpen ? "max-w-7xl" : "max-w-4xl"}`}>
      {/* 画面の動きの改善 P2(M27): 題名と右端の操作を上に残す。保存のボタンは各タブに1つのまま(上に足さない)。 */}
      <PageHeader
        sticky
        title={dealTitle(deal)}
        back={{ href: "/deals", to: "取引" }}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* M12: どこかのタブに保存していない変更があれば出す(画面を離れるのは止めない)。 */}
            <UnsavedMark show={dirtyTabs.size > 0} label="未保存の変更があります" />
            {/* 開く権限がある人にだけ出す。 */}
            {data.canOpenProperty && deal.propertyId && (
              <Button variant="secondary" size="sm" disabled={sideEditing} onClick={sideOpen ? closeSide : openSide} aria-pressed={sideOpen}>
                <PanelRight className="h-4 w-4" />
                {sideView === "owners" ? "所有者情報を見る" : "物件情報を見る"}
              </Button>
            )}
            <Link href={`/deals/${deal.id}/funding-plan`} className={HEADER_LINK_CLS}>
              <Calculator className="h-4 w-4" />
              資金計画表
            </Link>
            {/* 事業計画書は買取再販の取引だけ(依頼書 4.2)。 */}
            {deal.businessType === "resale" && (
              <Link href={`/deals/${deal.id}/business-plan`} className={HEADER_LINK_CLS}>
                <BarChart3 className="h-4 w-4" />
                事業計画書
              </Link>
            )}
            {/* 管理者で・状態が中止のときだけ(実機確認の架空の取引を片付ける・2026-12-11 発注者)。 */}
            {data.canDelete === true && deal.status === "cancelled" && (
              <DealDeleteButton dealId={deal.id} version={deal.version} />
            )}
          </div>
        }
        description={
          <>
            {deal.dealNo}
            {/* 画面の動きの改善 P1b(M17): 取引番号のコピー(押すと 1.2 秒だけ「コピーしました」) */}
            <CopyButton
              variant="ghost"
              size="sm"
              className="ml-1 px-1.5 py-0.5 align-middle"
              aria-label="取引番号をコピー"
              title="取引番号をコピー"
              getText={() => deal.dealNo}
              onError={() => toast({ tone: "amber", icon: "info", title: "コピーできませんでした。もう一度お試しください。" })}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            </CopyButton>
            {` ・ ${DEAL_BUSINESS_TYPE_LABELS[deal.businessType as keyof typeof DEAL_BUSINESS_TYPE_LABELS] ?? deal.businessType} ・ ${DEAL_STATUS_LABELS[deal.status as keyof typeof DEAL_STATUS_LABELS] ?? deal.status}`}
          </>
        }
      />
      {/* M63: ほかの人・ほかのタブがこの取引を保存したら知らせる。保存していない変更があれば、読み直すと消えることも書く。 */}
      <DealRemoteUpdateBand show={remoteUpdated} hasUnsaved={dirtyTabs.size > 0} onReload={reloadDiscardingDrafts} />
      {/* 買取再販は仕入/売却と、同じ物件のもう一方の取引(2026-11-05)。 */}
      <DealResaleSide deal={deal} relatedDeals={data.relatedDeals ?? []} canOpenProperty={data.canOpenProperty} />
      {/* 開閉しても同じ位置に描く=入力中のパネルを作り直さない。 */}
      <div className={sideOpen ? `grid items-start gap-5 ${sideGrid}` : ""}>
      <div className="min-w-0 space-y-5">
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      {calcError && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{calcError}</p>}
      {/* 数値照合。取引の保存・当事者の変更・書類の発行で読み直す。 */}
      <DealCrosscheck onResult={setCrosscheckResult} dealId={deal.id} propertyId={deal.propertyId} canOpenProperty={data.canOpenProperty} revision={k([deal.version, deal.parties, issuedTick])} onOpenTab={setSelected} />
      {/* 決済までの段取り。取引の保存・書類の発行で読み直す。 */}
      <DealSchedule dealId={deal.id} users={users} defaultAssignee={deal.assigneeId} revision={k([deal.version, issuedTick, docLinkTick])}
        onDealStatusChanged={(r) => { if (r.caseStatusNotChanged) setCaseStatusNotChanged(true); void reload(); }} />
      {/* お客様の書類提出。当事者の変更で読み直す。操作したら段取りも読み直す(完了候補・受領の進み具合)。 */}
      <DealDocLinks dealId={deal.id} revision={k([deal.version, deal.parties])} onChanged={() => setDocLinkTick((t) => t + 1)} />
      {/* 物件の謄本の登記の現況(段5c-2)。物件を差し替えたら読み直す。 */}
      {/* 土地のある物件は取引の種類と「この取引の土地・建物」で読む謄本が変わるので、変わったら読み直す(@codex)。 */}
      <DealRegistryRights key={k([deal.propertyId, deal.propertyKind, deal.targetParcels ?? null])} dealId={deal.id} propertyId={deal.propertyId} />
      <Tabs tabs={tabs} active={tab} onChange={setSelected} idBase="deal-detail" />
      <div key={`panels-${reloadEpoch}`} {...tabPanelProps("deal-detail", tab)}>
        <div hidden={tab !== "basic"}>
          {caseStatusNotChanged && (
            <p className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200" role="status">
              物件の編集権限がないため、案件ステータスは変更していません
            </p>
          )}
          <div data-pm-save-scope="basic">
            <DealBasicPanel key={deal.id} deal={deal} canChangeStatus={data.canChangeStatus} canChangeAssignee={data.canChangeAssignee} canMoveCaseStatus={data.canMoveCaseStatus} users={users} kinds={options?.propertyKinds ?? []} onSaved={markThenReload("basic")} onCaseStatusNotChanged={setCaseStatusNotChanged} />
          </div>
        </div>
        <div hidden={tab !== "property"}>
          <div data-pm-save-scope="property">
            <DealPropertyPanel key={k([deal.propertySnapshot, deal.assessments, deal.targetParcels, data.parcelOptions])} deal={deal} canOpenProperty={data.canOpenProperty} parcelOptions={data.parcelOptions ?? []} onSaved={savedThenReload("物件", "property")} />
          </div>
          {/* 集合ポストの解除番号の確認欄(鍵受領書に載せる・2026-11-26 発注者)。 */}
          <div className="mt-6" data-pm-save-scope="mailbox">
            <DealMailboxPanel key={k([deal.mailbox])} deal={deal} onSaved={savedThenReload("集合ポスト", "mailbox")} />
          </div>
          {/* 鍵の番号・種類と本数(鍵受領書の初めの値・2026-11-26 発注者)。 */}
          <div className="mt-6" data-pm-save-scope="keys">
            <DealKeysPanel key={k([deal.keys])} deal={deal} onSaved={savedThenReload("鍵", "keys")} />
          </div>
          {/* 宅配ボックスの有無と解錠方法(鍵受領書に載せる・2026-12-15 発注者)。 */}
          <div className="mt-6" data-pm-save-scope="deliveryBox">
            <DealDeliveryBoxPanel key={k([deal.deliveryBox])} deal={deal} onSaved={savedThenReload("宅配ボックス", "deliveryBox")} />
          </div>
        </div>
        <div hidden={tab !== "parties"} data-pm-save-scope="parties">
          <DealPartiesPanel deal={deal} selfParty={options?.selfParty ?? null} canOpenProperty={data.canOpenProperty} sellerMismatch={sellerNameMismatch(crosscheckResult)} onSaved={savedThenReload("当事者", "parties")} onOtherChange={savedThenReload("当事者", null)} />
        </div>
        <div hidden={tab !== "money"} data-pm-save-scope="money">
          <DealMoneyPanel key={k([deal.price, deal.deposit, deal.taxRateBp, deal.costs, pickOverrides(deal.overrides, MONEY_OVERRIDE_KEYS)])} deal={deal} calc={calc} onSaved={savedThenReload("金額・費用", "money")}
            // 横の編集を閉じたら読み直す(sideEditing が変わる)。
            property={propertyId ? { id: propertyId, revision: String(sideEditing), canEdit: data.canMoveCaseStatus, onEdit: editSaleTax } : null} />
        </div>
        <div hidden={tab !== "settlement"} data-pm-save-scope="settlement">
          <DealSettlementPanel key={k([{ ...deal.settlementTerms, depositMode: null }, pickOverrides(deal.overrides, SETTLEMENT_OVERRIDE_KEYS)])} deal={deal} calc={calc} onSaved={savedThenReload("精算", "settlement")} />
        </div>
        <div hidden={tab !== "payments"} data-pm-save-scope="payments">
          <DealPaymentsPanel
            key={k([deal.payments ?? {}])}
            deal={deal}
            calc={calc}
            selfAccount={options?.selfBankAccount ?? EMPTY_BANK_ACCOUNT}
            selfAccountKnown={options?.selfBankAccountKnown === true}
            // 保存のあと作り直されても「保存しました」を残す(印は画面が持つ・2026-12-01)。
            justSaved={paymentsJustSaved}
            onDismissSaved={() => setPaymentsJustSaved(false)}
            onSaved={async () => { setPaymentsJustSaved(true); await markThenReload("payments")(); }}
          />
        </div>
        {deal.hasOc && (
          <div hidden={tab !== "oc"} data-pm-save-scope="oc">
            <DealOcPanel key={k([deal.leases, deal.settlementTerms.depositMode])} deal={deal} calc={calc} onSaved={savedThenReload("OC", "oc")} />
          </div>
        )}
        <div hidden={tab !== "documents"}>
          <DealDocumentsPanel dealId={deal.id} active={tab === "documents"} resale={deal.businessType === "resale"} onIssued={() => setIssuedTick((t) => t + 1)} />
        </div>
        {propertyId && (
          <div hidden={tab !== "attachments"}>
            {/* 物件を差し替えたら作り直す。取引の保存・当事者の変更で読み直す(仕入/売却・決済日が変わる)。 */}
            <DealAttachmentsPanel key={propertyId} dealId={deal.id} propertyId={propertyId} active={tab === "attachments"} revision={k([deal.version, deal.parties])} />
          </div>
        )}
        {tab === "timeline" &&<HistoryTimeline url={`/api/deals/${deal.id}/timeline`} />}
      </div>
      </div>
      {sideOpen && propertyId && (
        <DealPropertySide
          key={propertyId}
          revision={deal.status}
          propertyId={propertyId}
          view={sideView}
          canEdit={data.canMoveCaseStatus}
          onEditingChange={setSideEditing}
          editRequest={sideEditRequest}
          focusField="saleTaxType"
          onClose={closeSide}
        />
      )}
      </div>
    </div>
  );
}
