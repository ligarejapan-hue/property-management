/**
 * API client with mock/real switching.
 *
 * When NEXT_PUBLIC_USE_MOCK is "true", returns mock data directly.
 * When false, calls the real API endpoints.
 *
 * To switch to real API: set NEXT_PUBLIC_USE_MOCK="" in .env and restart.
 */

import type { AdChannel } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import { EMPTY_INQUIRY_LIST_FILTER, inquiryListFilterQuery, type InquiryListFilter } from "@/lib/sale-dm-letter/inquiry-list-filter";
import {
  MOCK_PROPERTIES,
  MOCK_COMMENTS,
  MOCK_NEXT_ACTIONS,
  MOCK_ATTACHMENTS,
  MOCK_CHANGE_LOGS,
  MOCK_CANDIDATES,
  MOCK_QUALITY_ISSUES,
  MOCK_IMPORT_JOBS,
  MOCK_USERS,
  MOCK_AUDIT_LOGS,
  MOCK_PHOTOS,
  MOCK_INVESTIGATION_RESULTS,
} from "./mock-data";
// 候補の型のみ取得する type-only import（runtime には何も import されない＝
// server 専用の provider/orchestrator や住所補完の APIキー(secret env) は client bundle に入らない）。
import type { AddressLookupCandidate } from "./address-lookup/types";
import type { PhotoShareCreateResult, PhotoSharesResponse, PhotoShareView } from "./photo-share/types";
// 法人番号 lookup の候補型のみ取得する type-only import（runtime import なし＝
// server 専用 orchestrator や NTA の appId(secret env) は client bundle に入らない）。
import type { CorporateLookupRecord } from "./corporate-lookup/types";
// DM控えの冪等キー採番(本番はHTTPのため crypto.randomUUID は使えない)。
import { safeRandomId } from "./random-id";
// 編集中の鍵(仕様 4章)。ヘッダ組み立ては editLockHeaders() の1本だけを通す。
import { editLockHeaders, getScreenToken } from "./edit-lock/screen-token-client";
import type { AcquireResponse, HeartbeatResponse } from "./edit-lock/ui-state";
// 棟の選び方・つないだ結果の型のみ(apply.ts は prisma を読むサーバー側のファイル=値は import しない)。
import type { BuildingChoice } from "./building-link/resolve";
import type { BuildingLinkOutcome } from "./building-link/apply";
import type { DropTarget } from "./import-drop/detect";
import type { CatalogSearchItem } from "@/lib/mansion-catalog/search";
import type { FollowupView } from "@/lib/lead-followup/view";
import { appendPhotoThumbnail } from "@/lib/photo-thumbnail";
import { extensionForPhotoMime, rotatePhotoBlob, type RotateDirection } from "@/lib/photo-rotate";
import { prepareHeifPhotoForUpload } from "@/lib/field-survey-photo-prepare";

export const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === "true";

// Small delay to simulate network latency
const mockDelay = () => new Promise((r) => setTimeout(r, 200));

// ---------- Generic fetcher ----------

/**
 * 封筒(`{ error: { code } }`)からコードだけを取り出す。`toApiError` と、
 * 画面側で自前にエラーを組み立てる入口(例: `property-edit-form.tsx` の保存)の
 * どちらもこれを通す(task5 review round1 Important)。
 *
 * ⚠**手組みで再現しない**。この関数を経由しない複製を各画面が持つと、封筒の形
 * (`error.code` → 別名など)が将来変わったときに、api-client.ts だけ直して
 * 複製先はすべて黙って `null` を返すようになり、`apiErrorCode` が動かなくなる
 * (=鍵の状態が二度と切り替わらない)まま気づけない。
 */
export function codeFromErrorBody(body: unknown): string | null {
  const code = (body as { error?: { code?: unknown } } | null | undefined)?.error?.code;
  return typeof code === "string" ? code : null;
}

/**
 * 非 2xx 応答を Error にする（分類コード付き）。
 *
 * ⚠**分類コードを画面まで届ける**(@codex #357 P2)。文言だけだと画面側は
 * 「利用者が自分で中止した」と「本当に失敗した」を区別できず、押した本人の
 * 操作まで赤いエラーとして出てしまう。追加のプロパティなので、既存の
 * `instanceof Error` / `e.message` を見ている呼び出し元はそのまま動く。
 */
async function toApiError(res: Response): Promise<Error> {
  const body = await res.json().catch(() => null);
  const err = new Error(body?.error?.message ?? `Error: ${res.status}`);
  return Object.assign(err, {
    code: codeFromErrorBody(body),
    status: res.status,
    // メール送信設定のテスト送信(502)だけが持つ、SMTP側の許可リスト一致コード(自由文なし)。
    // 他の応答には無い(undefined のまま)ので、既存の呼び出し元には影響しない。
    smtpCode: typeof body?.error?.smtpCode === "string" ? body.error.smtpCode : null,
  });
}

/** 応答エラーから分類コードを取り出す（型を絞る補助）。 */
export function apiErrorCode(e: unknown): string | null {
  if (!(e instanceof Error)) return null;
  const code = (e as Error & { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/** 応答エラーから SMTP コード(EAUTH 等)を取り出す（メール送信設定のテスト送信専用）。 */
export function apiErrorSmtpCode(e: unknown): string | null {
  if (!(e instanceof Error)) return null;
  const smtpCode = (e as Error & { smtpCode?: unknown }).smtpCode;
  return typeof smtpCode === "string" ? smtpCode : null;
}

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

// ---------- Properties ----------

export async function fetchProperties(params: Record<string, string> = {}) {
  if (USE_MOCK) {
    await mockDelay();
    let filtered = [...MOCK_PROPERTIES];

    // mock データは所有者との紐づきを持たない。ここで全件を返すと
    // 「この所有者の物件」として無関係な物件を見せてしまうので空にする。
    if (params.ownerId) {
      filtered = [];
    }

    if (params.keyword) {
      const kw = params.keyword.toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.address.toLowerCase().includes(kw) ||
          p.lotNumber?.toLowerCase().includes(kw) ||
          p.realEstateNumber?.toLowerCase().includes(kw),
      );
    }
    if (params.propertyType) {
      filtered = filtered.filter((p) => p.propertyType === params.propertyType);
    }
    if (params.registryStatus) {
      filtered = filtered.filter((p) => p.registryStatus === params.registryStatus);
    }
    if (params.dmStatus) {
      filtered = filtered.filter((p) => p.dmStatus === params.dmStatus);
    }

    return {
      data: filtered,
      pagination: { page: 1, limit: 50, total: filtered.length, totalPages: 1 },
    };
  }

  const qs = new URLSearchParams(params).toString();
  return apiFetch<{ data: typeof MOCK_PROPERTIES; pagination: unknown }>(
    `/api/properties?${qs}`,
  );
}

/**
 * GET /api/properties/[id] の building 部分（id/name に加え、売マンション作成
 * ダイアログの自動反映プレビュー/ヒントが読む列を含む・@codex P2 fix）。
 * MOCK_PROPERTIES は building を持たない（mansion 種別の mock 未整備）ため、
 * 実レスポンス型は MOCK_PROPERTIES の形に building を追加で交差させる。
 */
export interface PropertyDetailBuildingSummary {
  id: string;
  name: string;
  structureType: string | null;
  totalFloors: number | null;
  totalUnits: number | null;
  managementCompany: string | null;
  builtYear: number | null;
  /**
   * [F3 Task5] 楽観ロック用の棟の version。作成ダイアログの「物件にも保存する」が
   * buildingVersion として送る（区分マンションのみ。値が古ければサーバは conflict:true で
   * 棟へは書き込まない）。
   */
  version: number;
  /**
   * [F3 Task5] 同じ棟に属する物件数（＝作成ダイアログが出す「同じ棟の N部屋にも反映されます」の
   * N）。棟が無い物件では building 自体が null。
   */
  _count: { properties: number };
}

export type PropertyDetailResult = (typeof MOCK_PROPERTIES)[0] & {
  building?: PropertyDetailBuildingSummary | null;
  /**
   * 謄本(registry)添付の件数(基本情報の「謄本 ○件」行)。件数のみでファイル名/所在は含まない。
   * ⚠registry_pdf:preview を持たない閲覧者には null(サーバが集計せず返さない=画面は行を出さない)。
   */
  registryAttachmentCounts?: {
    owner: number;
    all: number;
    other: number;
  } | null;
  /** 登記状況「取得済」の右に出す取得日の元(ISO)。謄本の件数と同じ人だけ・取得済で記録があるときだけ。 */
  registryObtainedAt?: string | null;
};

export async function fetchPropertyDetail(id: string): Promise<PropertyDetailResult> {
  if (USE_MOCK) {
    await mockDelay();
    const property = MOCK_PROPERTIES.find((p) => p.id === id);
    if (!property) throw new Error("物件が見つかりません");
    return property;
  }
  return apiFetch<PropertyDetailResult>(`/api/properties/${id}`);
}

export async function deleteProperty(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { id, deleted: true };
  }
  return apiFetch<{ id: string; deleted: true }>(`/api/properties/${id}`, {
    method: "DELETE",
  });
}

// ---------- Comments ----------

export async function fetchComments(propertyId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: MOCK_COMMENTS };
  }
  return apiFetch<{ data: typeof MOCK_COMMENTS }>(
    `/api/properties/${propertyId}/comments`,
  );
}

export async function postComment(
  propertyId: string,
  body: string,
  parentId?: string | null,
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id: "c-new-" + Date.now(),
      body,
      authorId: "u1",
      createdAt: new Date().toISOString(),
      author: { id: "u1", name: "田中太郎" },
    };
  }
  return apiFetch(`/api/properties/${propertyId}/comments`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body, parentId: parentId ?? null }),
  });
}

// ---------- Sale DM (売却促進DM) ----------

export interface CreateSaleDmCampaignBody {
  name: string;
  // 差出人(senderName/senderContact)は送らない。route が env 既定で補完する。
  options: {
    designTemplate: string;
    tone: string;
    length: string;
    appeal: string;
    strength: string;
    extraInstruction?: string;
  };
  filters?: Record<string, string>;
  // チェックで選んだ物件から作成する(指定時は filters より優先=対象=選択物件)。
  propertyIds?: string[];
  /** ⚠廃止（@codex #376 R7）。AI直結をやめたので課金も PII の外部送信も起きない。
   *  後方互換のため受け取るが、送っても無視される。新しい呼び出しでは付けない。 */
  confirmed?: boolean;
  // 二重作成(再送信/別タブ/連打)防止の冪等性キー。作成試行ごとに安定生成し、成功で更新する。
  idempotencyKey?: string;
  // 既定のDMの種類(台帳)。指定すると「種類つきの発送」になり、宛先ごとに種類の手紙とLPが組で付く。
  // 未指定/null=種類を使わない発送(今までの作り方)。
  defaultScenarioId?: string | null;
}

export async function createSaleDmCampaign(body: CreateSaleDmCampaignBody) {
  if (USE_MOCK) {
    await mockDelay();
    return { campaignId: "mock-campaign", requested: 0, matchedProperties: 0, generated: 0, saved: 0, skippedByUnlink: 0, excludedTerminal: 0, excludedAgentName: 0, excludedGaijiName: 0, excludedPublicName: 0, excludedSecondLetter: 0, demotedSecondLetter: 0, failed: 0, truncated: false, blankBodyCount: 0, lpMissingScenarios: [] as string[], scenarioCounts: {} as Record<string, number> };
  }
  // blankBodyCount=本文を差し込めなかった宛先数・lpMissingScenarios=LPの無い種類名・scenarioCounts=種類名→宛先数。
  // 古い発送の冪等の再送では付かないことがあるので省略可。
  return apiFetch<{ campaignId: string; requested?: number; matchedProperties?: number; generated?: number; saved?: number; skippedByUnlink?: number; excludedTerminal?: number; excludedAgentName?: number; excludedGaijiName?: number; excludedPublicName?: number; excludedSecondLetter?: number; demotedSecondLetter?: number; failed?: number; truncated?: boolean; idempotent?: boolean; blankBodyCount?: number; lpMissingScenarios?: string[]; scenarioCounts?: Record<string, number> }>(
    "/api/properties/sale-dm/campaigns",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

export interface SaleDmDraft {
  id: string;
  variantId: string;
  lpVariantId: string | null;
  propertyId: string;
  recipientName: string;
  recipientZip: string | null;
  recipientAddress: string | null;
  honorific: string;
  coOwnerCount: number; // 同送付先の共有者数(>1 で宛名に「他共有者様」を付す)
  body: string;
  status: string;
  outcome: string;
  deliveryStatus: string;
  // QRを読み取られた初回時刻(飛び先がアプリ内ページでも外部LPでも立つ)。DM型ごとの表の「閲覧」。
  lpFirstAccessAt: string | null;
  // アプリ内ご案内ページを実際に表示した初回時刻。LP型ごと/組み合わせの表の「閲覧」。
  lpPageFirstAt: string | null;
  phoneInquiryAt: string | null;
  // 公開LPの電話ボタンを最初にタップした時刻(反響とは別物=自動計測。手入力の phoneInquiryAt とは独立)。
  phoneTapFirstAt: string | null;
  // 公開LPの査定申込の回数と初回時刻(中身は fetchSaleDmInquiries)。
  formInquiryCount: number;
  // 拒否・宛先不明の記録がある、または所有者が業者と同じ名前の未送付の宛先(印刷から外れ、送付済みにもできない)。
  // 手順の案内が段の判定から外す。
  terminalExcluded?: boolean;
  formInquiryFirstAt: string | null;
}

export interface SaleDmVariant {
  id: string;
  label: string;
  designTemplate: string;
  tone: string;
  length: string;
  appeal: string;
  strength: string;
  extraInstruction: string | null;
  // 型ごとのLP(印刷QRの遷移先)。null=既定 SALE_DM_LP_URL へ。
  lpUrl: string | null;
  // 貼り付けて保存した本文の原本(宛先へ「適用」する元)。手順の案内が「本文を入れたか」を見る。
  bodyTemplate?: string | null;
  // どのDMの種類から写したか(種類つきの発送)。null=今までの型。
  scenarioId: string | null;
  // 手紙のイラスト(種類から写した型だけ・見本用)。src は /lp-assets/<publicId>。
  illustration?: { src: string; width: number; height: number } | null;
  // 社名の横の添え書き(種類ごと・2026-11-08)。見本用。
  tagline?: string;
}

export interface SaleDmLpVariantOptions {
  tone: string;
  length: string;
  appeal: string;
  strength: string;
}
// LP型(設計 2026-09-08)。文章そのもの(rawTemplate/bodyText)は一覧には載せない(プロンプト画面で取る)。
export interface SaleDmLpVariant {
  id: string;
  label: string;
  tone: string;
  length: string;
  appeal: string;
  strength: string;
  headline: string | null;
  templateFrozenAt: string | null;
  // どのDMの種類から写したか(種類つきの発送)。null=今までのLP型。
  scenarioId: string | null;
}

// LP用の写真(設計 2026-09-08 §2.3)。画面は /lp-assets/<publicId> だけを使う(/uploads/ は返さない)。
export interface SaleDmLpAsset {
  id: string;
  publicId: string;
  mime: string;
  width: number;
  height: number;
  bytes: number;
  label: string | null;
  createdAt: string;
  referenced: boolean;
}
export type SaleDmLpMediaRef = { kind: "asset"; assetId: string } | { kind: "figure"; figureKind: string };
export interface SaleDmLpMediaPlan {
  hero: { assetId: string } | null;
  sections: Array<{ heading: string; media: SaleDmLpMediaRef | null }>;
}
export interface SaleDmLpMediaResponse {
  plan: SaleDmLpMediaPlan;
  headings: string[];
  frozen: boolean;
  /** 凍結の理由(案内の文を選ぶため)。"marked"=宛先は無く一度確定した印だけで止まる。無いときは従来の文。 */
  frozenReason?: "settled" | "marked" | null;
  assets: SaleDmLpAsset[];
}
export const LP_ASSET_URL = (publicId: string) => `/lp-assets/${publicId}`;
export const LP_PREVIEW_URL = (campaignId: string, lpId: string, device: "sp" | "pc") =>
  `/api/properties/sale-dm/campaigns/${campaignId}/lp-variants/${lpId}/preview?device=${device}`;

export interface SaleDmCampaign {
  id: string;
  name: string;
  status: string;
  // 既定のDMの種類。入っていれば「種類つきの発送」(作成時に一度だけ決まる)。null=今までの発送。
  defaultScenarioId: string | null;
  variants: SaleDmVariant[];
  lpVariants: SaleDmLpVariant[];
  recipients: SaleDmDraft[];
  // 作ったときに自動で外した・送付不可にした件数(無ければ null・古い応答では無い)。発送の画面の上の帯に出す。
  creationExclusions?: import("@/lib/sale-dm-letter/creation-notice").CampaignCreationExclusions | null;
}

// 集計API の応答のうち、画面が使うのは lpMetricsEnabled だけ(表そのものは宛先一覧から画面側で組む)。
// ⚠client は env を読めないため、LP型ごと/組み合わせの表を出してよいかはサーバーのこの項目で決める
//   (公開LPのロールアウトスイッチと同じ判定・@codex R10)。
export interface SaleDmAggregateResponse {
  campaignId: string;
  campaignName: string;
  lpMetricsEnabled: boolean;
}

export async function fetchSaleDmAggregate(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { campaignId: id, campaignName: "モック売却DM", lpMetricsEnabled: false } as SaleDmAggregateResponse;
  }
  return apiFetch<SaleDmAggregateResponse>(`/api/properties/sale-dm/campaigns/${id}/aggregate`);
}

export async function fetchSaleDmCampaign(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { campaign: { id, name: "モック売却DM", status: "draft", defaultScenarioId: null, variants: [], lpVariants: [], recipients: [] } as SaleDmCampaign };
  }
  return apiFetch<{ campaign: SaleDmCampaign }>(`/api/properties/sale-dm/campaigns/${id}`);
}

// outcome PATCH(配達結果 / 電話反響)。payload 型はインライン(循環 import 回避)。
export async function updateSaleDmOutcome(
  id: string,
  payload: { deliveryStatus?: string; phoneInquiry?: boolean },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { id };
  }
  return apiFetch<{ id: string }>(`/api/properties/sale-dm/drafts/${id}/outcome`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export interface SaleDmInquiry {
  id: string;
  /** 手紙の宛先。広告用の公開ページからの申込(source=public)は null。 */
  draftId: string | null;
  /** 申込の出どころ: dm(手紙のQR) | public(広告用の公開ページ・設計 2026-10-20)。 */
  source: string;
  /** 広告用の公開ページで本人が入力した物件の所在地(自由記述と同じく freeTextHidden なら null)。 */
  propertyAddress: string | null;
  submittedAt: string;
  name: string;
  phone: string | null;
  email: string | null;
  contactPref: string | null;
  contactTime: string | null;
  message: string | null;
  handleStatus: "open" | "in_progress" | "done";
  handledAt: string | null;
  handleNote: string | null;
  contactHidden: boolean;
  emailHidden: boolean;
  freeTextHidden: boolean;
  /** 通知メールの送信状況(pending/sending/sent/failed)。 */
  notifyStatus: string;
  /** 通知失敗時の内部コード(no_recipients/mail_not_configured 等)。失敗していないときは null。 */
  notifyLastError: string | null;
  /** 申込者への受付メールの状態(none/sending/sent/failed/skipped)。メールを見られない人には null。 */
  autoReplyStatus: string | null;
  /** 追客メールの様子(何通目をいつ・止まった理由)。メールを見られない人には null(受付メールと同じ扱い)。 */
  followup?: LeadFollowupView | null;
}

// 申込一覧は状態で絞らない1本のカーソルでたどる(振り分けは画面側)。counts は状態別の件数(範囲全体)。
export async function fetchSaleDmInquiries(campaignId: string, cursor?: string | null) {
  if (USE_MOCK) {
    await mockDelay();
    return { inquiries: [] as SaleDmInquiry[], hasMore: false, nextCursor: null as string | null, counts: { active: 0, done: 0 } };
  }
  const cursorQuery = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return apiFetch<{ inquiries: SaleDmInquiry[]; hasMore: boolean; nextCursor: string | null; counts: { active: number; done: number } }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/inquiries${cursorQuery}`,
  );
}

/** 全キャンペーン横断の申込一覧の1行(発注者判断 2026-09-18: 売却DMを使える人全員が見て対応できる)。 */
export interface SaleDmInquiryAcrossCampaigns extends SaleDmInquiry {
  campaignId: string | null;
  campaignName: string | null;
  /** 物件所在の粗い表示(coarsePropertyLocation)。物件の住所そのものは返らない。 */
  location: string | null;
  propertyTypeLabel: string | null;
  /** 広告用の公開ページからの申込(source=public)だけ: 元になったDMの種類の名前。 */
  scenarioName: string | null;
  /** 広告用の公開ページからの申込だけ: 経路「utm_source / utm_medium / utm_campaign」(無ければ null・PII ではない)。 */
  adRoute: string | null;
  /** 広告用の公開ページからの申込だけ: 申し込まれたLPの絶対URL(LPの設定の追跡用URLが無ければ null)。 */
  lpUrl: string | null;
  /** HP の査定フォームからの申込(source=hp・2026-12-23)だけ: 送信元ページの題名(無ければ null)。 */
  sourcePage?: string | null;
  /** 営業よけ(2026-12-14): 要確認の印・理由(recaptcha_low | manual)・reCAPTCHA の点数・未確認の理由(決まった値)。 */
  review?: SaleDmInquiryReview | null;
  /** 広告の成約データ(2026-12-20・公開ページの申込だけ): 段階の日時とクリックIDの種類(値は来ない)。 */
  adConversion?: SaleDmInquiryAdConversion | null;
  /** どの広告から来たか(2026-12-24・広告から来た反響だけ。手紙の QR の申込は null)。manual=手で直した。 */
  adChannel?: { channel: AdChannel; manual: boolean } | null;
}

// 電話で受けた申込を手で登録する(2026-12-24)。売却DMの書き込み権限・連絡先を平文で見られる人(サーバーで確かめる)。
// receivedAt=受けた日時(ISO・タイムゾーン付き・null なら今)。通知メール・受付メール・追客メールは送らない。
export interface PhoneInquiryInput {
  name: string;
  phone: string;
  email: string | null;
  contactTime: string | null;
  message: string | null;
  propertyAddress: string | null;
  adChannel: AdChannel;
  receivedAt: string | null;
}
export async function createPhoneInquiry(input: PhoneInquiryInput) {
  if (USE_MOCK) {
    await mockDelay();
    return { inquiry: { id: "mock-phone-inquiry" } };
  }
  return apiFetch<{ inquiry: { id: string } }>(`/api/properties/sale-dm/inquiries/phone`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/** 一括査定サイトから物件として入った反響(読むだけの行・2026-12-24)。住所は市区町村+町名(丁目まで)に丸めたものだけ。 */
export interface BulkAssessmentLead {
  propertyId: string;
  siteLabel: string;
  createdAt: string;
  location: string | null;
  propertyTypeLabel: string | null;
}
export async function getBulkAssessmentLeads() {
  if (USE_MOCK) {
    await mockDelay();
    return { leads: [] as BulkAssessmentLead[], limit: 50 };
  }
  return apiFetch<{ leads: BulkAssessmentLead[]; limit: number }>(`/api/properties/sale-dm/inquiries/bulk-assessment`);
}

// 申込の「どの広告から来たか」を手で直す(2026-12-24)。売却DMの書き込み権限(サーバーで確かめる)。
// channel=null で手で直した印を外し、クリックID・utm から決め直す。
export async function updateSaleDmInquiryAdChannel(inquiryId: string, channel: AdChannel | null) {
  if (USE_MOCK) {
    await mockDelay();
    return { inquiry: { id: inquiryId, adChannel: { channel: channel ?? ("unknown" as AdChannel), manual: channel !== null } } };
  }
  return apiFetch<{ inquiry: { id: string; adChannel: { channel: AdChannel; manual: boolean } } }>(
    `/api/properties/sale-dm/inquiries/${inquiryId}/ad-channel`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel }) },
  );
}

export interface SaleDmInquiryStages {
  appraisedAt: string | null;
  mediationAt: string | null;
  closedAt: string | null;
}

export interface SaleDmInquiryAdConversion {
  stages: SaleDmInquiryStages;
  clickIdKinds: Array<"google" | "yahoo" | "chatgpt">;
  /** Google 広告用の CSV に出せるか(規則どおりの gclid がある)。gbraid / wbraid だけの申込は false。 */
  csvEligible: boolean;
}

// 申込の段階(査定実施・媒介契約・成約)の記録・直し・取り消し(at=null で消す)。売却DMの書き込み権限(サーバーで確かめる)。
export async function updateSaleDmInquiryStage(inquiryId: string, stage: "appraised" | "mediation" | "closed", at: string | null) {
  if (USE_MOCK) {
    await mockDelay();
    return { inquiry: { id: inquiryId, stages: { appraisedAt: null, mediationAt: null, closedAt: null } as SaleDmInquiryStages } };
  }
  return apiFetch<{ inquiry: { id: string; stages: SaleDmInquiryStages } }>(
    `/api/properties/sale-dm/inquiries/${inquiryId}/stage`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stage, at }) },
  );
}

/** Google 広告のオフラインコンバージョン用 CSV の取得先(from/to は日本時間の YYYY-MM-DD・空なら絞らない)。 */
export function saleDmConversionCsvUrl(from: string, to: string): string {
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  const qs = q.toString();
  return `/api/properties/sale-dm/inquiries/conversions-csv${qs ? `?${qs}` : ""}`;
}

export interface SaleDmInquiryReview {
  spamSuspect: boolean;
  spamReason: string | null;
  recaptchaScore: number | null;
  recaptchaUnverified: string | null;
}

// 広告用の公開ページの申込の「通常に戻す」「要確認にする」(売却DMの書き込み権限・サーバーで確かめる)。
export async function markSaleDmInquiryReview(inquiryId: string, to: "normal" | "suspect") {
  if (USE_MOCK) {
    await mockDelay();
    return { inquiry: { id: inquiryId, spamSuspect: to === "suspect", spamReason: to === "suspect" ? "manual" : null } };
  }
  return apiFetch<{ inquiry: { id: string; spamSuspect: boolean; spamReason: string | null } }>(
    `/api/properties/sale-dm/inquiries/${inquiryId}/review`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ to }) },
  );
}

// 全キャンペーン横断の申込一覧。振り分け(状態)は画面側、カーソルは fetchSaleDmInquiries と同じ作法。
// notifyRecipientCount は通知メールを受け取る利用者が居ない(=0)ときに画面が警告するための件数。
export async function getAllSaleDmInquiries(cursor?: string | null, filter: InquiryListFilter = EMPTY_INQUIRY_LIST_FILTER) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      inquiries: [] as SaleDmInquiryAcrossCampaigns[],
      hasMore: false,
      nextCursor: null as string | null,
      counts: { active: 0, done: 0 },
      notifyRecipientCount: 0,
    };
  }
  // 絞り込み(どの広告から来たか・出どころ・2026-12-24)。カーソルは同じ絞り込みのまま続きを読む。
  const qs = [cursor ? `cursor=${encodeURIComponent(cursor)}` : "", inquiryListFilterQuery(filter)].filter(Boolean).join("&");
  const cursorQuery = qs ? `?${qs}` : "";
  return apiFetch<{
    inquiries: SaleDmInquiryAcrossCampaigns[];
    hasMore: boolean;
    nextCursor: string | null;
    counts: { active: number; done: number };
    notifyRecipientCount: number;
  }>(`/api/properties/sale-dm/inquiries${cursorQuery}`);
}

export async function updateSaleDmInquiryStatus(
  inquiryId: string,
  body: { handleStatus: SaleDmInquiry["handleStatus"]; handleNote?: string | null },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { inquiry: { id: inquiryId, handleStatus: body.handleStatus, handledAt: null, handleNote: body.handleNote ?? null, freeTextHidden: false } };
  }
  // handleNote は電話・メールの両方を平文で見られない利用者には null(freeTextHidden=true)で返る(@codex R10 P1)。
  return apiFetch<{ inquiry: Pick<SaleDmInquiry, "id" | "handleStatus" | "handledAt" | "handleNote" | "freeTextHidden"> }>(
    `/api/properties/sale-dm/inquiries/${inquiryId}`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  );
}

// 査定申込の「追客を止める」(止めたら終わり・再開なし)。
export async function stopSaleDmInquiryFollowup(inquiryId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { result: "created", followup: { state: "stopped", label: "止まっています(担当が止めた)", canStop: false, stopped: { reason: "担当が止めた", at: new Date().toISOString(), by: "モック" }, sends: [] } } as LeadFollowupStopResponse;
  }
  return apiFetch<LeadFollowupStopResponse>(`/api/properties/sale-dm/inquiries/${inquiryId}/followup-stop`, { method: "POST" });
}

// 通知メールの再送(notifyStatus が failed の申込のみ・Task 9 で作った POST .../notify)。
// 202 { data: { started: true } } / 404 / 409 NOT_FAILED はそのまま呼び出し元(画面)に返る。
export async function resendSaleDmInquiryNotify(inquiryId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { started: true } };
  }
  return apiFetch<{ data: { started: boolean } }>(
    `/api/properties/sale-dm/inquiries/${inquiryId}/notify`,
    { method: "POST" },
  );
}

// 下書きの本文 / 割当型(variantId)の部分更新。
export async function patchSaleDmDraft(id: string, patch: { body?: string; variantId?: string }) {
  if (USE_MOCK) {
    await mockDelay();
    return { id };
  }
  return apiFetch<{ id: string }>(`/api/properties/sale-dm/drafts/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

// 「種類を変える」(物件単位・DMの種類)。その発送のその物件の宛先を全員まとめて切り替え、物件の欄も書く。
// 物件を書くので合言葉(X-Edit-Screen)を送る(他の画面で編集中なら 423)。鍵の世代は持たない入口=lockId なし。
export async function changeSaleDmPropertyScenario(campaignId: string, propertyId: string, scenarioId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { changedDrafts: 0, blankBodyCount: 0, lpMissing: false };
  }
  return apiFetch<{ changedDrafts: number; blankBodyCount: number; lpMissing: boolean }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/properties/${propertyId}/scenario`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...editLockHeaders() },
      body: JSON.stringify({ scenarioId }),
    },
  );
}

// 割当型 + 個別上書きで本文を AI 再生成する。
export async function regenerateSaleDmDraft(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { id, body: "（mock再生成）本文" };
  }
  return apiFetch<{ id: string; body: string }>(`/api/properties/sale-dm/drafts/${id}/regenerate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // 課金確認(有料AI+オーナーPII外部送信)。UI が確認ダイアログの後に呼ぶ。サーバーも必須。
    body: JSON.stringify({ confirmed: true }),
  });
}

// ---------- A/B 型(variant)管理 + 割当 + 宛先不明の手動解除 ----------

export interface SaleDmVariantOptions {
  designTemplate: string;
  tone: string;
  length: string;
  appeal: string;
  strength: string;
  extraInstruction?: string;
}

// A/B 型(B案/C案 等)を作成。label + options 一式 + 任意の lpUrl(型ごとのLP)。
export async function createSaleDmVariant(campaignId: string, body: { label: string; options: SaleDmVariantOptions; lpUrl?: string }) {
  if (USE_MOCK) {
    await mockDelay();
    return { variant: { id: `mock-${body.label}`, label: body.label, ...body.options, extraInstruction: body.options.extraInstruction ?? null, lpUrl: body.lpUrl ?? null } as SaleDmVariant };
  }
  return apiFetch<{ variant: SaleDmVariant }>(`/api/properties/sale-dm/campaigns/${campaignId}/variants`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// A/B 型のラベル/設定を部分更新。options を実際に変えると、この型を使う未送付下書きは無効化(要再生成)。
// lpUrl は型ごとのLP(本文に影響しない=無効化なし)。null で既定LPへ戻す(クリア)。
export async function updateSaleDmVariant(campaignId: string, variantId: string, body: { label?: string; options?: Partial<SaleDmVariantOptions>; lpUrl?: string | null }) {
  if (USE_MOCK) {
    await mockDelay();
    return { variant: { id: variantId } as SaleDmVariant };
  }
  return apiFetch<{ variant: SaleDmVariant }>(`/api/properties/sale-dm/campaigns/${campaignId}/variants/${variantId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// A/B 型を削除。割当済みの下書きがある型は 409(別型へ移してから)。
export async function deleteSaleDmVariant(campaignId: string, variantId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { deleted: variantId };
  }
  return apiFetch<{ deleted: string }>(`/api/properties/sale-dm/campaigns/${campaignId}/variants/${variantId}`, {
    method: "DELETE",
  });
}

// 宛先を型へ割り当て。auto=均等割り(sequential/random)、manual=指定(recipientId→variantId)。送付済みは対象外。
// 外部AI方式（設計 §2.2/§2.3）: プロンプトを表示 → 手元のAIで本文を作る → 貼り付け保存 → 全宛先へ適用。
export async function fetchSaleDmVariantPrompt(campaignId: string, variantId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { prompt: "（モック）プロンプト", digest: "0".repeat(64), frozen: false, bodyTemplate: null as string | null, bodyDigest: "0".repeat(64) };
  }
  return apiFetch<{ prompt: string; digest: string; frozen: boolean; frozenReason?: "settled" | "marked" | null; bodyTemplate: string | null; bodyDigest: string }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/variants/${variantId}/prompt`,
  );
}

export async function saveSaleDmVariantTemplate(
  campaignId: string,
  variantId: string,
  // baseBodyDigest = プロンプト表示時に返された bodyDigest。別の画面が先に保存していたら 409。
  body: { body: string; promptDigest: string; baseBodyDigest: string },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { changed: true, clearedCount: 0, bodyDigest: "0".repeat(64) };
  }
  // bodyDigest = 保存後の原本の指紋。画面はこれを次の保存に使う（取り直さない）。
  return apiFetch<{ changed: boolean; clearedCount?: number; bodyDigest: string }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/variants/${variantId}/template`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

export async function applySaleDmVariantTemplate(
  campaignId: string,
  variantId: string,
  // bodyDigest = 画面が表示している原本の指紋。別の画面が差し替えていたら 409。
  body: { overwriteExisting?: boolean; bodyDigest: string },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { appliedCount: 0, skippedScopeCount: 0, skippedTagCount: 0 };
  }
  return apiFetch<{ appliedCount: number; skippedScopeCount: number; skippedTagCount: number }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/variants/${variantId}/apply`,
    { method: "POST", body: JSON.stringify(body) },
  );
}

// ---- LP型(設計 2026-09-08 §2.1/§2.2)
export async function createSaleDmLpVariant(campaignId: string, body: { label: string; options: SaleDmLpVariantOptions }) {
  if (USE_MOCK) {
    await mockDelay();
    return { lpVariant: { id: `mock-lp-${body.label}`, label: body.label, ...body.options, headline: null, templateFrozenAt: null } as SaleDmLpVariant };
  }
  return apiFetch<{ lpVariant: SaleDmLpVariant }>(`/api/properties/sale-dm/campaigns/${campaignId}/lp-variants`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updateSaleDmLpVariant(campaignId: string, lpId: string, body: { label?: string; options?: Partial<SaleDmLpVariantOptions> }) {
  if (USE_MOCK) {
    await mockDelay();
    return { lpVariant: { id: lpId } as SaleDmLpVariant };
  }
  return apiFetch<{ lpVariant: SaleDmLpVariant }>(`/api/properties/sale-dm/campaigns/${campaignId}/lp-variants/${lpId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function deleteSaleDmLpVariant(campaignId: string, lpId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { deleted: lpId };
  }
  return apiFetch<{ deleted: string }>(`/api/properties/sale-dm/campaigns/${campaignId}/lp-variants/${lpId}`, { method: "DELETE" });
}

export async function fetchSaleDmLpVariantPrompt(campaignId: string, lpId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { prompt: "（モック）LP用プロンプト", digest: "0".repeat(64), frozen: false, rawTemplate: null as string | null, bodyDigest: "0".repeat(64) };
  }
  return apiFetch<{ prompt: string; digest: string; frozen: boolean; frozenReason?: "settled" | "marked" | null; rawTemplate: string | null; bodyDigest: string }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/lp-variants/${lpId}/prompt`,
  );
}

export async function saveSaleDmLpVariantTemplate(
  campaignId: string,
  lpId: string,
  body: { body: string; promptDigest: string; baseBodyDigest: string },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { changed: true, bodyDigest: "0".repeat(64), parts: { headline: "見出し", lead: null as string | null, faqCount: 0, bodyLength: 0, mediaDropped: 0 } };
  }
  return apiFetch<{ changed: boolean; bodyDigest: string; parts?: { headline: string; lead: string | null; faqCount: number; bodyLength: number; mediaDropped?: number } }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/lp-variants/${lpId}/template`,
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  );
}

// ---- LP用の写真と図(設計 2026-09-08 §2.3)
export async function fetchSaleDmLpAssets() {
  if (USE_MOCK) { await mockDelay(); return { assets: [] as SaleDmLpAsset[] }; }
  return apiFetch<{ assets: SaleDmLpAsset[] }>(`/api/properties/sale-dm/lp-assets`);
}

export async function uploadSaleDmLpAsset(blob: Blob, fileName: string, label?: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { asset: { id: "mock-asset", publicId: "0".repeat(32), mime: "image/jpeg", width: 1, height: 1, bytes: blob.size, label: label ?? null, createdAt: new Date().toISOString(), referenced: false } as SaleDmLpAsset };
  }
  const fd = new FormData();
  fd.append("file", blob, fileName);
  if (label && label.trim()) fd.append("label", label.trim());
  // multipart は Content-Type を付けない(ブラウザが boundary 付きで付ける)。
  return apiFetch<{ asset: SaleDmLpAsset }>(`/api/properties/sale-dm/lp-assets`, { method: "POST", body: fd });
}

export async function deleteSaleDmLpAsset(assetId: string) {
  if (USE_MOCK) { await mockDelay(); return { deleted: assetId }; }
  return apiFetch<{ deleted: string }>(`/api/properties/sale-dm/lp-assets/${assetId}`, { method: "DELETE" });
}

export async function fetchSaleDmLpMedia(campaignId: string, lpId: string) {
  if (USE_MOCK) { await mockDelay(); return { plan: { hero: null, sections: [] }, headings: [], frozen: false, assets: [] } as SaleDmLpMediaResponse; }
  return apiFetch<SaleDmLpMediaResponse>(`/api/properties/sale-dm/campaigns/${campaignId}/lp-variants/${lpId}/media`);
}

export async function saveSaleDmLpMedia(campaignId: string, lpId: string, plan: SaleDmLpMediaPlan) {
  if (USE_MOCK) { await mockDelay(); return { plan, assetCount: 0, figureCount: 0 }; }
  return apiFetch<{ plan: SaleDmLpMediaPlan; assetCount: number; figureCount: number }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/lp-variants/${lpId}/media`,
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(plan) },
  );
}

export async function fetchSaleDmLpImagePrompt(campaignId: string, lpId: string, q: { slot: "hero" | "section"; heading?: string; style?: "photo" | "illustration" | "flat" }) {
  if (USE_MOCK) { await mockDelay(); return { prompt: "（モック）画像プロンプト" }; }
  const p = new URLSearchParams({ slot: q.slot });
  if (q.heading) p.set("heading", q.heading);
  if (q.style) p.set("style", q.style);
  return apiFetch<{ prompt: string }>(`/api/properties/sale-dm/campaigns/${campaignId}/lp-variants/${lpId}/image-prompt?${p.toString()}`);
}

// ---------- DMの種類(台帳・設計 2026-09-27 §3.6) ----------

/** 選択肢(物件の欄・発送の画面用)。中身(文面・設定)は含まない。 */
type SaleDmScenarioOptionBase = { id: string; name: string; sortOrder: number; autoKey: string | null };
/** ready = 手紙の本文が登録済みか(文面そのものは返さない)。作成画面の初期選択・「種類を変える」で使う。 */
export type SaleDmScenarioOption = SaleDmScenarioOptionBase & { ready: boolean };
/** 一覧(管理者)。文面は返さず「登録済みか」だけ。 */
export type SaleDmScenarioSummary = SaleDmScenarioOptionBase & { active: boolean; hasLetter: boolean; hasLp: boolean; updatedAt: string };
export type SaleDmScenario = {
  id: string;
  name: string;
  autoKey: string | null;
  sortOrder: number;
  active: boolean;
  designTemplate: string | null;
  tone: string | null;
  length: string | null;
  appeal: string | null;
  strength: string | null;
  extraInstruction: string | null;
  letterBodyTemplate: string | null;
  lpTone: string | null;
  lpLength: string | null;
  lpAppeal: string | null;
  lpStrength: string | null;
  lpRawTemplate: string | null;
  lpHeadline: string | null;
  lpBodyText: string | null;
  // 手紙のイラスト(設計 2026-10-05)。描画用(src は /lp-assets/<publicId>)。
  letterIllustrationAssetId: string | null;
  letterIllustration: { src: string; width: number; height: number } | null;
  /** 広告用の公開ページの公開名(/lp/<公開名>・設計 2026-10-20)。null=公開しない。 */
  publicSlug: string | null;
  /** 検索に載せるときのリンクの名前(2026-12-09)。null=検索に載せない。 */
  searchLinkLabel: string | null;
};
/** PATCH で変えられる項目(サーバーの saleDmScenarioPatchSchema と同じ)。 */
export type SaleDmScenarioPatch = Partial<
  Pick<
    SaleDmScenario,
    "name" | "sortOrder" | "active" | "designTemplate" | "tone" | "length" | "appeal" | "strength" | "extraInstruction" | "lpTone" | "lpLength" | "lpAppeal" | "lpStrength" | "publicSlug" | "searchLinkLabel"
  >
>;

const SCENARIO_BASE = "/api/properties/sale-dm/scenarios";

export async function fetchSaleDmScenarioOptions(): Promise<SaleDmScenarioOption[]> {
  if (USE_MOCK) { await mockDelay(); return []; }
  return (await apiFetch<{ scenarios: SaleDmScenarioOption[] }>(`${SCENARIO_BASE}/options`)).scenarios;
}

/** 「使わない」・削除済みも含めた見出し情報(変更履歴で過去の値を名前で出す用)。中身は含まない。 */
export type SaleDmScenarioOptionAll = SaleDmScenarioOption & { active: boolean; deleted: boolean };

export async function fetchSaleDmScenarioOptionsAll(): Promise<SaleDmScenarioOptionAll[]> {
  if (USE_MOCK) { await mockDelay(); return []; }
  return (await apiFetch<{ scenarios: SaleDmScenarioOptionAll[] }>(`${SCENARIO_BASE}/options?includeInactive=1`)).scenarios;
}

export async function fetchSaleDmScenarios(): Promise<SaleDmScenarioSummary[]> {
  if (USE_MOCK) { await mockDelay(); return []; }
  return (await apiFetch<{ scenarios: SaleDmScenarioSummary[] }>(SCENARIO_BASE)).scenarios;
}

export async function createSaleDmScenario(name: string): Promise<{ id: string }> {
  if (USE_MOCK) { await mockDelay(); return { id: "mock-scenario" }; }
  return apiFetch<{ id: string }>(SCENARIO_BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

export async function fetchSaleDmScenario(id: string): Promise<SaleDmScenario> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id, name: "モックの種類", autoKey: null, sortOrder: 10, active: true,
      designTemplate: null, tone: null, length: null, appeal: null, strength: null, extraInstruction: null, letterBodyTemplate: null,
      lpTone: null, lpLength: null, lpAppeal: null, lpStrength: null, lpRawTemplate: null, lpHeadline: null, lpBodyText: null,
      letterIllustrationAssetId: null, letterIllustration: null, publicSlug: null, searchLinkLabel: null,
    };
  }
  return (await apiFetch<{ scenario: SaleDmScenario }>(`${SCENARIO_BASE}/${id}`)).scenario;
}

export async function updateSaleDmScenario(id: string, patch: SaleDmScenarioPatch): Promise<{ changedFields: string[] }> {
  if (USE_MOCK) { await mockDelay(); return { changedFields: Object.keys(patch) }; }
  return apiFetch<{ changedFields: string[] }>(`${SCENARIO_BASE}/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function deleteSaleDmScenario(id: string): Promise<void> {
  if (USE_MOCK) { await mockDelay(); return; }
  await apiFetch<{ ok: true }>(`${SCENARIO_BASE}/${id}`, { method: "DELETE" });
}

/** 手紙(kind="letter")/LP(kind="lp")の指示文。書き方の設定が揃っていなければ 400。 */
export async function fetchSaleDmScenarioPrompt(
  id: string,
  kind: "letter" | "lp",
): Promise<{ prompt: string; digest: string; bodyDigest: string; body: string | null }> {
  if (USE_MOCK) { await mockDelay(); return { prompt: "（モック）指示文", digest: "mock", bodyDigest: "mock", body: null }; }
  return apiFetch(`${SCENARIO_BASE}/${id}/${kind === "letter" ? "prompt" : "lp-prompt"}`);
}

/** 台帳の手紙のイラストを選ぶ(assetId)/外す(null)。管理者だけ。 */
export async function saveSaleDmScenarioLetterIllustration(
  id: string,
  assetId: string | null,
): Promise<{ letterIllustrationAssetId: string | null; letterIllustration: { src: string; width: number; height: number } | null }> {
  if (USE_MOCK) { await mockDelay(); return { letterIllustrationAssetId: assetId, letterIllustration: null }; }
  return apiFetch(`${SCENARIO_BASE}/${id}/letter-illustration`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ assetId }),
  });
}

export async function saveSaleDmScenarioTemplate(
  id: string,
  kind: "letter" | "lp",
  input: { body: string; promptDigest: string; baseBodyDigest: string },
): Promise<{ changed: boolean; bodyDigest: string; mediaDropped?: number }> {
  if (USE_MOCK) { await mockDelay(); return { changed: true, bodyDigest: "mock" }; }
  return apiFetch(`${SCENARIO_BASE}/${id}/${kind === "letter" ? "template" : "lp-template"}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/**
 * 「写真と図」の共用部品(LpMediaPanel)の呼び先。発送のLP型と台帳のLPの両方を同じ部品で
 * 扱うため、部品は呼び先をこの形で受け取る(プレビューの URL は LpPreviewPanel へ別に渡す)。
 * ⚠呼び出し側は useMemo で固定して渡すこと(LpMediaPanel は api が変わるたびに読み直す)。
 */
export type LpMediaApi = {
  load: () => Promise<SaleDmLpMediaResponse>;
  save: (plan: SaleDmLpMediaPlan) => Promise<{ assetCount: number; figureCount: number }>;
  imagePrompt: (q: { slot: "hero" | "section"; heading?: string; style: "photo" | "illustration" | "flat" }) => Promise<{ prompt: string }>;
};

export function campaignLpMediaApi(campaignId: string, lpId: string): LpMediaApi {
  return {
    load: () => fetchSaleDmLpMedia(campaignId, lpId),
    save: (plan) => saveSaleDmLpMedia(campaignId, lpId, plan),
    imagePrompt: (q) => fetchSaleDmLpImagePrompt(campaignId, lpId, q),
  };
}

export const SCENARIO_PREVIEW_URL = (scenarioId: string, device: "sp" | "pc") =>
  `${SCENARIO_BASE}/${scenarioId}/preview?device=${device}`;

export function scenarioLpMediaApi(scenarioId: string): LpMediaApi {
  return {
    load: async () => {
      if (USE_MOCK) { await mockDelay(); return { plan: { hero: null, sections: [] }, headings: [], frozen: false, assets: [] }; }
      // 台帳には送付の実績が無いので「凍結」は無い(応答にも frozen は含まれない)。
      const r = await apiFetch<Omit<SaleDmLpMediaResponse, "frozen">>(`${SCENARIO_BASE}/${scenarioId}/media`);
      return { ...r, frozen: false, frozenReason: null };
    },
    save: async (plan) => {
      if (USE_MOCK) { await mockDelay(); return { assetCount: 0, figureCount: 0 }; }
      return apiFetch<{ plan: SaleDmLpMediaPlan; assetCount: number; figureCount: number }>(`${SCENARIO_BASE}/${scenarioId}/media`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(plan),
      });
    },
    imagePrompt: async (q) => {
      if (USE_MOCK) { await mockDelay(); return { prompt: "（モック）画像プロンプト" }; }
      const p = new URLSearchParams({ slot: q.slot, style: q.style });
      if (q.heading) p.set("heading", q.heading);
      return apiFetch<{ prompt: string }>(`${SCENARIO_BASE}/${scenarioId}/image-prompt?${p.toString()}`);
    },
  };
}

export async function assignSaleDmVariants(
  campaignId: string,
  body: {
    mode: "auto" | "manual";
    order?: "sequential" | "random";
    assignments?: { recipientId: string; variantId: string }[];
    lpAssignments?: { recipientId: string; lpVariantId: string | null }[];
  },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { assigned: 0, perVariant: {} as Record<string, number>, assignedLp: 0, perLpVariant: {} as Record<string, number> };
  }
  return apiFetch<{ assigned: number; perVariant: Record<string, number>; assignedLp: number; perLpVariant: Record<string, number> }>(
    `/api/properties/sale-dm/campaigns/${campaignId}/assign`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

// 物件の「宛先不明」フラグを手動解除(任意で dmStatus を send/hold へ戻す)。
export async function clearSaleDmUndeliverable(propertyId: string, body?: { restoreDmStatus?: "send" | "hold" }) {
  if (USE_MOCK) {
    await mockDelay();
    return { id: propertyId, dmStatus: body?.restoreDmStatus ?? "no_send" };
  }
  return apiFetch<{ id: string; dmStatus: string }>(`/api/properties/${propertyId}/clear-dm-undeliverable`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
}

// 下書き(draft)を一括で確定(confirmed)にする。印刷対象は confirmed のみ。
export async function confirmSaleDmDrafts(ids: string[]) {
  if (USE_MOCK) {
    await mockDelay();
    return { count: ids.length };
  }
  return apiFetch<{ count: number }>("/api/properties/sale-dm/drafts/confirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
}

// 確定済み(confirmed)の宛先を確定前(draft)に戻す(間違えて確定したとき・2026-12-13)。
// 本文は残す。送付済みが1通でも混ざっていればサーバーが全体を断る(409)。型の凍結印は残る。
export async function unconfirmSaleDmDrafts(ids: string[]) {
  if (USE_MOCK) {
    await mockDelay();
    return { count: ids.length };
  }
  return apiFetch<{ count: number }>("/api/properties/sale-dm/drafts/unconfirm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
}

// 確定済み(confirmed)の下書きを送付済み(sent)にする(配達結果/反響の入力が解禁)。
export async function markSaleDmDraftSent(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { id, status: "sent" };
  }
  return apiFetch<{ id: string; status: string }>(`/api/properties/sale-dm/drafts/${id}/mark-sent`, {
    method: "POST",
  });
}

// 印刷用 HTML / DM差込CSV の URL(GET・別タブ/ダウンロード)。
export function saleDmPrintUrl(campaignId: string): string {
  return `/api/properties/sale-dm/campaigns/${campaignId}/print`;
}
export function saleDmExportUrl(campaignId: string): string {
  return `/api/properties/sale-dm/campaigns/${campaignId}/export`;
}

// ---------- 売却DM 設定(管理者) ----------
// 設定状況。APIキーは値を返さず hasAnthropicKey/hasOpenaiKey(設定済/未設定)のみ。
export interface SaleDmSettings {
  provider: string | null;
  model: string | null;
  trackingBaseUrl: string | null;
  lpUrl: string | null;
  senderName: string | null;
  senderContact: string | null;
  privacyText: string | null;
  /** 広告用の公開ページだけに入れる Google のタグ ID(G-/AW-/GT-)と申込完了のコンバージョン ラベル(設計 2026-10-20)。 */
  googleTagId: string | null;
  googleConvLabel: string | null;
  hasAnthropicKey: boolean;
  hasOpenaiKey: boolean;
  encryptionConfigured: boolean;
  updatedAt: string | null;
}

const EMPTY_SALE_DM_SETTINGS: SaleDmSettings = {
  provider: null, model: null, trackingBaseUrl: null, lpUrl: null,
  senderName: null, senderContact: null, privacyText: null, googleTagId: null, googleConvLabel: null,
  hasAnthropicKey: false, hasOpenaiKey: false,
  encryptionConfigured: false, updatedAt: null,
};

export async function fetchSaleDmSettings(): Promise<{ data: SaleDmSettings }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { ...EMPTY_SALE_DM_SETTINGS } };
  }
  return apiFetch<{ data: SaleDmSettings }>("/api/admin/sale-dm-settings");
}

// 部分更新。APIキーは指定時のみ送る(空文字=クリア・未指定=現状維持)。
export async function updateSaleDmSettings(body: {
  // 画面から送るのは4項目だけ(AI関連の欄は 2026-09-12 に画面から外した。
  // サーバー側は部分更新なので、送らない列は触られない)。
  trackingBaseUrl?: string;
  lpUrl?: string;
  senderName?: string;
  senderContact?: string;
  privacyText?: string;
  googleTagId?: string;
  googleConvLabel?: string;
}): Promise<{ data: SaleDmSettings }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { ...EMPTY_SALE_DM_SETTINGS } };
  }
  return apiFetch<{ data: SaleDmSettings }>("/api/admin/sale-dm-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ---------- 会社情報(会社帯・管理者設定) ----------

export interface CompanyProfileSettings {
  nameJa: string;
  license: string;
  tel: string;
  fax: string;
  email: string;
  hp: string;
  address: string;
  updatedAt: string | null;
}

export const EMPTY_COMPANY_PROFILE_SETTINGS: CompanyProfileSettings = {
  nameJa: "", license: "", tel: "", fax: "", email: "", hp: "", address: "", updatedAt: null,
};

export async function fetchCompanySettings(): Promise<{ data: CompanyProfileSettings }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { ...EMPTY_COMPANY_PROFILE_SETTINGS } };
  }
  return apiFetch<{ data: CompanyProfileSettings }>("/api/admin/company-settings");
}

// 部分更新。空文字=クリア(→既定 COMPANY_INFO へフォールバック)・未指定=現状維持。
export async function updateCompanySettings(body: {
  nameJa?: string;
  license?: string;
  tel?: string;
  fax?: string;
  email?: string;
  hp?: string;
  address?: string;
}): Promise<{ data: CompanyProfileSettings }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { ...EMPTY_COMPANY_PROFILE_SETTINGS } };
  }
  return apiFetch<{ data: CompanyProfileSettings }>("/api/admin/company-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ---------- メール送信設定(管理者・査定申込の通知メール) ----------

// パスワードは値を返さず hasPassword(設定済/未設定)のみ。GET/PUT 共通形式。
export interface MailSettings {
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUser: string | null;
  hasPassword: boolean;
  fromAddress: string | null;
  appBaseUrl: string | null;
  inquiryMailDetail: "minimal" | "full";
  // 申込者への受付メール(自動返信)。件名・本文が null のときは下の既定の文面を送る。
  inquiryAutoReplyEnabled: boolean;
  inquiryAutoReplySubject: string | null;
  inquiryAutoReplyBody: string | null;
  inquiryAutoReplyDefaultSubject: string;
  inquiryAutoReplyDefaultBody: string;
  // 資料請求への資料送付メールのひな形。null のときは既定の文面を使う。
  materialSendSubject: string | null;
  materialSendBody: string | null;
  materialSendDefaultSubject: string;
  materialSendDefaultBody: string;
  // この設定で通知メールが送れる状態かどうか(サーバー側 isMailConfigComplete と同じ判定)。
  complete: boolean;
  // false のとき、サーバーに暗号化キーが無くパスワードを保存できない。
  cryptoConfigured: boolean;
  // 通知を受け取る利用者数。0 のとき、設定を完了させても届く先が無い。
  notifyRecipientCount: number;
}

const EMPTY_MAIL_SETTINGS: MailSettings = {
  smtpHost: null,
  smtpPort: 465,
  smtpSecure: true,
  smtpUser: null,
  hasPassword: false,
  fromAddress: null,
  appBaseUrl: null,
  inquiryMailDetail: "minimal",
  inquiryAutoReplyEnabled: false,
  inquiryAutoReplySubject: null,
  inquiryAutoReplyBody: null,
  inquiryAutoReplyDefaultSubject: "査定のお申し込みを受け付けました",
  inquiryAutoReplyDefaultBody: "このたびは査定のお申し込みをいただき、ありがとうございます。\n内容を確認のうえ、担当者よりご連絡いたします。",
  materialSendSubject: null,
  materialSendBody: null,
  materialSendDefaultSubject: "【資料送付】{物件名}",
  materialSendDefaultBody: "{会社名}\n{担当者名} 様\n\nお世話になっております。\nお問い合わせいただきました「{物件名}」の資料をお送りいたします。\nご確認のほど、よろしくお願いいたします。\n\n{自分の名前}",
  complete: false,
  cryptoConfigured: true,
  notifyRecipientCount: 0,
};

export async function getMailSettings(): Promise<{ data: MailSettings }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { ...EMPTY_MAIL_SETTINGS } };
  }
  return apiFetch<{ data: MailSettings }>("/api/admin/mail-settings");
}

// 部分更新。smtpPassword は指定時のみ送る(空文字=クリア・未指定=現状維持=画面には値を返さない)。
export async function updateMailSettings(body: {
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPassword?: string;
  fromAddress?: string;
  appBaseUrl?: string;
  inquiryMailDetail?: "minimal" | "full";
  inquiryAutoReplyEnabled?: boolean;
  // 空文字=既定の文面に戻す。
  inquiryAutoReplySubject?: string;
  inquiryAutoReplyBody?: string;
  // 資料送付メールのひな形。空文字=既定の文面に戻す。
  materialSendSubject?: string;
  materialSendBody?: string;
}): Promise<{ data: MailSettings }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { ...EMPTY_MAIL_SETTINGS } };
  }
  return apiFetch<{ data: MailSettings }>("/api/admin/mail-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// 追客メール(ステップメール)の設定。設計 docs/superpowers/specs/2026-11-16-inquiry-followup-mail-design.md
export type LeadFollowupStep = { delayDays: number; subject: string; body: string };
export interface LeadFollowupSettings {
  enabled: boolean;
  enabledAt: string | null;
  version: number;
  steps: { new: LeadFollowupStep[]; hold: LeadFollowupStep[] };
  usingDefaultSlots: boolean;
  setupProblems: string[];
  footerPreview: string;
}

/** 追客メールの様子(画面に出す形・アドレスや本文は入らない)。 */
export type LeadFollowupView = FollowupView;
export type LeadFollowupStopResponse = { result: "stopped" | "created" | "already"; followup: LeadFollowupView };

// 物件の追客メールの様子。所有者のメールを見られない人には visible=false(中身なし)。
export async function getPropertyLeadFollowup(propertyId: string): Promise<{ visible: boolean; followup: LeadFollowupView | null }> {
  if (USE_MOCK) {
    await mockDelay();
    return { visible: true, followup: { state: "none", label: "まだ始まっていません", canStop: true, stopped: null, sends: [] } };
  }
  return apiFetch(`/api/properties/${propertyId}/lead-followup`);
}

// 物件の「追客を止める」(止めたら終わり・再開なし)。
export async function stopPropertyLeadFollowup(propertyId: string): Promise<LeadFollowupStopResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return { result: "created", followup: { state: "stopped", label: "止まっています(担当が止めた)", canStop: false, stopped: { reason: "担当が止めた", at: new Date().toISOString(), by: "モック" }, sends: [] } };
  }
  return apiFetch(`/api/properties/${propertyId}/lead-followup`, { method: "POST" });
}

export async function getLeadFollowupSettings(): Promise<{ data: LeadFollowupSettings }> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      data: {
        enabled: false,
        enabledAt: null,
        version: 0,
        steps: { new: [], hold: [] },
        usingDefaultSlots: true,
        setupProblems: [],
        footerPreview: "",
      },
    };
  }
  return apiFetch<{ data: LeadFollowupSettings }>("/api/admin/lead-followup");
}

export async function updateLeadFollowupSettings(body: {
  version: number;
  enabled: boolean;
  steps: { new: LeadFollowupStep[]; hold: LeadFollowupStep[] };
}): Promise<{ data: LeadFollowupSettings }> {
  if (USE_MOCK) {
    await mockDelay();
    return getLeadFollowupSettings();
  }
  return apiFetch<{ data: LeadFollowupSettings }>("/api/admin/lead-followup", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// テスト送信。保存済みの設定で送る(サーバー側は現在の DB 値を使う・未保存の変更は反映されない)。
// 失敗(502)は toApiError が smtpCode を運ぶので、呼び出し元は apiErrorSmtpCode(e) で取り出す。
// kind="auto_reply" は、申込者への受付メール(保存済みの文面)を自分あてに送る。
export async function sendMailSettingsTest(kind: "notify" | "auto_reply" = "notify"): Promise<{ data: { result: string } }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { result: "sent" } };
  }
  return apiFetch<{ data: { result: string } }>("/api/admin/mail-settings/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind }),
  });
}

// ⚠謄本取得の資格情報(DB保存)の API は撤去した(@codex #411 R2 P1・2026-08-24)。
//   設定画面を廃止したのに書き込み口だけ残ると、DB に資格情報を作れるのに
//   **消す手段が無い**状態を招き、環境変数を入れ替えても古い DB の値が優先されて
//   謄本取得が止まり得る。実測: 本番は暗号化キー未設定・registry_fetch_config は
//   0行=作られたことがない。資格情報は環境変数の共通アカウントだけを使う。

// ---------- Next Actions ----------

export async function fetchNextActions(
  propertyId: string,
  includeCompleted = false,
) {
  if (USE_MOCK) {
    await mockDelay();
    let actions = MOCK_NEXT_ACTIONS.filter(
      (a) => a.propertyId === propertyId,
    );
    if (!includeCompleted) {
      actions = actions.filter((a) => !a.isCompleted);
    }
    return { data: actions };
  }
  const params = includeCompleted ? "?includeCompleted=true" : "";
  return apiFetch<{ data: typeof MOCK_NEXT_ACTIONS }>(
    `/api/properties/${propertyId}/next-actions${params}`,
  );
}

export async function createNextAction(
  propertyId: string,
  data: { content: string; actionType?: string | null; scheduledAt: string; scheduledTime?: string | null; assignedTo: string },
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id: "na-mock-" + Date.now(),
      propertyId,
      content: data.content,
      actionType: data.actionType ?? null,
      scheduledAt: data.scheduledAt,
      isCompleted: false,
      completedAt: null,
      assignee: { id: data.assignedTo, name: "モックユーザー" },
      creator: { id: "u1", name: "田中太郎" },
      createdAt: new Date().toISOString(),
    };
  }
  return apiFetch(`/api/properties/${propertyId}/next-actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function updateNextAction(
  propertyId: string,
  actionId: string,
  data: Record<string, unknown>,
) {
  if (USE_MOCK) {
    await mockDelay();
    return { id: actionId, ...data };
  }
  return apiFetch(`/api/properties/${propertyId}/next-actions/${actionId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

/** keepalive=タブを閉じる途中でも送り切る(M36 消したあと5秒は取り消せる)。 */
export async function deleteNextAction(propertyId: string, actionId: string, opts: { keepalive?: boolean } = {}) {
  if (USE_MOCK) {
    await mockDelay();
    return { message: "削除しました" };
  }
  return apiFetch(`/api/properties/${propertyId}/next-actions/${actionId}`, {
    method: "DELETE",
    ...(opts.keepalive ? { keepalive: true } : {}),
  });
}

// ---------- Attachments ----------

export async function fetchAttachments(propertyId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: MOCK_ATTACHMENTS };
  }
  return apiFetch<{ data: typeof MOCK_ATTACHMENTS }>(
    `/api/properties/${propertyId}/attachments`,
  );
}

/** ゴミ箱から戻す(管理のゴミ箱と同じ窓口・M36 の「元に戻す」)。 */
export async function restoreAttachment(propertyId: string, attachmentId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { message: "復元しました" };
  }
  return apiFetch(`/api/properties/${propertyId}/attachments/${attachmentId}/restore`, {
    method: "POST",
  });
}

export async function deleteAttachment(propertyId: string, attachmentId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { message: "削除しました" };
  }
  return apiFetch(`/api/properties/${propertyId}/attachments/${attachmentId}`, {
    method: "DELETE",
  });
}

/** 種類が空の謄本に種類(全部事項・所有者事項)を付ける(2026-12-12)。付いている種類は直せない(409)。 */
export async function setRegistryAttachmentType(
  propertyId: string,
  attachmentId: string,
  registryCertificateType: "owner" | "all",
) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { id: attachmentId, registryCertificateType } };
  }
  return apiFetch(`/api/properties/${propertyId}/attachments/${attachmentId}/registry-type`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ registryCertificateType }),
  });
}

/**
 * 「謄本に移す」(type=registry)・「通常に戻す」(type=general)(2026-12-14 発注者)。
 * 戻せるのは「謄本に移す」で移した謄本だけ(サーバーが操作の記録で確かめる)。
 */
export async function changeAttachmentType(
  propertyId: string,
  attachmentId: string,
  type: "registry" | "general",
): Promise<{
  data: {
    id: string;
    type: string;
    registryCertificateType: string | null;
    movedFromGeneral: boolean;
    statusRaised: boolean;
    statusReverted: boolean;
    registryNotice: string | null;
  };
}> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      data: {
        id: attachmentId,
        type,
        registryCertificateType: null,
        movedFromGeneral: type === "registry",
        statusRaised: false,
        statusReverted: false,
        registryNotice: null,
      },
    };
  }
  return apiFetch(`/api/properties/${propertyId}/attachments/${attachmentId}/attachment-type`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type }),
  });
}

/** 書類の種類を人が決め直す(null=その他)。段階とそろえた名前はサーバーが種類から作り直す。 */
export async function updateAttachmentKind(
  propertyId: string,
  attachmentId: string,
  docKind: string | null,
) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { id: attachmentId, docKind } };
  }
  return apiFetch(`/api/properties/${propertyId}/attachments/${attachmentId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ docKind }),
  });
}

// ---------- 人が作った添付ファイルの種類(2026-11-30) ----------

export interface CustomDocKindData {
  id: string;
  code: string;
  name: string;
  stage: string;
  sortOrder: number;
  isActive: boolean;
}

/** 作った種類の一覧(使わない種類も含む)と、この人が作れるか・直せるか。 */
export async function fetchCustomDocKinds(): Promise<{ kinds: CustomDocKindData[]; canCreate: boolean; canManage: boolean }> {
  if (USE_MOCK) {
    await mockDelay();
    return { kinds: [], canCreate: true, canManage: true };
  }
  return apiFetch("/api/doc-kinds");
}

/** 種類を新しく作る(段階は ①〜⑤)。 */
export async function createCustomDocKind(input: { name: string; stage: string }): Promise<{ kind: CustomDocKindData }> {
  return apiFetch("/api/doc-kinds", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/** 作った種類を直す(管理者だけ)。 */
export async function updateCustomDocKind(
  id: string,
  patch: { name?: string; stage?: string; move?: "up" | "down"; isActive?: boolean },
): Promise<{ kind: CustomDocKindData; movedAttachments: number; retitledAttachments: number }> {
  return apiFetch(`/api/admin/doc-kinds/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

/** 作った種類ごとの使われている件数(管理者だけ・0件の種類だけ消せる)。 */
export async function fetchCustomDocKindUsage(): Promise<{ usage: Record<string, { attachments: number; inbox: number }> }> {
  if (USE_MOCK) {
    await mockDelay();
    return { usage: {} };
  }
  return apiFetch("/api/admin/doc-kinds");
}

/** 作った種類を消す(管理者だけ・使われていない種類だけ。使われていれば 409 の文が返る)。 */
export async function deleteCustomDocKind(id: string): Promise<{ deleted: string }> {
  return apiFetch(`/api/admin/doc-kinds/${id}`, { method: "DELETE" });
}

// ---------- Change Logs ----------

export async function fetchChangeLogs(
  propertyId: string,
  page = 1,
  filters?: { fieldName?: string; source?: string; from?: string; to?: string },
) {
  if (USE_MOCK) {
    await mockDelay();
    const logs = MOCK_CHANGE_LOGS.filter((l) => l.targetId === propertyId);
    return {
      data: logs,
      pagination: { page, limit: 50, total: logs.length, totalPages: 1 },
      fieldNames: [] as string[],
      sources: [] as string[],
      buildingNames: {} as Record<string, string>,
      userNames: {} as Record<string, string>,
    };
  }
  const params = new URLSearchParams({ page: String(page) });
  if (filters?.fieldName) params.set("fieldName", filters.fieldName);
  if (filters?.source) params.set("source", filters.source);
  if (filters?.from) params.set("from", filters.from);
  if (filters?.to) params.set("to", filters.to);
  return apiFetch<{
    data: typeof MOCK_CHANGE_LOGS;
    pagination: unknown;
    fieldNames?: string[];
    sources?: string[];
    /** このページの「棟」「担当者」の値(ID)の名前。無い ID は削除・統合された棟など(2026-11-15)。 */
    buildingNames?: Record<string, string>;
    userNames?: Record<string, string>;
  }>(`/api/properties/${propertyId}/change-logs?${params}`);
}

// ---------- Candidates ----------

export async function fetchCandidates(propertyId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: MOCK_CANDIDATES, scanTruncated: false };
  }
  return apiFetch<{ data: typeof MOCK_CANDIDATES; scanTruncated?: boolean }>(
    `/api/properties/${propertyId}/candidates`,
  );
}

// ---------- Quality Check ----------

// 各ルールの全体件数・続き取得情報（非PII）。route の RuleMeta と対応。
export interface QualityRuleMeta {
  rule: string;
  severity: "error" | "warning" | "info";
  totalCount: number;
  returnedCount: number;
  offset: number;
  hasMore: boolean;
  nextOffset: number | null;
}

// params 省略時は既定モード（summary + 各ルール先頭ページ + rules メタ）。
// rule/offset/limit 指定時はそのルールの1ページ分のみ（data + rules[1件]）を取得（残り issue の追加取得用）。
// propertyIds 指定時は scoped モード（指定物件のみ判定 + warningPropertiesTotal）。一覧バッジ用（17-C F2）。
export async function fetchQualityCheck(params?: {
  rule?: string;
  offset?: number;
  limit?: number;
  propertyIds?: string[];
}) {
  if (USE_MOCK) {
    await mockDelay();
    const scopedIds = params?.propertyIds;
    const issues = scopedIds
      ? MOCK_QUALITY_ISSUES.filter((i) => scopedIds.includes(i.propertyId))
      : MOCK_QUALITY_ISSUES;
    return {
      data: issues,
      summary: {
        total: issues.length,
        errors: issues.filter((i) => i.severity === "error").length,
        warnings: issues.filter((i) => i.severity === "warning").length,
        info: issues.filter((i) => i.severity === "info").length,
        propertiesChecked: scopedIds ? scopedIds.length : MOCK_PROPERTIES.length,
        issuesReturned: issues.length,
        issuesLimited: false,
        issueLimit: issues.length,
      },
      rules: [] as QualityRuleMeta[],
      // scoped モード時のみ（server 実装と同じ）: 警告(error/warning)あり物件の全体実数。
      ...(scopedIds
        ? {
            warningPropertiesTotal: new Set(
              MOCK_QUALITY_ISSUES.filter((i) => i.severity !== "info").map(
                (i) => i.propertyId,
              ),
            ).size,
          }
        : {}),
    };
  }
  const qs = new URLSearchParams();
  if (params?.rule) qs.set("rule", params.rule);
  if (params?.offset != null) qs.set("offset", String(params.offset));
  if (params?.limit != null) qs.set("limit", String(params.limit));
  if (params?.propertyIds) qs.set("propertyIds", params.propertyIds.join(","));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<{
    data: typeof MOCK_QUALITY_ISSUES;
    summary?: unknown;
    rules?: QualityRuleMeta[];
    warningPropertiesTotal?: number;
    /** 謄本の名義の比べ直し待ち(情報・既定のモードだけ) */
    registryOwnerCheckPending?: number;
    /** 謄本の名義の確認の画面を開けるか(リンクを出すか) */
    canOpenRegistryOwnerReview?: boolean;
  }>(`/api/properties/quality-check${suffix}`);
}

// ---------- Users ----------

export async function fetchUsers() {
  if (USE_MOCK) {
    await mockDelay();
    return { data: MOCK_USERS };
  }
  return apiFetch<{ data: typeof MOCK_USERS }>("/api/users");
}

// ---------- 利用者ごとの査定申込の通知先(管理者) ----------

export interface UserInquiryNotify {
  enabled: boolean;
  // null=ログインの email に送る。
  email: string | null;
  loginEmail: string;
  // false のとき、enabled=true でもこの人には通知が届かない(売却DMを使う権限が無い)。
  canUseSaleDm: boolean;
}

const EMPTY_USER_INQUIRY_NOTIFY: UserInquiryNotify = {
  enabled: false,
  email: null,
  loginEmail: "",
  canUseSaleDm: true,
};

export async function getUserInquiryNotify(id: string): Promise<{ data: UserInquiryNotify }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { ...EMPTY_USER_INQUIRY_NOTIFY } };
  }
  return apiFetch<{ data: UserInquiryNotify }>(`/api/admin/users/${id}/inquiry-notify`);
}

// 部分更新。email: ""(または null)=クリア(ログインの email を使う)。未指定の項目は触らない。
export async function updateUserInquiryNotify(
  id: string,
  body: { enabled?: boolean; email?: string | "" | null },
): Promise<{ data: UserInquiryNotify }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { ...EMPTY_USER_INQUIRY_NOTIFY, ...body, email: body.email ?? null } };
  }
  return apiFetch<{ data: UserInquiryNotify }>(`/api/admin/users/${id}/inquiry-notify`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ---------- Import Jobs ----------

export interface FetchImportJobsParams {
  jobType?: string;
  executedBy?: string;
  from?: string; // ISO 8601 (createdAt 下限)
  to?: string;   // ISO 8601 (createdAt 上限)
  page?: number;
  limit?: number;
}

export interface FetchImportJobsResponse {
  data: Array<
    (typeof MOCK_IMPORT_JOBS)[number] & {
      summary?: {
        createdCount: number;
        updatedCount: number;
        skippedCount: number;
        needsReviewCount: number;
        errorCount: number;
        totalCount: number;
      };
      // 手動で failed 化されたジョブかどうか（AuditLog 由来）
      isManuallyFailed?: boolean;
    }
  >;
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export async function fetchImportJobs(
  params: FetchImportJobsParams = {},
): Promise<FetchImportJobsResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: MOCK_IMPORT_JOBS };
  }
  const qs = new URLSearchParams();
  if (params.jobType) qs.set("jobType", params.jobType);
  if (params.executedBy) qs.set("executedBy", params.executedBy);
  if (params.from) qs.set("from", params.from);
  if (params.to) qs.set("to", params.to);
  if (params.page != null) qs.set("page", String(params.page));
  if (params.limit != null) qs.set("limit", String(params.limit));
  const query = qs.toString();
  return apiFetch<FetchImportJobsResponse>(
    query ? `/api/import/jobs?${query}` : "/api/import/jobs",
  );
}

// PR-B(B1): rows サーバーサイドページング用の任意 query。
// 省略時は従来どおり全件取得（後方互換）。page / limit / status を渡すと
// detail API がページ分だけ rows を返す。
export interface FetchImportJobDetailParams {
  page?: number;
  limit?: number;
  status?: string;
  // 理由別 filter（Phase 2）: server の VALID_ROW_REASONS token。
  // 未指定なら query に載せない（全理由・後方互換）。
  reason?: string;
}

export async function fetchImportJobDetail(
  jobId: string,
  params: FetchImportJobDetailParams = {},
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id: jobId,
      fileName: "mock-import.csv",
      status: "needs_review" as const,
      totalRows: 3,
      successCount: 1,
      errorCount: 1,
      needsReviewCount: 1,
      createdAt: "2025-06-01T10:00:00Z",
      // 段階A(PR-A): 詳細画面は job.summary を一意の真実として使うため、
      // mock 分岐でも summary を付与する（下の 3 行: 成功1 / 要レビュー1 / エラー1）。
      summary: {
        createdCount: 1,
        updatedCount: 0,
        skippedCount: 0,
        needsReviewCount: 1,
        errorCount: 1,
        totalCount: 3,
      },
      // PR-B(B1): server-side で確定する additive フィールド。
      isReceptionOwnerJob: false,
      duplicateCount: 0,
      // B4(Codex P2): bulk-resolve scope="duplicate" の対象件数（needs_review のみ・「重複」始まり）。
      duplicateActionableCount: 0,
      pagination: {
        page: 1,
        limit: 3,
        totalRows: 3,
        totalPages: 1,
        hasNextPage: false,
        hasPrevPage: false,
        status: null as string | null,
      },
      rows: [
        {
          id: "row-1",
          rowNumber: 1,
          status: "success" as const,
          data: { address: "東京都千代田区丸の内1-1-1", lotNumber: "1番1" },
          error: null,
          matchedPropertyId: "p1",
        },
        {
          id: "row-2",
          rowNumber: 2,
          status: "needs_review" as const,
          data: { address: "東京都港区六本木3-2-1", lotNumber: "3番2" },
          error: "類似物件が見つかりました",
          matchedPropertyId: null,
          candidates: [{ propertyId: "p2", address: "東京都港区六本木3-2-1", similarity: 0.95 }],
        },
        {
          id: "row-3",
          rowNumber: 3,
          status: "error" as const,
          data: { address: "", lotNumber: "" },
          error: "住所が空です",
          matchedPropertyId: null,
        },
      ],
    };
  }
  const query = new URLSearchParams();
  if (params.page != null) query.set("page", String(params.page));
  if (params.limit != null) query.set("limit", String(params.limit));
  if (params.status) query.set("status", params.status);
  if (params.reason) query.set("reason", params.reason);
  const qs = query.toString();
  return apiFetch(`/api/import/jobs/${jobId}${qs ? `?${qs}` : ""}`);
}

// processing のまま残っているスタックジョブの一覧。
export interface StuckImportJob {
  /** 「失敗にする」を出してよいか(server 側判定: 自分の実行分 or import:manage)。 */
  canMutate?: boolean;
  jobId: string;
  jobType: string;
  fileName: string;
  executor: { id: string; name: string };
  createdAt: string;
  startedAt: string | null;
  elapsedMinutes: number;
  rowCount: number;
}

export interface StuckImportJobsResponse {
  thresholdMinutes: number;
  data: StuckImportJob[];
}

export async function fetchStuckImportJobs(): Promise<StuckImportJobsResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return { thresholdMinutes: 10, data: [] };
  }
  return apiFetch<StuckImportJobsResponse>("/api/import/jobs/stuck");
}

export async function markImportJobFailed(jobId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { id: jobId, status: "failed" } };
  }
  return apiFetch<{ data: unknown }>(
    `/api/import/jobs/${jobId}/mark-failed`,
    { method: "PATCH" },
  );
}

// この取込で作成・更新された物件一覧（物件CSVジョブのみ）。
// 物件CSV以外 (owner_csv 等) のジョブでは applicable=false で返ってくる。
export interface AffectedProperty {
  rowNumber: number;
  propertyId: string;
  isUpdate: boolean;
  found: boolean;
  importSource: string;
  address: string | null;
  lotNumber: string | null;
  buildingNumber: string | null;
  roomNo: string | null;
  propertyType: string | null;
  buildingId: string | null;
  buildingName: string | null;
}

export interface AffectedPropertiesResponse {
  applicable: boolean;
  jobType: string;
  affected: AffectedProperty[];
  createdCount: number;
  updatedCount: number;
  missingCount: number;
}

export async function fetchAffectedProperties(
  jobId: string,
): Promise<AffectedPropertiesResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      applicable: false,
      jobType: "property_csv",
      affected: [],
      createdCount: 0,
      updatedCount: 0,
      missingCount: 0,
    };
  }
  return apiFetch<AffectedPropertiesResponse>(
    `/api/import/jobs/${jobId}/affected-properties`,
  );
}

export interface RollbackBlockedDetail {
  rowNumber: number;
  action: "delete" | "restore";
  reason: string;
}

export interface RollbackRestoreDetail {
  /** P2 修正: 同 propertyId を指す複数 row がある場合の代表値 (rowNumbers の最小値)。 */
  rowNumber: number;
  /** P2 修正: 同 propertyId を指す全 row の rowNumber 配列。非 PII。 */
  rowNumbers?: number[];
  propertyId: string;
  fieldNames: string[];
}

export interface RollbackResponse {
  alreadyRolledBack: boolean;
  eligible: boolean;
  ineligibleReason?: string;
  summary: {
    deletable: number;
    restorable: number;
    /** Phase 2: 復元可能 field の合計（property をまたいで合算）。未対応 API は undefined。 */
    restorableFieldCount?: number;
    blocked: number;
    skipped: number;
  };
  blockedDetails: RollbackBlockedDetail[];
  /** Phase 2: dryRun / execute 両方で返る per-property 復元 field 詳細（PII を含まない）。 */
  restoreDetails?: RollbackRestoreDetail[];
  executed: boolean;
  deletedCount?: number;
  /** Phase 2: 実 execute 時に復元した property 数 / field 数。 */
  restoredPropertyCount?: number;
  restoredFieldCount?: number;
}

export async function rollbackImportJob(
  jobId: string,
  dryRun: boolean,
): Promise<RollbackResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      alreadyRolledBack: false,
      eligible: false,
      ineligibleReason: "モックモードではロールバック未対応",
      summary: { deletable: 0, restorable: 0, blocked: 0, skipped: 0 },
      blockedDetails: [],
      executed: false,
    };
  }
  return apiFetch<RollbackResponse>(`/api/import/jobs/${jobId}/rollback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dryRun }),
  });
}

export async function resolveImportRow(
  jobId: string,
  rowId: string,
  action: "create_new" | "link_existing" | "skip" | "mark_error",
  targetId?: string,
  editedData?: Record<string, string>,
) {
  if (USE_MOCK) {
    await mockDelay();
    return { status: "success" };
  }
  return apiFetch(`/api/import/jobs/${jobId}/rows/${rowId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, targetId, editedData }),
  });
}

// B3: scope に一致する全 actionable 行を server-side で一括解決する（client は ID を持たない）。
// B4: scope に "duplicate"（重複候補のみ＝needs_review かつ errorMessage「重複」始まり）を追加。
export interface BulkResolveResponse {
  affectedCount: number;
}

export async function bulkResolveImportRows(
  jobId: string,
  body: {
    action: "skip" | "mark_error";
    scope: "needs_review" | "error" | "duplicate";
  },
): Promise<BulkResolveResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return { affectedCount: 0 };
  }
  return apiFetch<BulkResolveResponse>(
    `/api/import/jobs/${jobId}/rows/bulk-resolve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

export async function retryImportRow(
  jobId: string,
  rowId: string,
  editedData?: Record<string, string>,
) {
  if (USE_MOCK) {
    await mockDelay();
    return { status: "success" };
  }
  return apiFetch(`/api/import/jobs/${jobId}/rows/${rowId}/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ editedData }),
  });
}

export interface ManualLinkReceptionOwnerResponse {
  ok: true;
  rowId: string;
  propertyId: string;
  ownerCreatedCount: number;
  ownerLinkedCount: number;
  propertyUpdatedFields: string[];
}

/**
 * 受付帳×所有者ジョブの needs_review 行を、ユーザが選んだ Property に手動で紐づける。
 * 既存 PATCH /rows/:rowId の link_existing は変更せず、別パスの新 API を呼ぶ。
 */
export async function manualLinkReceptionOwnerRow(
  jobId: string,
  rowId: string,
  propertyId: string,
): Promise<ManualLinkReceptionOwnerResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      ok: true,
      rowId,
      propertyId,
      ownerCreatedCount: 0,
      ownerLinkedCount: 0,
      propertyUpdatedFields: [],
    };
  }
  return apiFetch<ManualLinkReceptionOwnerResponse>(
    `/api/import/jobs/${jobId}/rows/${rowId}/manual-link-reception-owner`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId }),
    },
  );
}

/**
 * ブラウザ側で csv/xlsx をプレビュー用の {headers, rows} に変換する。
 * API 送信時の整合性のため、サーバ側 sheet-parser と同じ粒度で文字列化する。
 * xlsx ライブラリは動的 import でチャンク分離する。
 */
export async function parseFileForPreview(
  file: File,
): Promise<{ headers: string[]; rows: Record<string, string>[] }> {
  const name = file.name.toLowerCase();
  const toStr = (v: unknown): string => {
    if (v == null) return "";
    if (typeof v === "string") return v;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return "";
      if (Number.isInteger(v)) return String(v);
      const s = String(v);
      if (/e/i.test(s)) return v.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
      return s;
    }
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return String(v);
  };
  if (name.endsWith(".xlsx")) {
    const XLSX = await import("xlsx");
    const buf = await file.arrayBuffer();
    const { readXlsx } = await import("./xlsx-astral-refs");
    const wb = readXlsx(new Uint8Array(buf), { type: "array" });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) return { headers: [], rows: [] };
    const sheet = wb.Sheets[sheetName];
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: "",
      blankrows: false,
      raw: true,
    });
    if (!aoa || aoa.length === 0) return { headers: [], rows: [] };
    const headers = (aoa[0] ?? []).map((v) => toStr(v).trim());
    const rows: Record<string, string>[] = [];
    for (let i = 1; i < aoa.length; i++) {
      const row = aoa[i] ?? [];
      const values = headers.map((_, j) => toStr(row[j]).trim());
      if (values.every((v) => v === "")) continue;
      const record: Record<string, string> = {};
      headers.forEach((h, j) => (record[h] = values[j]));
      rows.push(record);
    }
    return { headers, rows };
  }
  // csv: UTF-8 BOM / UTF-8 / Shift-JIS(CP932) を自動判定。
  // file.text() 固定 (= UTF-8) だと Excel 出力の Shift-JIS が文字化けするため
  // 共通デコーダ経由に変更。
  const { readCsvFileAsText } = await import("./csv-decode");
  const text = await readCsvFileAsText(file);
  const { parseCsv } = await import("./csv-parser");
  const { headers, rows } = parseCsv(text);
  return { headers, rows };
}

/**
 * ブラウザの File を取込APIに渡せる形（csvText / xlsxBase64）に変換する。
 * 拡張子に応じて dispatch 先を決める。
 */
export async function readFileForImport(
  file: File,
): Promise<{ fileName: string; csvText?: string; xlsxBase64?: string }> {
  const name = file.name.toLowerCase();
  const isXlsx = name.endsWith(".xlsx");
  if (isXlsx) {
    const buf = await file.arrayBuffer();
    // ブラウザ環境で ArrayBuffer → base64
    const bytes = new Uint8Array(buf);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    const xlsxBase64 =
      typeof btoa !== "undefined"
        ? btoa(binary)
        : Buffer.from(binary, "binary").toString("base64");
    return { fileName: file.name, xlsxBase64 };
  }
  // CSV は UTF-8 BOM / UTF-8 / Shift-JIS(CP932) を自動判定して decode する。
  const { readCsvFileAsText } = await import("./csv-decode");
  const text = await readCsvFileAsText(file);
  return { fileName: file.name, csvText: text };
}

export async function importCsv(
  fileName: string,
  csvText: string | null,
  columnMapping?: Record<string, string>,
  xlsxBase64?: string,
) {
  if (USE_MOCK) {
    await mockDelay();
    const rows = (csvText ?? "").split("\n").length - 1;
    return {
      jobId: "ij-mock-" + Date.now(),
      totalRows: rows,
      successCount: Math.max(0, rows - 1),
      errorCount: 0,
      needsReviewCount: 1,
      parseErrors: [],
    };
  }
  const body: Record<string, unknown> = { fileName, columnMapping };
  if (csvText) body.csvText = csvText;
  if (xlsxBase64) body.xlsxBase64 = xlsxBase64;
  return apiFetch("/api/import/csv", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function previewCsvDuplicates(
  csvText: string | null,
  columnMapping?: Record<string, string>,
  fileName?: string,
  xlsxBase64?: string,
) {
  if (USE_MOCK) {
    await mockDelay();
    return { totalRows: 0, validRows: 0, errorRows: 0, duplicateCount: 0, duplicates: [] };
  }
  const body: Record<string, unknown> = { columnMapping, fileName };
  if (csvText) body.csvText = csvText;
  if (xlsxBase64) body.xlsxBase64 = xlsxBase64;
  return apiFetch("/api/import/csv/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function importOwnerCsv(
  fileName: string,
  csvText: string,
  columnMapping?: Record<string, string>,
) {
  if (USE_MOCK) {
    await mockDelay();
    const lines = csvText.trim().split("\n");
    const rows = Math.max(0, lines.length - 1);
    return {
      jobId: "ij-mock-" + Date.now(),
      totalRows: rows,
      successCount: rows,
      errorCount: 0,
      needsReviewCount: 0,
      linkedCount: 0,
    };
  }
  return apiFetch("/api/import/owner-csv", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileName, csvText, columnMapping }),
  });
}

// ---------- Relink owners (rescue existing unlinked owners) ----------

export interface RelinkOwnersResponse {
  candidateOwnerCount: number;
  linkedCount: number;
  linkedByLinkKeyCount: number;
  linkedByAddressCount: number;
  addressLinkAmbiguousCount: number;
}

export async function relinkOwners(): Promise<RelinkOwnersResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      candidateOwnerCount: 0,
      linkedCount: 0,
      linkedByLinkKeyCount: 0,
      linkedByAddressCount: 0,
      addressLinkAmbiguousCount: 0,
    };
  }
  return apiFetch<RelinkOwnersResponse>("/api/owners/relink", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
}

// ---------- Reception × Owner (2-file) ----------

export interface ReceptionOwnerPreviewResponse {
  summary: {
    receptionCount: number;
    ownerCount: number;
    ownerMatchedCount: number;
    ownerUnmatchedCount: number;
    propertyMatchedCount: number;
    propertyNotFoundCount: number;
    propertyMultipleCount: number;
    propertyNoKeyCount: number;
    excludedCount: number;
    excludedEmptyCount: number;
    excludedHeaderRepeatCount: number;
    excludedAggregateCount: number;
    excludedCoCollateralCount: number;
    filteredByDlCount: number;
    filteredByShinkiCount: number;
  };
  matchedSamples: Array<{
    rowNumber: number;
    matchKey: string;
    propertyId: string;
    propertyAddress: string;
    ownerCount: number;
    ownerNames: string[];
  }>;
  reviewSamples: Array<{
    rowNumber: number;
    matchKey: string;
    fColumn: string;
    kColumn: string;
    reason: "owner_unmatched" | "property_not_found" | "property_multiple" | "property_no_key";
    reasonLabel: string;
    candidateCount: number;
    ownerCount: number;
    propertyStatus: "matched" | "not_found" | "multiple" | "no_key";
    propertyId: string | null;
    candidatePropertyIds: string[];
    lotNumber: string | null;
    buildingNumber: string | null;
  }>;
  receptionFileType: ImportFileTypeInfo;
  ownerFileType: ImportFileTypeInfo;
}

/** B-11: サーバー側ファイル種別判定の表示用情報 (warning は注意喚起・任意)。 */
export interface ImportFileTypeInfo {
  type: string;
  label: string | null;
  error: string | null;
  warning?: string | null;
}

export type ReceptionDlFilter = "marked" | "unmarked" | "all";
export type ReceptionShinkiFilter = "existing" | "new" | "all";

export async function previewReceptionOwnerCsv(input: {
  receptionFileName: string;
  ownerFileName: string;
  receptionCsv?: string;
  ownerCsv?: string;
  receptionXlsxBase64?: string;
  ownerXlsxBase64?: string;
  dlFilter?: ReceptionDlFilter;
  shinkiFilter?: ReceptionShinkiFilter;
}): Promise<ReceptionOwnerPreviewResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      summary: {
        receptionCount: 0,
        ownerCount: 0,
        ownerMatchedCount: 0,
        ownerUnmatchedCount: 0,
        propertyMatchedCount: 0,
        propertyNotFoundCount: 0,
        propertyMultipleCount: 0,
        propertyNoKeyCount: 0,
        excludedCount: 0,
        excludedEmptyCount: 0,
        excludedHeaderRepeatCount: 0,
        excludedAggregateCount: 0,
        excludedCoCollateralCount: 0,
        filteredByDlCount: 0,
        filteredByShinkiCount: 0,
      },
      matchedSamples: [],
      reviewSamples: [],
      receptionFileType: { type: "reception", label: "受付帳として認識", error: null },
      ownerFileType: { type: "owner", label: "所有者として認識", error: null },
    };
  }
  return apiFetch<ReceptionOwnerPreviewResponse>("/api/import/reception-owner/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export interface ReceptionOwnerImportResponse {
  jobId: string;
  summary: ReceptionOwnerPreviewResponse["summary"];
  successCount: number;
  needsReviewCount: number;
  errorCount: number;
  propertyUpdatedCount: number;
  ownerCreatedCount: number;
  ownerLinkedCount: number;
}

export async function importReceptionOwnerCsv(input: {
  receptionFileName: string;
  ownerFileName: string;
  receptionCsv?: string;
  ownerCsv?: string;
  receptionXlsxBase64?: string;
  ownerXlsxBase64?: string;
  dlFilter?: ReceptionDlFilter;
  shinkiFilter?: ReceptionShinkiFilter;
}): Promise<ReceptionOwnerImportResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      jobId: "ij-mock-" + Date.now(),
      summary: {
        receptionCount: 0,
        ownerCount: 0,
        ownerMatchedCount: 0,
        ownerUnmatchedCount: 0,
        propertyMatchedCount: 0,
        propertyNotFoundCount: 0,
        propertyMultipleCount: 0,
        propertyNoKeyCount: 0,
        excludedCount: 0,
        excludedEmptyCount: 0,
        excludedHeaderRepeatCount: 0,
        excludedAggregateCount: 0,
        excludedCoCollateralCount: 0,
        filteredByDlCount: 0,
        filteredByShinkiCount: 0,
      },
      successCount: 0,
      needsReviewCount: 0,
      errorCount: 0,
      propertyUpdatedCount: 0,
      ownerCreatedCount: 0,
      ownerLinkedCount: 0,
    };
  }
  return apiFetch<ReceptionOwnerImportResponse>("/api/import/reception-owner", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

// ---------- Reception → Property (1-file) ----------

export interface ReceptionPropertyPreviewResponse {
  summary: {
    totalRows: number;
    filteredCount: number;
    noAddressCount: number;
    duplicateCount: number;
    toCreateCount: number;
  };
  toCreateSamples: Array<{
    rowNumber: number;
    fColumn: string;
    propertyAddress: string;
    lotNumber: string | null;
    buildingNumber: string | null;
  }>;
  duplicateSamples: Array<{
    rowNumber: number;
    propertyAddress: string;
    existingPropertyId: string;
  }>;
  receptionFileType: ImportFileTypeInfo;
}

export interface ReceptionPropertyImportResponse {
  jobId: string;
  successCount: number;
  needsReviewCount: number;
  errorCount: number;
}

export async function previewReceptionPropertyCsv(input: {
  receptionFileName: string;
  receptionCsv?: string;
  receptionXlsxBase64?: string;
  dlFilter?: ReceptionDlFilter;
  shinkiFilter?: ReceptionShinkiFilter;
}): Promise<ReceptionPropertyPreviewResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      summary: { totalRows: 0, filteredCount: 0, noAddressCount: 0, duplicateCount: 0, toCreateCount: 0 },
      toCreateSamples: [],
      duplicateSamples: [],
      receptionFileType: { type: "reception", label: "受付帳として認識", error: null },
    };
  }
  return apiFetch<ReceptionPropertyPreviewResponse>(
    "/api/import/reception-property/preview",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}

export async function importReceptionPropertyCsv(input: {
  receptionFileName: string;
  receptionCsv?: string;
  receptionXlsxBase64?: string;
  dlFilter?: ReceptionDlFilter;
  shinkiFilter?: ReceptionShinkiFilter;
}): Promise<ReceptionPropertyImportResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return { jobId: "ij-mock-" + Date.now(), successCount: 0, needsReviewCount: 0, errorCount: 0 };
  }
  return apiFetch<ReceptionPropertyImportResponse>("/api/import/reception-property", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

// ============================================================
// 所有者事項PDF一括取込(registry_pdf_bulk)
// ============================================================

export interface RegistryPdfBulkUploadResponse {
  jobId: string;
  totalRows: number;
  acceptedCount: number;
  rejectedCount: number;
}

export async function uploadRegistryPdfBulk(
  files: File[],
): Promise<RegistryPdfBulkUploadResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      jobId: "ij-mock-" + Date.now(),
      totalRows: files.length,
      acceptedCount: files.length,
      rejectedCount: 0,
    };
  }
  const formData = new FormData();
  for (const f of files) formData.append("files", f);
  const res = await fetch("/api/import/registry-pdf-bulk", {
    method: "POST",
    body: formData,
  });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export async function resumeRegistryPdfBulk(
  jobId: string,
): Promise<{ ok: boolean; pendingCount: number }> {
  if (USE_MOCK) {
    await mockDelay();
    return { ok: true, pendingCount: 0 };
  }
  return apiFetch(`/api/import/jobs/${jobId}/resume-registry-pdf`, {
    method: "POST",
  });
}

export async function manualAttachRegistryPdfRow(
  jobId: string,
  rowId: string,
  propertyId: string,
): Promise<{
  ok: boolean;
  rowId: string;
  propertyId: string;
  attachmentId: string;
}> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      ok: true,
      rowId,
      propertyId,
      attachmentId: "att-mock-" + Date.now(),
    };
  }
  return apiFetch(
    `/api/import/jobs/${jobId}/rows/${rowId}/manual-attach-registry-pdf`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId }),
    },
  );
}

/** テキスト貼り付けモード (後方互換) */
export async function importRegistryPdf(
  text: string,
  propertyId?: string | null,
  fileName?: string,
  edited?: unknown,
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      jobId: "ij-mock-" + Date.now(),
      action: propertyId ? "updated" : "created",
      propertyId: propertyId ?? "p-mock-" + Date.now(),
      parsed: {
        realEstateNumber: "1300012345678",
        address: "東京都千代田区丸の内一丁目",
        lotNumber: "1番1",
        buildingNumber: null,
        landCategory: "宅地",
        area: "150.00",
        owners: [{ name: "山田太郎", address: "東京都千代田区丸の内1-1-1", share: null }],
        confidence: 0.85,
        warnings: [],
      },
    };
  }
  return apiFetch("/api/import/registry-pdf", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, propertyId, fileName, edited }),
  });
}

/** PDF ファイル送信モード (サーバー側テキスト抽出) */
export async function importRegistryPdfFile(
  file: File,
  propertyId?: string | null,
  fileName?: string,
  edited?: unknown,
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      jobId: "ij-mock-" + Date.now(),
      action: propertyId ? "updated" : "created",
      propertyId: propertyId ?? "p-mock-" + Date.now(),
      parsed: {
        realEstateNumber: "1300012345678",
        address: "東京都千代田区丸の内一丁目",
        lotNumber: "1番1",
        buildingNumber: null,
        landCategory: "宅地",
        area: "150.00",
        owners: [{ name: "山田太郎", address: "東京都千代田区丸の内1-1-1", share: null }],
        confidence: 0.85,
        warnings: [],
      },
    };
  }
  const form = new FormData();
  form.append("file", file, fileName ?? file.name);
  if (propertyId) form.append("propertyId", propertyId);
  if (edited !== undefined) form.append("edited", JSON.stringify(edited));
  // Content-Type は FormData 自動設定 (boundary 付き)
  return apiFetch("/api/import/registry-pdf", {
    method: "POST",
    body: form,
  });
}

/** PDF プレビュー専用 (DB書き込みなし) */
export async function parseRegistryPdfFile(file: File) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      fileName: file.name,
      extractedTextLength: 500,
      extractionSource: "embedded_text" as const,
      isLikelyScanned: false,
      // Phase F-2a: 非破壊追加。文字数のみで raw text は含めない。
      extraction: { source: "embedded_text" as const, embeddedTextLength: 500 },
      parsed: {
        realEstateNumber: "1300012345678",
        address: "東京都千代田区丸の内一丁目",
        lotNumber: "1番1",
        buildingNumber: null,
        landCategory: "宅地",
        area: "150.00",
        owners: [{ name: "山田太郎", address: "東京都千代田区丸の内1-1-1", share: null }],
        confidence: 0.85,
        warnings: [],
      },
    };
  }
  const form = new FormData();
  form.append("file", file, file.name);
  return apiFetch("/api/import/registry-pdf/parse", {
    method: "POST",
    body: form,
  });
}

/**
 * scanned 謄本の OCR 下書き生成（preview 形を返す・DB 書込なし）。
 * admin 限定・OCR 未設定で 501・失敗は throw（呼び出し側で手動貼付 fallback）。
 */
export async function requestRegistryOcrDraft(file: File) {
  const form = new FormData();
  form.append("file", file, file.name);
  return apiFetch("/api/import/registry-pdf/ocr-draft", {
    method: "POST",
    body: form,
  });
}

// ---------- 謄本 所在検索（PR-2b: 番号無し物件を所在で検索→候補選択→取得） ----------
// 応答の候補には不動産番号は含まれない（cond③: 取得時に server 側で再解決する）。

export interface RegistrySearchCandidate {
  candidateRef: string;
  address: string | null;
  lotNumber: string | null;
  buildingNumber: string | null;
}

export type RegistrySearchResult =
  | { searchable: true; candidates: RegistrySearchCandidate[] }
  | {
      searchable: false;
      reason:
        | "has_real_estate_number"
        | "insufficient_location"
        // ⚠番号が無い/読めないは 422 で返るので画面のこの分岐には来ないが、
        //   型は共通の入口(search-request.ts)と揃えておく。
        | "missing_identifier"
        | "malformed_identifier";
    };

/**
 * 所在検索: 番号無し物件を所在/地番/家屋番号で謄本候補検索する（confirmed 必須）。
 * liveRef (任意) を渡すと、検索実行中の自動操作を実況パネル API
 * (fetchRegistryLiveView / registryLiveShotUrl) で追える。
 */
export async function searchRegistryCandidates(
  propertyId: string,
  liveRef?: string,
  /** 取る土地・建物(足した行の id)。省略=1筆目・1棟目。 */
  targetParcelId?: string | null,
): Promise<RegistrySearchResult> {
  return apiFetch<RegistrySearchResult>(
    `/api/properties/${propertyId}/registry/search`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        confirmed: true,
        ...(liveRef ? { liveRef } : {}),
        ...(targetParcelId ? { targetParcelId } : {}),
      }),
    },
  );
}

/** 実況パネルのステップ進行 (固定文言 + スクショ有無 + 完了フラグ)。 */
export interface RegistryLiveViewStep {
  seq: number;
  label: string;
  at: number;
  hasShot: boolean;
}

/** 実況パネルの進行状況を取得する (実行者本人のみ・404 は未開始/期限切れ)。 */
export async function fetchRegistryLiveView(
  propertyId: string,
  liveRef: string,
): Promise<{
  data: {
    steps: RegistryLiveViewStep[];
    done: boolean;
    /**
     * サーバーが「中止」を受け付けられる状態か(2026-08-23)。
     * ⚠画面は**実況の文言から推測しない**。文言を1つ変えただけで
     *   課金中に中止ボタンが出る(押しても効かないのに押せる)ため。
     * ⚠古いサーバー応答には無いので任意。無い場合は「不明」= **出さない**。
     */
    cancelable?: boolean;
  };
}> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { steps: [], done: false, cancelable: false } };
  }
  return apiFetch(
    `/api/properties/${propertyId}/registry/search/live/${encodeURIComponent(liveRef)}`,
  );
}

/**
 * 実況パネルの「中止」を要求する (実行者本人のみ)。
 *
 * ⚠**押した瞬間に止まるわけではない**。要求を立てるだけで、実際に止まるのは
 * 自動操作が**安全な節目**まで進んでから (途中で殺すと外部サイトを中途半端な
 * 状態で放り出す)。
 * ⚠候補検索の経路では**お金は動かない**ので、いつ止めても課金は発生しない。
 *
 * accepted:false = もう止める対象が無い (期限切れ / 既に完了)。
 */
export async function cancelRegistryLiveView(
  propertyId: string,
  liveRef: string,
): Promise<{ data: { accepted: boolean } }> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: { accepted: true } };
  }
  return apiFetch(
    `/api/properties/${propertyId}/registry/search/live/${encodeURIComponent(liveRef)}/cancel`,
    { method: "POST" },
  );
}

/** 実況パネルのステップスクショ URL (img src 用・認可付き・no-store)。 */
export function registryLiveShotUrl(
  propertyId: string,
  liveRef: string,
  seq: number,
): string {
  return `/api/properties/${propertyId}/registry/search/live/${encodeURIComponent(liveRef)}/shot/${seq}`;
}

/**
 * 候補を選んで謄本取得（cond③: candidateRef は取得時に server 側で再解決）。confirmed 必須。
 * liveRef(任意・2026-08-15)を渡すと取得中の自動操作を実況パネルで追える(検索と同じ仕組み)。
 * ⚠有料取得は中止不可のため、パネルに「中止」は出ない(server が cancel 窓を開けない)。
 */
export async function obtainRegistryByCandidate(
  propertyId: string,
  candidateRef: string,
  certificateType: "owner" | "all" = "owner",
  liveRef?: string,
  /**
   * ⚠**課金を承認した時点**の事前警告の状態。server はここで「無かった」項目だけを
   * 課金のロックと同じ一文で検査し、確認のあとに謄本が登録されていたら課金せず弾く
   * (@codex #399 R5 P2)。省略時は従来どおり検査しない。
   */
  approvedPreflight?: {
    registryObtained: boolean;
    hasRegistryAttachment: boolean;
    hasOwners: boolean;
  },
  /** 取る土地・建物(足した行の id)。省略=1筆目・1棟目。 */
  targetParcelId?: string | null,
): Promise<unknown> {
  return apiFetch(`/api/properties/${propertyId}/registry/auto-fetch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      confirmed: true,
      candidateRef,
      certificateType,
      ...(liveRef ? { liveRef } : {}),
      ...(approvedPreflight ? { approvedPreflight } : {}),
      ...(targetParcelId ? { targetParcelId } : {}),
    }),
  });
}

/**
 * 【回収】既に購入済みの謄本を、再課金なしで取り込む(2026-08-19)。
 * 課金経路(obtainRegistryByCandidate)とは server 側で別扱いになり、
 * 有料取得のスイッチが入っていなくても使える(課金操作を一切しないため)。
 */
export async function recoverRegistryByCandidate(
  propertyId: string,
  candidateRef: string,
  certificateType: "owner" | "all" = "owner",
  liveRef?: string,
  /** 取る土地・建物(足した行の id)。省略=1筆目・1棟目。 */
  targetParcelId?: string | null,
): Promise<unknown> {
  return apiFetch(`/api/properties/${propertyId}/registry/auto-fetch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      confirmed: true,
      candidateRef,
      certificateType,
      mode: "recover",
      ...(liveRef ? { liveRef } : {}),
      ...(targetParcelId ? { targetParcelId } : {}),
    }),
  });
}

/**
 * 【回収・候補なし】物件自身の地番で、購入済みの謄本を取り込む(2026-08-19)。
 * 取込が途中まで進んだ物件は不動産番号が入って所在検索の対象外になるため、
 * 候補が取れない状態でも救えるようにする(課金しない経路)。
 */
export async function recoverRegistryFromProperty(
  propertyId: string,
  certificateType: "owner" | "all" = "owner",
  liveRef?: string,
  /** 物件が地番と家屋番号の両方を持つときに、どちらを取り込むか。 */
  recoverKind?: "land" | "building",
  /**
   * 画面が見せていた版番号と識別子(@codex #394 R20 P1)。
   * ⚠server は**一致判定にのみ使う**(取得キーは常にDBの値)。ずれていれば 409。
   */
  expected?: {
    version: number;
    identifier?: string | null;
    address?: string | null;
  },
  /** 取る土地・建物(足した行の id)。省略=1筆目・1棟目。 */
  targetParcelId?: string | null,
): Promise<unknown> {
  return apiFetch(`/api/properties/${propertyId}/registry/auto-fetch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      confirmed: true,
      certificateType,
      mode: "recover",
      ...(recoverKind ? { recoverKind } : {}),
      ...(expected ? { expectedVersion: expected.version } : {}),
      ...(expected?.identifier ? { expectedIdentifier: expected.identifier } : {}),
      ...(expected?.address ? { expectedAddress: expected.address } : {}),
      ...(liveRef ? { liveRef } : {}),
      ...(targetParcelId ? { targetParcelId } : {}),
    }),
  });
}

// ---- 謄本 一括取得(PR-B・薄い版) ----

export interface RegistryFetchJobCreateResult {
  jobId: string;
  total: number;
  pending: number;
  skipped: number;
  /** 権限が無い/存在しない等でジョブに含めなかった件数。 */
  excluded: number;
}

export interface RegistryFetchJobCounts {
  total: number;
  pending: number;
  processing: number;
  done: number;
  failed: number;
  skipped: number;
  chargedButFailed: number;
}

export type RegistryFetchJobStatus =
  | "pending"
  | "processing"
  | "paused"
  | "completed"
  | "cancelled";

export type RegistryFetchItemStatus =
  | "pending"
  | "processing"
  | "done"
  | "failed"
  | "skipped"
  | "charged_but_failed";

export interface RegistryFetchJobProgress {
  jobId: string;
  status: RegistryFetchJobStatus;
  certificateType: "owner" | "all";
  pausedReason: string | null;
  activeItemId: string | null;
  counts: RegistryFetchJobCounts;
  items: Array<{
    id: string;
    propertyId: string | null;
    status: RegistryFetchItemStatus;
    errorCode: string | null;
  }>;
}

export interface RegistryFetchProcessResult {
  outcome:
    | "processed"
    | "skipped"
    | "rate_limited"
    | "drained"
    | "busy"
    | "paused"
    | "cancelled";
  jobStatus: RegistryFetchJobStatus;
  itemId?: string;
  itemStatus?: RegistryFetchItemStatus;
  errorCode?: string | null;
  morePending: boolean;
  /** rate_limited のとき、次の再試行まで待つべき最小 ms(サーバーの実効間隔)。 */
  retryAfterMs?: number;
}

/** 複数物件の一括取得ジョブを作る。idempotencyKey で再送時の二重作成を防ぐ。 */
export async function createRegistryFetchJob(
  propertyIds: string[],
  certificateType: "owner" | "all" = "owner",
  idempotencyKey?: string,
  /**
   * ⚠承認の根拠（preflight が返した物件ごとの指紋）。作成までの間に内容が
   * 変わっていたら、その物件だけ対象外にする（@codex #373 R6 P1）。
   */
  approvedFingerprints?: Record<string, string>,
): Promise<RegistryFetchJobCreateResult> {
  return apiFetch<RegistryFetchJobCreateResult>("/api/registry-fetch/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      confirmed: true,
      propertyIds,
      certificateType,
      idempotencyKey,
      approvedFingerprints,
    }),
  });
}

/** 一括ジョブの進捗を取得する(可視項目でフィルタ済み・件数は再計算値)。 */
export async function fetchRegistryFetchJob(
  jobId: string,
): Promise<RegistryFetchJobProgress> {
  return apiFetch<RegistryFetchJobProgress>(`/api/registry-fetch/jobs/${jobId}`);
}

/** pending 項目を1件だけ処理する(画面駆動の分割実行)。 */
export async function processNextRegistryFetchItem(
  jobId: string,
): Promise<RegistryFetchProcessResult> {
  return apiFetch<RegistryFetchProcessResult>(
    `/api/registry-fetch/jobs/${jobId}/process-next`,
    { method: "POST" },
  );
}

/** ジョブを中止する(節目で止まる)。 */
export async function cancelRegistryFetchJob(
  jobId: string,
): Promise<{ status: RegistryFetchJobStatus }> {
  return apiFetch(`/api/registry-fetch/jobs/${jobId}/cancel`, { method: "POST" });
}

/** 一時停止したジョブを再開する。 */
export async function resumeRegistryFetchJob(
  jobId: string,
): Promise<{ status: RegistryFetchJobStatus }> {
  return apiFetch(`/api/registry-fetch/jobs/${jobId}/resume`, { method: "POST" });
}

/** テキスト貼り付けプレビュー専用 (DB書き込みなし) */
export async function parseRegistryPdfText(text: string, fileName?: string) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      fileName: fileName ?? "paste.txt",
      extractedTextLength: text.length,
      extractionSource: "embedded_text" as const,
      isLikelyScanned: false,
      // Phase F-2a: 非破壊追加
      extraction: {
        source: "embedded_text" as const,
        embeddedTextLength: text.length,
      },
      parsed: {
        realEstateNumber: "1300012345678",
        address: "東京都千代田区丸の内一丁目",
        lotNumber: "1番1",
        buildingNumber: null,
        landCategory: "宅地",
        area: "150.00",
        owners: [{ name: "山田太郎", address: "東京都千代田区丸の内1-1-1", share: null }],
        confidence: 0.85,
        warnings: [],
      },
    };
  }
  return apiFetch("/api/import/registry-pdf/parse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, fileName }),
  });
}

// ---------- Actions ----------

export async function executePropertyAction(
  propertyId: string,
  action: string,
  note?: string,
) {
  if (USE_MOCK) {
    await mockDelay();
    const messages: Record<string, string> = {
      confirm_investigation: "調査情報を確認しました",
      set_dm_send: "DM送付可に設定しました",
      set_dm_no_send: "DM送付不可に設定しました",
      set_dm_hold: "DM未判断に設定しました",
      advance_case_status: "案件ステータスを進めました",
      mark_registry_obtained: "登記取得済みに設定しました",
      assign_to_me: "自分を担当者に設定しました",
    };
    return { message: messages[action] ?? "アクション完了", property: null };
  }
  return apiFetch(`/api/properties/${propertyId}/actions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, note }),
  });
}

// ---------- Bulk Update ----------

export async function bulkUpdateProperties(
  propertyIds: string[],
  updates: Record<string, unknown>,
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      message: `${propertyIds.length} 件の物件を更新しました`,
      updatedCount: propertyIds.length,
    };
  }
  return apiFetch("/api/properties/bulk-update", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ propertyIds, updates }),
  });
}

// ---------- Photos ----------

export async function fetchPhotos(propertyId: string) {
  if (USE_MOCK) {
    await mockDelay();
    const photos = MOCK_PHOTOS.filter((p) => p.propertyId === propertyId);
    return { data: photos };
  }
  return apiFetch<{ data: typeof MOCK_PHOTOS }>(`/api/properties/${propertyId}/photos`);
}

export async function uploadPhoto(
  propertyId: string,
  data: { url: string; caption: string | null; sortOrder: number; createdAt: string },
) {
  if (USE_MOCK) {
    await mockDelay();
    const newPhoto = { id: "ph-mock-" + Date.now(), propertyId, ...data };
    return { data: newPhoto };
  }
  return apiFetch(`/api/properties/${propertyId}/photos`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

/** keepalive=タブを閉じる途中でも送り切る(M36 消したあと5秒は取り消せる)。 */
export async function deletePhoto(propertyId: string, photoId: string, opts: { keepalive?: boolean } = {}) {
  if (USE_MOCK) {
    await mockDelay();
    return { message: "削除しました" };
  }
  return apiFetch(`/api/properties/${propertyId}/photos/${photoId}`, {
    method: "DELETE",
    ...(opts.keepalive ? { keepalive: true } : {}),
  });
}

export async function updatePhoto(
  propertyId: string,
  photoId: string,
  data: { caption?: string | null; isPrimary?: boolean; sortOrder?: number },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { data };
  }
  return apiFetch(
    `/api/properties/${propertyId}/photos/${photoId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
}

// ---------- 写真の向きを直す(画面の動きの改善 M61・2026-12-24) ----------

/**
 * 写真を90度回して保存し直す。ブラウザで元の写真を読み、回したファイルと一覧用の小さな写真を作って送る。
 * expectedFileUrl=回す前のファイル(その間にほかで変わっていたら 409)。返すのは差し替えたあとの写真の行。
 */
export async function rotatePhoto(
  propertyId: string,
  photoId: string,
  args: { fileUrl: string; direction: RotateDirection },
): Promise<{ data: { id: string; fileUrl: string; thumbnailUrl: string | null; fileSize: number; mimeType: string } | null }> {
  const src = await fetch(args.fileUrl, { cache: "no-store" });
  if (!src.ok) throw new Error("写真を読み込めませんでした");
  const rotated = await rotatePhotoBlob(await src.blob(), args.direction);
  const formData = new FormData();
  formData.append("direction", args.direction);
  formData.append("expectedFileUrl", args.fileUrl);
  formData.append("file", rotated, `photo.${extensionForPhotoMime(rotated.type)}`);
  await appendPhotoThumbnail(formData, rotated);
  const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/photos/${encodeURIComponent(photoId)}/rotate`, {
    method: "POST",
    body: formData,
  });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

// ---------- 写真のまとめてダウンロード・共有リンク(2026-12-09) ----------

/** 選んだ写真のダウンロードの URL(1枚なら写真・2枚以上は ZIP)。 */
export const photosDownloadUrl = (propertyId: string, photoIds: string[]): string =>
  `/api/properties/${encodeURIComponent(propertyId)}/photos/download?ids=${photoIds.map(encodeURIComponent).join(",")}`;

export async function fetchPhotoShares(propertyId: string): Promise<PhotoSharesResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return { shares: [], canManage: true, configured: false };
  }
  return apiFetch<PhotoSharesResponse>(`/api/properties/${propertyId}/photo-shares`);
}

export async function createPhotoShare(
  propertyId: string,
  body: { photoIds: string[]; title: string | null; memo: string | null; days: number },
): Promise<PhotoShareCreateResult> {
  return apiFetch<PhotoShareCreateResult>(`/api/properties/${propertyId}/photo-shares`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function updatePhotoShare(
  propertyId: string,
  shareId: string,
  body: { action: "extend"; days: number } | { action: "revoke" } | { action: "rotate"; days: number },
): Promise<{ share: PhotoShareView }> {
  return apiFetch<{ share: PhotoShareView }>(`/api/properties/${propertyId}/photo-shares/${shareId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ---------- Building Photos ----------

export async function fetchBuildingPhotos(buildingId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: [] };
  }
  return apiFetch<{ data: BuildingPhotoData[] }>(
    `/api/buildings/${buildingId}/photos`,
  );
}

export async function uploadBuildingPhoto(
  buildingId: string,
  file: File,
  caption?: string,
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      data: {
        id: "bp-mock-" + Date.now(),
        buildingId,
        fileUrl: URL.createObjectURL(file),
        thumbnailUrl: null,
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type,
        caption: caption ?? null,
        sortOrder: 0,
        isPrimary: false,
        createdAt: new Date().toISOString(),
        photographer: { id: "mock", name: "Mock User" },
      } satisfies BuildingPhotoData,
    };
  }
  // HEIC/HEIF は送る前に JPEG に変える(どのブラウザでも表示・サムネイルができるように・2026-12-03)。
  const prepared = await prepareHeifPhotoForUpload(file);
  if (!prepared.ok) throw new Error(prepared.error);
  const formData = new FormData();
  formData.append("file", prepared.file);
  // 一覧用の小さな写真をブラウザで作って一緒に送る(作れなければ元の写真だけ・2026-12-03 案A)。
  await appendPhotoThumbnail(formData, prepared.file);
  if (caption?.trim()) formData.append("caption", caption.trim());
  // Content-Type は FormData の場合ブラウザが自動設定するため指定しない
  return apiFetch<{ data: BuildingPhotoData }>(
    `/api/buildings/${buildingId}/photos`,
    { method: "POST", body: formData },
  );
}

export async function deleteBuildingPhoto(buildingId: string, photoId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { message: "削除しました" };
  }
  return apiFetch(`/api/buildings/${buildingId}/photos/${photoId}`, {
    method: "DELETE",
  });
}

export async function updateBuildingPhoto(
  buildingId: string,
  photoId: string,
  data: { caption?: string | null; isPrimary?: boolean; sortOrder?: number },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { data };
  }
  return apiFetch<{ data: BuildingPhotoData }>(
    `/api/buildings/${buildingId}/photos/${photoId}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
}

export interface BuildingPhotoData {
  id: string;
  buildingId: string;
  fileUrl: string;
  thumbnailUrl: string | null;
  fileName: string;
  fileSize: number;
  mimeType: string;
  caption: string | null;
  sortOrder: number;
  isPrimary: boolean;
  createdAt: string;
  photographer: { id: string; name: string };
}

// ---------- Investigation Data ----------

export interface PropertyInvestigationData {
  id: string;
  propertyId: string;
  status: "draft" | "fetching" | "needs_review" | "confirmed" | "failed";
  sourceAddress: string | null;
  normalizedAddress: string | null;
  landLotNumber: string | null;
  latitude: number | null;
  longitude: number | null;
  zoningDistrict: string | null;
  buildingCoverageRatio: number | null;
  floorAreaRatio: number | null;
  hazardSummary: string | null;
  roadSummary: string | null;
  infrastructureSummary: string | null;
  autoFetchSummary: string | null;
  sourceSummary: string | null;
  // 住所正規化
  postalCode: string | null;
  municipalityCode: string | null;
  geocodePrecision: string | null;
  // 規制
  firePreventionArea: string | null;
  heightDistrict: string | null;
  // ハザード詳細
  floodRiskLevel: string | null;
  stormSurgeRiskLevel: string | null;
  tsunamiRiskLevel: string | null;
  sedimentRiskCategory: string | null;
  // 価格・周辺情報
  nearbyPriceSummary: string | null;
  landPriceSummary: string | null;
  facilitySummary: string | null;
  // 生データ・出典・エラー
  fieldSourcesJson: Record<string, unknown> | null;
  rawPayloadJson: Record<string, unknown> | null;
  lastFetchError: string | null;
  fetchVersion: number;
  fetchedAt: string | null;
  confirmedAt: string | null;
  confirmedBy: { id: string; name: string } | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  auditLogs: Array<{
    id: string;
    action: string;
    note: string | null;
    creator: { id: string; name: string };
    createdAt: string;
  }>;
}

/** GET /investigation – returns record or null */
export async function fetchPropertyInvestigation(
  propertyId: string,
): Promise<PropertyInvestigationData | null> {
  if (USE_MOCK) {
    await mockDelay();
    return null;
  }
  const res = await apiFetch<{ investigation: PropertyInvestigationData | null }>(
    `/api/properties/${propertyId}/investigation`,
  );
  return res.investigation;
}

/** POST /investigation/fetch – trigger providers, returns upserted record */
export async function triggerPropertyInvestigation(
  propertyId: string,
): Promise<PropertyInvestigationData> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id: "mock-inv-1",
      propertyId,
      status: "needs_review",
      sourceAddress: "モック住所",
      normalizedAddress: null,
      landLotNumber: null,
      latitude: 35.6762,
      longitude: 139.6503,
      zoningDistrict: "第一種住居地域",
      buildingCoverageRatio: 60,
      floorAreaRatio: 200,
      hazardSummary: "ハザードマップ: 洪水リスク低",
      roadSummary: "公道 / 幅員: 6m",
      infrastructureSummary: null,
      autoFetchSummary: "StubProvider: success",
      sourceSummary: "国土数値情報API（モック）",
      postalCode: null,
      municipalityCode: null,
      geocodePrecision: null,
      firePreventionArea: null,
      heightDistrict: null,
      floodRiskLevel: null,
      stormSurgeRiskLevel: null,
      tsunamiRiskLevel: null,
      sedimentRiskCategory: null,
      nearbyPriceSummary: null,
      landPriceSummary: null,
      facilitySummary: null,
      fieldSourcesJson: null,
      rawPayloadJson: null,
      lastFetchError: null,
      fetchVersion: 1,
      fetchedAt: new Date().toISOString(),
      confirmedAt: null,
      confirmedBy: null,
      version: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      auditLogs: [],
    };
  }
  const res = await apiFetch<{ investigation: PropertyInvestigationData }>(
    `/api/properties/${propertyId}/investigation/fetch`,
    { method: "POST" },
  );
  return res.investigation;
}

/** PATCH /investigation – partial field update */
export async function patchPropertyInvestigation(
  propertyId: string,
  data: Record<string, string | number | null>,
): Promise<PropertyInvestigationData> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id: "mock-inv-1", propertyId, status: "needs_review",
      sourceAddress: null, normalizedAddress: null, landLotNumber: null,
      latitude: null, longitude: null, zoningDistrict: null,
      buildingCoverageRatio: null, floorAreaRatio: null, hazardSummary: null,
      roadSummary: null, infrastructureSummary: null, autoFetchSummary: null,
      sourceSummary: null,
      postalCode: null, municipalityCode: null, geocodePrecision: null,
      firePreventionArea: null, heightDistrict: null,
      floodRiskLevel: null, stormSurgeRiskLevel: null, tsunamiRiskLevel: null,
      sedimentRiskCategory: null,
      nearbyPriceSummary: null, landPriceSummary: null, facilitySummary: null,
      fieldSourcesJson: null, rawPayloadJson: null, lastFetchError: null, fetchVersion: 1,
      fetchedAt: null, confirmedAt: null, confirmedBy: null,
      version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      auditLogs: [],
      ...data,
    } as PropertyInvestigationData;
  }
  const res = await apiFetch<{ investigation: PropertyInvestigationData }>(
    `/api/properties/${propertyId}/investigation`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
  return res.investigation;
}

/** POST /investigation/confirm – set status=confirmed */
export async function confirmPropertyInvestigation(
  propertyId: string,
): Promise<PropertyInvestigationData> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id: "mock-inv-1", propertyId, status: "confirmed",
      sourceAddress: null, normalizedAddress: null, landLotNumber: null,
      latitude: null, longitude: null, zoningDistrict: "第一種住居地域",
      buildingCoverageRatio: 60, floorAreaRatio: 200, hazardSummary: null,
      roadSummary: null, infrastructureSummary: null, autoFetchSummary: null,
      sourceSummary: null,
      postalCode: null, municipalityCode: null, geocodePrecision: null,
      firePreventionArea: null, heightDistrict: null,
      floodRiskLevel: null, stormSurgeRiskLevel: null, tsunamiRiskLevel: null,
      sedimentRiskCategory: null,
      nearbyPriceSummary: null, landPriceSummary: null, facilitySummary: null,
      fieldSourcesJson: null, rawPayloadJson: null, lastFetchError: null, fetchVersion: 1,
      fetchedAt: new Date().toISOString(),
      confirmedAt: new Date().toISOString(), confirmedBy: { id: "mock", name: "モックユーザー" },
      version: 2, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      auditLogs: [],
    };
  }
  const res = await apiFetch<{ investigation: PropertyInvestigationData }>(
    `/api/properties/${propertyId}/investigation/confirm`,
    { method: "POST" },
  );
  return res.investigation;
}

// Keep legacy exports for backward compatibility (used nowhere after page.tsx is updated)
export async function fetchInvestigationData(propertyId: string) {
  return fetchPropertyInvestigation(propertyId);
}
export async function triggerInvestigation(propertyId: string) {
  return triggerPropertyInvestigation(propertyId);
}
export async function confirmInvestigation(propertyId: string, _data?: unknown) {
  return confirmPropertyInvestigation(propertyId);
}

// ---------- Candidate Judgments ----------

export async function judgeCandidateAction(
  propertyId: string,
  candidateId: string,
  judgment: "same" | "different" | "pending",
) {
  if (USE_MOCK) {
    await mockDelay();
    const labels: Record<string, string> = {
      same: "同一物件として記録しました",
      different: "別物件として記録しました",
      pending: "保留にしました",
    };
    return { message: labels[judgment] ?? "記録しました" };
  }
  return apiFetch(`/api/properties/${propertyId}/candidates/${candidateId}/judge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ judgment }),
  });
}

// ---------- Buildings ----------

export async function fetchBuildings(keyword?: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: [], catalog: [] };
  }
  const qs = keyword ? `?keyword=${encodeURIComponent(keyword)}` : "";
  return apiFetch<{ data: unknown[]; catalog?: CatalogSearchItem[] }>(`/api/buildings${qs}`);
}

/** 名簿の建物をマンション棟にする(設計 2026-10-18 §6.3)。 */
export async function adoptCatalogBuildingApi(id: string) {
  return apiFetch<{ buildingId: string; kind: string }>(`/api/mansion-catalog/${encodeURIComponent(id)}/adopt`, { method: "POST" });
}

export async function fetchBuildingDetail(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { id, name: "モックマンション", address: "東京都新宿区1-1", totalFloors: 10, totalUnits: 50 };
  }
  return apiFetch(`/api/buildings/${id}`);
}

export async function createBuilding(data: Record<string, unknown>) {
  if (USE_MOCK) {
    await mockDelay();
    return { id: "b-mock-" + Date.now(), ...data };
  }
  return apiFetch("/api/buildings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function updateBuilding(id: string, data: Record<string, unknown>) {
  if (USE_MOCK) {
    await mockDelay();
    return { id, ...data };
  }
  return apiFetch(`/api/buildings/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export async function deleteBuilding(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { id, deleted: true };
  }
  return apiFetch<{ id: string; deleted: true }>(`/api/buildings/${id}`, {
    method: "DELETE",
  });
}

export async function fetchBuildingProperties(buildingId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: [] };
  }
  return apiFetch<{ data: unknown[] }>(`/api/buildings/${buildingId}/properties`);
}

export async function createBuildingUnit(
  buildingId: string,
  data: Record<string, unknown>,
) {
  if (USE_MOCK) {
    await mockDelay();
    return { id: "p-mock-" + Date.now(), ...data };
  }
  return apiFetch(`/api/buildings/${buildingId}/properties`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

// ---------- Similar (物件の新規登録で「似た物件がすでにあります」・M65 2026-12-24) ----------

export interface SimilarProperty {
  id: string;
  address: string | null;
  lotNumber: string | null;
  buildingName: string | null;
  roomNo: string | null;
}

/** 打った住所が URL に残らないよう POST + body。signal で古い問い合わせを打ち切る。 */
export async function fetchSimilarProperties(
  input: { address: string; lotNumber: string | null; roomNo: string | null },
  signal?: AbortSignal,
) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: [] as SimilarProperty[] };
  }
  return apiFetch<{ data: SimilarProperty[] }>(`/api/properties/similar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
}

// ---------- Suggest (autocomplete for property list) ----------

export async function fetchPropertySuggestions(q: string) {
  if (USE_MOCK) {
    await mockDelay();
    if (q.length < 2) return { data: [] };
    const ql = q.toLowerCase();
    return {
      data: MOCK_PROPERTIES.filter((p) =>
        p.address.toLowerCase().includes(ql),
      )
        .slice(0, 10)
        .map((p) => ({
          id: p.id,
          address: p.address,
          dmStatus: p.dmStatus,
          importSource: null as string | null,
          owners: [] as Array<{
            name: string | null;
            address: string | null;
            phone: string | null;
            zip: string | null;
            currentAddress: string | null;
            currentZip: string | null;
          }>,
        })),
    };
  }
  // Owner PII を URL に載せないため POST + body で送る（GETは廃止）
  return apiFetch<{
    data: Array<{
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
    }>;
  }>(`/api/properties/suggest`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q }),
  });
}

// ---------- Search (for import linkage) ----------

export async function searchProperties(query: string, opts: { caseStatus?: string } = {}) {
  if (USE_MOCK) {
    await mockDelay();
    const q = query.toLowerCase();
    return {
      data: MOCK_PROPERTIES.filter(
        (p) =>
          p.address.toLowerCase().includes(q) ||
          p.lotNumber?.toLowerCase().includes(q),
      ).slice(0, 10),
    };
  }
  return apiFetch<{
    data: Array<{
      id: string;
      address: string;
      lotNumber: string | null;
      realEstateNumber: string | null;
      propertyType: string;
      externalLinkKey: string | null;
      buildingName?: string | null;
      roomNo?: string | null;
      caseStatus?: string;
      /** 取扱区分(brokerage/resale・null=未定)。 */
      businessType?: string | null;
    }>;
  }>(
    `/api/properties/search?q=${encodeURIComponent(query)}` +
      (opts.caseStatus ? `&caseStatus=${encodeURIComponent(opts.caseStatus)}` : ""),
  );
}

/**
 * 所有者の更新(仕様 6.2)。⚠ヘッダは必ず `editLockHeaders()` を通す(手組みしない・
 *   6つの入口すべてが通す契約)。`opts.lockId` を渡した呼び出しだけ `X-Edit-Lock` が乗る。
 *   `opts` を省略した既存の呼び出し元(プルダウン等・鍵を持たない入口)は
 *   合言葉(`X-Edit-Screen`)だけを送る=従来どおり動く(Task 6)。
 */
export async function updateOwner(
  id: string,
  data: { note?: string | null; version: number } & Record<string, unknown>,
  opts: { lockId?: string | null } = {},
) {
  if (USE_MOCK) {
    await mockDelay();
    return { id, ...data };
  }
  return apiFetch<{
    id: string;
    name: string;
    note: string | null;
    version: number;
  }>(`/api/owners/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...editLockHeaders(opts.lockId) },
    body: JSON.stringify(data),
  });
}

// 法人番号 lookup preview（Phase B）。Owner 行は更新しない。
// mock モードでは MockCorporateLookupProvider 相当のレスポンスを返す。
/** 入力種別。12桁=会社法人等番号 / 13桁=法人番号 / invalid。 */
export type CorporateIdentifierKindDTO =
  | "company_corporate_number_12"
  | "corporate_number_13"
  | "invalid";

/** 国税庁結果 vs 既存 Owner の不一致分類(生値ではなくフラグ)。 */
export type CorporateLookupConflictDTO = "match" | "conflict" | "unknown";

export interface CorporateLookupApiResponse {
  /** 入力種別(12桁/13桁)。route が server 側で解決。古い server では undefined。 */
  inputKind?: CorporateIdentifierKindDTO;
  /** 12桁入力時に算出した、または13桁入力をそのまま採用した解決済み13桁法人番号。 */
  resolvedCorporateNumber13?: string;
  /** 国税庁結果と既存 Owner 名/住所の不一致分類。 */
  conflict?: CorporateLookupConflictDTO;
  lookup: {
    found: boolean;
    isClosed: boolean;
    closeDate: string | null;
    closeCause: string | null;
    record: {
      corporateNumber: string;
      name: string;
      furigana: string | null;
      address: string;
      prefectureName: string | null;
      cityName: string | null;
      streetNumber: string | null;
      postCode: string | null;
      updateDate: string | null;
    } | null;
    fetchedAt: string;
    source: string;
  };
}

export async function lookupOwnerCorporateNumber(
  ownerId: string,
  corporateNumber: string,
): Promise<CorporateLookupApiResponse> {
  if (USE_MOCK) {
    await mockDelay();
    const fetchedAt = new Date().toISOString();
    if (corporateNumber === "9999999999999") {
      return {
        lookup: {
          found: false,
          isClosed: false,
          closeDate: null,
          closeCause: null,
          record: null,
          fetchedAt,
          source: "mock-corporate-lookup",
        },
      };
    }
    if (corporateNumber === "9888888888888") {
      return {
        lookup: {
          found: true,
          isClosed: true,
          closeDate: "2024-12-31",
          closeCause: "01",
          record: {
            corporateNumber,
            name: "廃止モック株式会社",
            furigana: "ハイシモックカブシキガイシャ",
            address: "東京都港区六本木1-1-1",
            prefectureName: "東京都",
            cityName: "港区",
            streetNumber: "六本木1-1-1",
            postCode: "1060032",
            updateDate: "2024-12-31",
          },
          fetchedAt,
          source: "mock-corporate-lookup",
        },
      };
    }
    return {
      lookup: {
        found: true,
        isClosed: false,
        closeDate: null,
        closeCause: null,
        record: {
          corporateNumber,
          name: "モック株式会社",
          furigana: "モックカブシキガイシャ",
          address: "東京都千代田区丸の内1-1-1",
          prefectureName: "東京都",
          cityName: "千代田区",
          streetNumber: "丸の内1-1-1",
          postCode: "1000005",
          updateDate: "2025-04-01",
        },
        fetchedAt,
        source: "mock-corporate-lookup",
      },
    };
  }
  return apiFetch<CorporateLookupApiResponse>(
    `/api/owners/${ownerId}/corporate-lookup`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ corporateNumber }),
    },
  );
}

// 法人番号 lookup 結果の Owner への反映実行（Phase C）。
// サーバ側で再 lookup → expectedRecord と一致するときのみ apply フィールドを更新する。
// rawData / PII は detail に残さない（AuditLog 仕様）。
export interface CorporateApplyRequest {
  corporateNumber: string;
  version: number;
  apply: {
    name: boolean;
    address: boolean;
    zip: boolean;
    corporateNumber: boolean;
  };
  expectedRecord: {
    corporateNumber: string;
    name: string;
    address: string;
    postCode: string | null;
    updateDate: string | null;
  };
  allowClosed?: boolean;
  /** conflict("明らかな不一致")時に反映を許可する確認フラグ(allowClosed と同型)。 */
  acknowledgeConflict?: boolean;
  /** 12桁で lookup した場合の元の会社法人等番号(12桁)。apply.corporateNumber=true 時に併せて保存。 */
  companyRegistryNumber?: string;
}

export interface CorporateApplyResponse {
  ok: true;
  owner: { id: string; version: number };
}

/**
 * ⚠ヘッダは必ず `editLockHeaders()` を通す(手組みしない・6つの入口すべてが通す契約・
 *   Task 8)。`opts.lockId` を渡した呼び出し(物件詳細の所有者カード内)だけ
 *   `X-Edit-Lock` が乗る。省略した呼び出し元(`admin/owners/[id]`・鍵を持たない入口)は
 *   合言葉(`X-Edit-Screen`)だけを送る(`updateOwner` と同型)。
 */
export async function applyOwnerCorporate(
  ownerId: string,
  payload: CorporateApplyRequest,
  opts: { lockId?: string | null } = {},
): Promise<CorporateApplyResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      ok: true,
      owner: { id: ownerId, version: payload.version + 1 },
    };
  }
  return apiFetch<CorporateApplyResponse>(
    `/api/owners/${ownerId}/corporate-apply`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...editLockHeaders(opts.lockId) },
      body: JSON.stringify(payload),
    },
  );
}

// 物件×所有者単位のメモなどを更新する（PropertyOwner.note）。
// Owner.note (所有者本体のメモ) とは別軸なので updateOwner と混同しない。
export async function updatePropertyOwner(
  propertyId: string,
  ownerId: string,
  data: { note?: string | null; relationship?: string | null; isPrimary?: boolean },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { propertyId, ownerId, ...data };
  }
  return apiFetch<{
    id: string;
    propertyId: string;
    ownerId: string;
    note: string | null;
    relationship: string | null;
    isPrimary: boolean;
  }>(`/api/properties/${propertyId}/owners/${ownerId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

/**
 * 所有者を**この物件から外す**(紐付けだけを消す)。
 *
 * ⚠**所有者そのものは消えない**。消えるのは PropertyOwner 行=
 *   この物件での関係・主所有者フラグ・**物件×所有者のメモ(PropertyOwner.note)**。
 *   所有者に付けた OwnerMemo は物件を参照しているだけなので残る。
 * ⚠server 側は **管理者(user_management:read)+ owner:write** を要求する
 *   (発注者判断 2026-08-21:「事務担当は付け替えだけに」)。
 */
export async function unlinkPropertyOwner(propertyId: string, ownerId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { message: "紐付けを解除しました" };
  }
  return apiFetch<{ message: string }>(
    `/api/properties/${propertyId}/owners/${ownerId}`,
    { method: "DELETE" },
  );
}

/** 宛先不明の解除の結果(件数だけ・氏名や住所は含まない)。 */
export interface ClearOwnerDmUndeliverableResult {
  /** 解除した記録の数 */
  cleared: number;
  /** 共有でまとめて送った記録(解除していない)の数 */
  sharedSkipped: number;
  /** 物件の住所あて・担当できない物件などの記録(解除していない)の数 */
  otherSkipped: number;
  /** 「宛先不明」の印を外した物件の数 */
  flagsCleared: number;
  /** DM 可否を「送付可」に戻した物件の数 */
  dmStatusRestored: number;
}

/**
 * 宛先不明の解除(2026-11-13)。所有者の登記上の住所を別の住所に替えて保存したあとに呼ぶ。
 * 古い住所あての「宛先不明」を、送付対象から外す理由に数えなくする(記録は残る)。
 */
export async function clearOwnerDmUndeliverable(propertyId: string, ownerId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { cleared: 0, sharedSkipped: 0, otherSkipped: 0, flagsCleared: 0, dmStatusRestored: 0 };
  }
  return apiFetch<ClearOwnerDmUndeliverableResult>(
    `/api/properties/${propertyId}/owners/${ownerId}/clear-dm-undeliverable`,
    { method: "POST" },
  );
}

export async function searchOwners(query: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { data: [] };
  }
  return apiFetch<{
    data: Array<{
      id: string;
      name: string;
      nameKana: string | null;
      phone: string | null;
      address: string | null;
      externalLinkKey: string | null;
    }>;
  }>(`/api/owners/search?q=${encodeURIComponent(query)}`);
}

// 新規所有者の作成と物件への紐付けを 1 リクエストで atomic に行う（Codex P1 対応）。
// POST /api/properties/[id]/owners/create-and-link。サーバ側 transaction で owner 作成と
// PropertyOwner link を同時に成功/失敗させ、フロントでの createOwner→link 逐次実行で生じる
// orphan owner（作成されたが紐付かない）を防ぐ。
export async function createAndLinkOwnerToProperty(
  propertyId: string,
  payload: {
    name: string;
    nameKana?: string | null;
    phone?: string | null;
    zip?: string | null;
    address?: string | null;
    email?: string | null;
    relationship?: string | null;
    isPrimary?: boolean;
  },
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      owner: { id: "mock-owner-id", name: payload.name, version: 1 },
      propertyOwner: {
        id: "mock-property-owner-id",
        propertyId,
        ownerId: "mock-owner-id",
        relationship: payload.relationship ?? null,
        isPrimary: payload.isPrimary ?? false,
      },
    };
  }
  return apiFetch<{
    owner: { id: string; name: string; version: number };
    propertyOwner: {
      id: string;
      propertyId: string;
      ownerId: string;
      relationship: string | null;
      isPrimary: boolean;
    };
  }>(`/api/properties/${propertyId}/owners/create-and-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

// 既存の所有者を物件に紐付ける（POST /api/properties/[id]/owners・linkOwnerSchema 準拠）。
export async function linkOwnerToProperty(
  propertyId: string,
  data: { ownerId: string; relationship?: string | null; isPrimary?: boolean },
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id: "mock-property-owner-id",
      propertyId,
      ownerId: data.ownerId,
      relationship: data.relationship ?? null,
      isPrimary: data.isPrimary ?? false,
    };
  }
  return apiFetch<{
    id: string;
    propertyId: string;
    ownerId: string;
    relationship: string | null;
    isPrimary: boolean;
  }>(`/api/properties/${propertyId}/owners`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

// ---------- File Upload ----------

export async function uploadFile(
  propertyId: string,
  file: File,
  type: "photo" | "attachment",
  options?: {
    attachmentType?: "general" | "registry";
    /** どの取引の書類か("common"=共通・取引の id)。省略=未区分(2026-11-04)。 */
    dealScope?: string | null;
  },
) {
  if (USE_MOCK) {
    await mockDelay();
    return {
      data: {
        id: `${type}-mock-${Date.now()}`,
        fileName: file.name,
        fileUrl: URL.createObjectURL(file),
        fileSize: file.size,
        mimeType: file.type,
        type: options?.attachmentType ?? "general",
      },
    };
  }
  // 写真の HEIC/HEIF は送る前に JPEG に変える(どのブラウザでも表示・サムネイルができるように・2026-12-03)。
  let sendFile = file;
  if (type === "photo") {
    const prepared = await prepareHeifPhotoForUpload(file);
    if (!prepared.ok) throw new Error(prepared.error);
    sendFile = prepared.file;
  }
  const formData = new FormData();
  formData.append("file", sendFile);
  // 写真は一覧用の小さな写真もブラウザで作って一緒に送る(作れなければ元の写真だけ・2026-12-03 案A)。
  if (type === "photo") await appendPhotoThumbnail(formData, sendFile);
  if (type === "attachment" && options?.attachmentType) {
    formData.append("type", options.attachmentType);
  }
  if (type === "attachment" && options?.dealScope) {
    formData.append("dealScope", options.dealScope);
  }
  const endpoint =
    type === "photo"
      ? `/api/properties/${propertyId}/photos`
      : `/api/properties/${propertyId}/attachments`;
  const res = await fetch(endpoint, { method: "POST", body: formData });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

/**
 * 添付がどの取引の書類かを決める(買取再販の仕入/売却・2026-11-04)。
 * scope: "common"=共通・取引の id・null=未区分に戻す。1件の選び直しも、推定どおりのまとめての確定もこれ。
 */
export async function updateAttachmentDealScope(
  propertyId: string,
  items: Array<{ attachmentId: string; scope: string | null }>,
): Promise<{ updated: number }> {
  const res = await fetch(`/api/properties/${propertyId}/attachments/deal-scope`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

/** 「この謄本から基本情報に反映」。notice=画面に出す結果(入れた欄・読めない理由)。 */
export async function applyRegistryBasicInfo(propertyId: string, attachmentId: string): Promise<{ filled: string[]; notice: string | null }> {
  const res = await fetch(`/api/properties/${propertyId}/attachments/${attachmentId}/registry-fill`, { method: "POST" });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

export interface ScanUploadResult {
  id: string;
  docKind: string | null;
  docTitle: string | null;
  docConfidence: string | null;
  scan: { pages: number; ocr: "done" | "unavailable" | "failed"; ocrChars: number };
}

/** 書類を撮る: 紙の形に直した画像(並び順)を送り、1つの PDF にして添付に入れる。 */
export async function uploadScannedDocument(propertyId: string, pages: readonly Blob[]): Promise<ScanUploadResult> {
  const formData = new FormData();
  pages.forEach((page, i) => formData.append("page", page, `page-${i + 1}.jpg`));
  const res = await fetch(`/api/properties/${propertyId}/attachments/scan`, { method: "POST", body: formData });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

/** まとめてある PDF の分け方(1 から数えたページ・両端を含む)。kind は種類の code・"registry"(謄本)・null(その他)。 */
export interface BundleSegment {
  from: number;
  to: number;
  kind: string | null;
}

export interface BundleAnalysisResult {
  /** 読めない PDF は null(=分けずに保存する)。 */
  pageCount: number | null;
  pageKinds: (string | null)[];
  segments: BundleSegment[];
  ocr: "done" | "unavailable" | "failed" | "skipped";
  tooManyPages: boolean;
}

/** まとめてある PDF の分け方の案(保存はしない)。 */
export async function analyzeBundlePdf(propertyId: string, file: File): Promise<BundleAnalysisResult> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch(`/api/properties/${propertyId}/attachments/split-analyze`, { method: "POST", body: formData });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

/** まとめてある PDF を、確かめた分け方で書類ごとに保存する(元の1冊も残る)。 */
export async function saveSplitPdf(
  propertyId: string,
  file: File,
  segments: readonly BundleSegment[],
  opts: { containsRegistry?: boolean; dealScope?: string | null } = {},
): Promise<{ originalId: string; parts: number; registryParts: number; registryNotice?: string | null }> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("segments", JSON.stringify(segments));
  // どの取引の書類か(謄本の部分には付かない・2026-11-04)。
  if (opts.dealScope) formData.append("dealScope", opts.dealScope);
  // 謄本のページが入っている(人が分け目を消してつなげた場合も)=サーバーは元の名前を使わない。
  if (opts.containsRegistry) formData.append("containsRegistry", "1");
  const res = await fetch(`/api/properties/${propertyId}/attachments/split`, { method: "POST", body: formData });
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

// ---------- Property Create ----------

export async function createProperty(data: {
  propertyType: string;
  address: string;
  postalCode?: string | null;
  lotNumber?: string | null;
  /** 物件名(任意)。集合住宅の種別のときだけ値が入る。 */
  buildingName?: string | null;
  /** 部屋番号(任意)。区分マンションのときだけ値が入る。 */
  roomNo?: string | null;
  introductionRoute?: string | null;
  note?: string | null;
  /** 物件名から棟へつなぐ選び方(区分マンションのときだけ)。省略=auto。 */
  buildingChoice?: BuildingChoice;
}): Promise<{ id: string; buildingLink?: BuildingLinkOutcome | null }> {
  if (USE_MOCK) {
    await mockDelay();
    return { id: "mock-new-property-id" };
  }
  return apiFetch<{ id: string; buildingLink?: BuildingLinkOutcome | null }>("/api/properties", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

// ---------- Convert field-survey pin to property ----------

export async function convertPinToProperty(
  pinId: string,
  data: {
    propertyType: string;
    address: string;
    postalCode?: string | null;
    lotNumber?: string | null;
    buildingNumber?: string | null;
    realEstateNumber?: string | null;
  },
): Promise<{ id: string }> {
  if (USE_MOCK) {
    await mockDelay();
    return { id: "mock-converted-property-id" };
  }
  return apiFetch<{ id: string }>(
    `/api/field-survey/pins/${encodeURIComponent(pinId)}/convert-to-property`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) },
  );
}

/** suggestPinAddress の応答。precision: "rsdt"=号まで / "block"=番まで(ローカル照合) / "town"=町丁目まで。 */
export interface SuggestPinAddressResponse {
  result:
    | {
        found: true;
        address: string;
        precision?: "rsdt" | "block" | "town";
        /** 住居表示未実施地域のみ: 最寄り街区点の**地番**(地番欄の初期値候補・要確認)。 */
        lotNumber?: string;
      }
    | { found: false };
}

/** ピンの座標から住所（住居表示）を提案。座標は client に降ろさず server で解決。 */
export async function suggestPinAddress(
  pinId: string,
): Promise<SuggestPinAddressResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      result: {
        found: true,
        address: "東京都〇〇区〇〇3丁目19-4",
        precision: "rsdt",
      },
    };
  }
  // POST 固定: 座標を外部へ送る副作用を持つため、cross-site 遷移(GET)で
  // 発動しないようにする(SameSite=Lax が cross-site POST を遮る)。
  return apiFetch<SuggestPinAddressResponse>(
    `/api/field-survey/pins/${encodeURIComponent(pinId)}/suggest-address`,
    { method: "POST" },
  );
}

/**
 * ピン 1 件の座標だけを取る (`/pins/[id]/location` = 座標のみ射影)。
 *
 * ⚠詳細 GET (`/pins/[id]`) は memo 本文まで返すため、**位置だけ見る操作では使わない**
 * (client のメモリに生 memo を乗せない)。
 * ⚠**押した / 開いた 1 件だけ**取りに行く。他人の pin を見ると server が
 * `field_survey_pin_view` を監査に残すので、一覧の全行分をまとめて取ると
 * 「見た」記録が積み上がって監査が意味を失う。
 *
 * 403 / 404 / 通信失敗はすべて null にまとめ、理由を呼び出し元へ持ち出さない
 * (fail-closed)。失敗を console にも出さない (座標・PII をログに残さない方針)。
 */
export async function fetchPinLocation(
  pinId: string,
): Promise<{ lat: number; lng: number } | null> {
  if (USE_MOCK) {
    await mockDelay();
    return { lat: 35.7038, lng: 139.5989 };
  }
  try {
    const res = await fetch(
      `/api/field-survey/pins/${encodeURIComponent(pinId)}/location`,
      { credentials: "same-origin" },
    );
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as {
      data?: { lat?: unknown; lng?: unknown };
    } | null;
    const lat = Number(body?.data?.lat);
    const lng = Number(body?.data?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
  } catch {
    // 通信失敗 (オフライン等)。開き直しで再試行できるので静かに諦める。
    return null;
  }
}

export interface CandidatePinRow {
  id: string;
  staffUserId: string;
  createdAt: string;
  hasMemo?: boolean;
  /** 現地写真 cover サムネイル URL (場所特定用)。写真が無ければ null。 */
  coverPhotoUrl?: string | null;
  /** 現地写真の枚数。 */
  photoCount?: number;
}

/**
 * 物件化前の候補(candidate×open)を取得する。
 * 専用エンドポイントが座標・memo 本文を除外して返す(一覧は表示しない=非PII)。
 */
export async function listCandidatePins(
  order: "newest" | "oldest" = "newest",
  /** 続きの位置 (前回応答の nextCursor)。未指定なら先頭から。 */
  after?: string | null,
): Promise<{
  data: CandidatePinRow[];
  /** まだ続きがある場合 true (= nextCursor が入る)。 */
  truncated?: boolean;
  /** 次の「もっと見る」に渡す位置。続きが無ければ null。 */
  nextCursor?: string | null;
}> {
  if (USE_MOCK) {
    await mockDelay();
    return { data: [], truncated: false, nextCursor: null };
  }
  // ⚠カーソルは日時+IDの合成文字列。必ず URL エンコードして渡す。
  const qs = new URLSearchParams({ order });
  if (after) qs.set("after", after);
  return apiFetch<{
    data: CandidatePinRow[];
    truncated?: boolean;
    nextCursor?: string | null;
  }>(`/api/field-survey/pins/candidates?${qs.toString()}`);
}

// ---------- Audit Logs ----------

export async function fetchAuditLogs() {
  if (USE_MOCK) {
    await mockDelay();
    return { data: MOCK_AUDIT_LOGS };
  }
  return apiFetch<{ data: typeof MOCK_AUDIT_LOGS }>("/api/admin/audit-logs");
}

// ---------- Owner Correction Candidates (dry-run) ----------

export interface OwnerCorrectionCandidate {
  id: string;
  name: string | null;
  address: string | null;
  /** 現住所(マスク済み)。登記上の住所が空のとき一覧に出す(2026-12-11)。 */
  currentAddress?: string | null;
  zip: string | null;
  phone: string | null;
  /**
   * Phase E: owner_corporate_number の display-level に従ったマスク済法人番号。
   * 事前確定方針:
   * - full → 生値
   * - edit/read/masked/partial → 先頭4桁+マスク
   * - hidden または Owner.corporateNumber が null → null
   */
  corporateNumberMasked: string | null;
  hasNote: boolean;
  hasExternalLinkKey: boolean;
  version: number;
  propertyOwnerCount: number;
  singlePropertyId: string | null;
  /**
   * P2 (#139 二次回帰): このビューアが実際にこの所有者の紐づき物件を
   * 1件以上見られるか(スコープ済み propertyOwners 配列が非空かどうか)。
   * propertyOwnerCount(_count)は可視範囲スコープ対象外なので、件数は正でも
   * これが false になりうる(担当外の物件しか無い owner を field_staff が
   * 見たとき)。boolean のみで物件ID等の中身は含まない。
   */
  hasReachableProperty: boolean;
  changeLogCount: number;
  importFileName: string | null;
  importRowNumber: number | null;
  blockReasons: string[];
  recommendedAction: "hold" | "review" | "delete_candidate" | "merge_candidate";
  types: string[];
  /**
   * duplicate グループに属する candidate のみ非 null（opaque ID、PII 復元不可）。
   * 経路ごとに prefix が異なる:
   *   - name_address      : "dup-N"
   *   - corporate_number  : "dup-cn-N"
   *   - corporate_name    : "dup-cname-N"（法人名一致・2026-11-24）
   *   - external_link_key : "dup-elk-N"
   */
  duplicateGroupId: string | null;
  /** duplicate グループ内候補件数。duplicateGroupId が null なら null。 */
  duplicateGroupSize: number | null;
  /**
   * Phase 2-A: duplicate グループの一致経路。
   * 1 candidate が複数経路で同時にヒットしても 1 つだけ採用される
   * （優先順: name_address > corporate_number > corporate_name > external_link_key）。
   * duplicateGroupId が null なら null。
   */
  duplicateMatchedBy:
    | "name_address"
    | "corporate_number"
    | "corporate_name"
    | "external_link_key"
    | null;
  /**
   * Phase 2-B: address が DB 上 null ではないが trim 後に空欄
   * （半角/全角空白・タブ等のみ）の場合 true。boolean のみで PII を含まない。
   */
  addressIsWhitespaceOnly?: boolean;
  /** 名前が自治体・国(public-owner-name.ts・2026-11-24)。表示の印だけ。真偽値のみで名前は含まない。 */
  isPublicOwner?: boolean;
}

export interface OwnerCorrectionCandidatesResponse {
  total: number;
  type: string;
  candidates: OwnerCorrectionCandidate[];
  summary: {
    orphanCount: number;
    addressNullCount: number;
    duplicateCount: number;
    /**
     * Phase 2-A: duplicate 経路別の件数（PII を含まない）。
     * candidate は単一の duplicateMatchedBy を持つので、合計値は
     * duplicateCount と一致する。
     */
    duplicateMatchedByCounts?: {
      name_address: number;
      corporate_number: number;
      /** 法人名一致（2026-11-24 追加）。 */
      corporate_name?: number;
      external_link_key: number;
    };
    /**
     * Phase 2-A Codex P1: 法人番号重複検出が現セッションの表示権限で
     * 利用可能か（owner_corporate_number === "full" のみ true）。
     * false の場合、duplicateMatchedBy="corporate_number" の候補は
     * 一切 API レスポンスに含まれず matchedByCounts.corporate_number=0 となる。
     * UI は権限不足メッセージの表示判断に使う。値は boolean のみで PII を含まない。
     */
    corporateNumberDuplicateAvailable?: boolean;
    /**
     * P2 (#139 fallout): singlePropertyId と同じくセッションが property:read
     * を持つか(boolean のみ・PII を含まない)。false のとき、UI は「物件」列の
     * リンクを出さず件数だけ表示する(property:read が無いユーザーには
     * /properties?ownerId=... が必ず 403 になるため)。
     */
    propertyLinkAvailable?: boolean;
    allCount: number;
  };
}

export async function fetchOwnerCorrectionCandidates(
  type: "all" | "orphan" | "address_null" | "duplicate" = "all",
): Promise<OwnerCorrectionCandidatesResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      total: 0,
      type,
      candidates: [],
      summary: { orphanCount: 0, addressNullCount: 0, duplicateCount: 0, allCount: 0 },
    };
  }
  return apiFetch<OwnerCorrectionCandidatesResponse>(
    `/api/admin/owners/correction-candidates?type=${type}`,
  );
}

// ---------- Phase E: 法人番号混入 candidate (dry-run) ----------

export type CorporateCandidateFilterType =
  | "all"
  | "missing"
  | "conflict"
  | "multi"
  | "same";

export interface CorporateCandidateRowDTO {
  ownerId: string;
  ownerNameMasked: string | null;
  ownerAddressMasked: string | null;
  existingCorporateNumberMasked: string | null;
  candidateCorporateNumberMasked: string | null;
  candidateCount: 1 | "many";
  detectedIn: Array<"name" | "address" | "note">;
  type: "missing" | "same" | "conflict" | "multi";
  version: number;
  detailUrl: string;
  /** その所有者の物件へ飛ぶリンクの材料(2026-11-16)。古い応答には無い。 */
  propertyLink?: { count: number; singlePropertyId: string | null; hasReachableProperty: boolean; available: boolean };
}

export interface CorporateCandidatesResponse {
  type: CorporateCandidateFilterType;
  candidates: CorporateCandidateRowDTO[];
  summary: {
    missing: number;
    conflict: number;
    multi: number;
    same: number;
    totalCandidates: number;
  };
  hasNextPage: boolean;
  nextCursor: string | null;
  truncated: boolean;
}

// Phase F: 単一 Owner の法人番号候補（Phase E と同じ分類）+ Owner 概要を返す。
// レスポンス内で「候補値」「既存法人番号」は display-level に従いマスク済み。
export interface AdminOwnerCorporateCandidateResponse {
  owner: {
    ownerId: string;
    /** 登記上の住所（マスク済み） */
    ownerAddressMasked: string | null;
    ownerNameMasked: string | null;
    /** 現住所（マスク済み・未設定なら null） */
    ownerCurrentAddressMasked: string | null;
    existingCorporateNumberMasked: string | null;
    version: number;
    propertyOwnerCount: number;
  };
  candidate: CorporateCandidateRowDTO | null;
}

export async function fetchAdminOwnerCorporateCandidate(
  ownerId: string,
): Promise<AdminOwnerCorporateCandidateResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      owner: {
        ownerId,
        ownerNameMasked: null,
        ownerAddressMasked: null,
        ownerCurrentAddressMasked: null,
        existingCorporateNumberMasked: null,
        version: 1,
        propertyOwnerCount: 0,
      },
      candidate: null,
    };
  }
  return apiFetch<AdminOwnerCorporateCandidateResponse>(
    `/api/admin/owners/${ownerId}/corporate-candidate`,
  );
}

export async function fetchCorporateCandidates(
  type: CorporateCandidateFilterType = "all",
  options?: { limit?: number; cursor?: string | null },
): Promise<CorporateCandidatesResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      type,
      candidates: [],
      summary: {
        missing: 0,
        conflict: 0,
        multi: 0,
        same: 0,
        totalCandidates: 0,
      },
      hasNextPage: false,
      nextCursor: null,
      truncated: false,
    };
  }
  const params = new URLSearchParams({ type });
  if (options?.limit != null) params.set("limit", String(options.limit));
  if (options?.cursor) params.set("cursor", options.cursor);
  return apiFetch<CorporateCandidatesResponse>(
    `/api/admin/owners/correction/corporate-number-candidates?${params.toString()}`,
  );
}

// ---------- 法人番号 一括反映（missing 候補 → 検出番号 lookup → 番号のみ反映） ----------
// server route: POST /api/admin/owners/correction/corporate-number-bulk-apply
// client は {ownerId, version} のみ送る。検出 / 国税庁 lookup / 廃止判定は server が再実行する。
// version は楽観ロック用（stale でも server 側で version_conflict として安全に skip）。
export type BulkCorporateApplyStatus =
  | "applied"
  | "already_set"
  | "not_found"
  | "version_conflict"
  | "no_single_detection"
  | "lookup_no_result"
  | "closed"
  | "lookup_error"
  | "not_processed";

export interface BulkCorporateApplyItem {
  ownerId: string;
  version: number;
}

export interface BulkCorporateApplyResultRow {
  ownerId: string;
  status: BulkCorporateApplyStatus;
}

export interface BulkCorporateApplyResponse {
  results: BulkCorporateApplyResultRow[];
  requested: number;
  applied: number;
}

export async function bulkApplyCorporateNumbers(
  owners: BulkCorporateApplyItem[],
): Promise<BulkCorporateApplyResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      results: owners.map((o) => ({
        ownerId: o.ownerId,
        status: "applied" as const,
      })),
      requested: owners.length,
      applied: owners.length,
    };
  }
  return apiFetch<BulkCorporateApplyResponse>(
    "/api/admin/owners/correction/corporate-number-bulk-apply",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owners }),
    },
  );
}

// ---------- 割れた会社法人等番号の復元(候補一覧 / 一括復元) ----------
// server route: GET  /api/admin/owners/correction/corporate-restore-candidates
//               POST /api/admin/owners/correction/corporate-restore-apply
// client は {ownerId, version} と addressMode のみ送る。検出・復元・国税庁 lookup は
// server が再実行する(client は信頼境界外)。マスキングは server 側で適用済み。

export type SplitCorporateTypeDTO =
  | "address_name_split"
  | "name_fragment"
  | "number_set_name_lost";

export interface CorporateRestoreRowDTO {
  ownerId: string;
  type: SplitCorporateTypeDTO;
  ownerNameMasked: string | null;
  ownerAddressMasked: string | null;
  registry12Masked: string | null;
  corporate13Masked: string | null;
  cleanedNameMasked: string | null;
  eligible: boolean;
  version: number;
  detailUrl: string;
  /** その所有者の物件へ飛ぶリンクの材料(2026-11-16)。古い応答には無い。 */
  propertyLink?: { count: number; singlePropertyId: string | null; hasReachableProperty: boolean; available: boolean };
}

export interface CorporateRestoreCandidatesResponse {
  rows: CorporateRestoreRowDTO[];
  summary: {
    split: number;
    fragment: number;
    nameLost: number;
    total: number;
  };
  truncated: boolean;
}

export async function fetchCorporateRestoreCandidates(): Promise<CorporateRestoreCandidatesResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      rows: [],
      summary: { split: 0, fragment: 0, nameLost: 0, total: 0 },
      truncated: false,
    };
  }
  return apiFetch<CorporateRestoreCandidatesResponse>(
    "/api/admin/owners/correction/corporate-restore-candidates",
  );
}

export type CorporateRestoreApplyStatus =
  | "applied"
  | "not_found"
  | "version_conflict"
  | "no_detection"
  | "not_eligible"
  | "lookup_no_result"
  | "closed"
  | "lookup_error"
  | "not_processed";

/** 住所の反映モード: nta=国税庁の最新本店所在地(+郵便番号) / cleaned=断片除去のみ */
export type CorporateRestoreAddressMode = "nta" | "cleaned";

export interface CorporateRestoreApplyResultRow {
  ownerId: string;
  status: CorporateRestoreApplyStatus;
}

export interface CorporateRestoreApplyResponse {
  results: CorporateRestoreApplyResultRow[];
  requested: number;
  applied: number;
}

export async function applyCorporateRestore(
  owners: BulkCorporateApplyItem[],
  addressMode: CorporateRestoreAddressMode,
): Promise<CorporateRestoreApplyResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      results: owners.map((o) => ({
        ownerId: o.ownerId,
        status: "applied" as const,
      })),
      requested: owners.length,
      applied: owners.length,
    };
  }
  return apiFetch<CorporateRestoreApplyResponse>(
    "/api/admin/owners/correction/corporate-restore-apply",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owners, addressMode }),
    },
  );
}

// ---------- Address lookup (郵便番号 / 住所補完) ----------
// APIキーは server-side route (/api/address/lookup/*) と server lib 内でのみ使う。
// client はここから route を叩くだけで APIキー(secret env) には一切触れない
// （外部 API を client から直接呼ばない＝server-side proxy 経由に統一）。

/** 郵便番号 → 住所候補。route 経由で取得する。 */
export async function fetchAddressByPostalCode(
  zip: string,
): Promise<{ candidates: AddressLookupCandidate[] }> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      candidates: [
        {
          postalCode: "1000005",
          prefecture: "東京都",
          city: "千代田区",
          town: "丸の内",
          addressLine: "東京都千代田区丸の内",
          source: "mock",
        },
      ],
    };
  }
  return apiFetch<{ candidates: AddressLookupCandidate[] }>(
    `/api/address/lookup/postal-code?zip=${encodeURIComponent(zip)}`,
  );
}

/**
 * 住所文字列 → 郵便番号付き候補。route 経由で取得する。
 * 住所は URL に載せず POST body で送る（住所 PII を browser history / proxy / access log に残さない）。
 */
export async function fetchAddressCandidates(
  address: string,
): Promise<{ candidates: AddressLookupCandidate[] }> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      candidates: [
        {
          postalCode: "1000005",
          prefecture: "東京都",
          city: "千代田区",
          town: "丸の内",
          addressLine: address,
          source: "mock",
        },
      ],
    };
  }
  return apiFetch<{ candidates: AddressLookupCandidate[] }>(
    "/api/address/lookup/search",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address }),
    },
  );
}

// ---------- Corporate lookup (法人番号 → 法人名・本店所在地) ----------
// APIキー(CORPORATE_NUMBER_API_APP_ID)は server-side route (/api/corporate/lookup) と server lib
// (@/lib/corporate-lookup) 内でのみ使う。client はここから route を叩くだけで appId(secret env)
// には一切触れない（外部 NTA API を client から直接呼ばない＝server-side proxy 経由に統一）。

/**
 * 法人番号 → 法人名・本店所在地の候補。route 経由で取得する。
 * 法人番号は URL に載せず POST body で送る（PR-2b の教訓: 識別子を browser history /
 * proxy / access log に残さない）。0件は candidates:[]、廃止法人も record を候補に含める。
 */
export async function fetchCorporateLookup(
  corporateNumber: string,
): Promise<{ candidates: CorporateLookupRecord[] }> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      candidates: [
        {
          corporateNumber,
          name: "モック株式会社",
          furigana: "モックカブシキガイシャ",
          address: "東京都千代田区丸の内１−１−１",
          prefectureName: "東京都",
          cityName: "千代田区",
          streetNumber: "丸の内１−１−１",
          postCode: "1000005",
          updateDate: "2025-04-01",
        },
      ],
    };
  }
  return apiFetch<{ candidates: CorporateLookupRecord[] }>(
    "/api/corporate/lookup",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ corporateNumber }),
    },
  );
}

// ---------- 郵便番号×住所 整合チェック（read-only レポート） ----------

export type PostalAuditVerdict = "match" | "mismatch" | "indeterminate";
export type PostalAuditIndeterminateReason =
  | "invalid_postal_code"
  | "address_empty"
  | "no_candidate"
  | "lookup_unavailable"
  // 時間バジェット超過で照合まで到達しなかった（未処理）owner。route は silent に
  // 切り捨てず、verdict=indeterminate / reason=not_processed の行として返す（Codex P1）。
  | "not_processed";

export interface PostalAuditRowDTO {
  ownerId: string;
  nameMasked: string | null;
  zipMasked: string | null;
  addressMasked: string | null;
  apiAddressLine: string | null;
  verdict: PostalAuditVerdict;
  reason: PostalAuditIndeterminateReason | null;
}

export interface PostalCodeAuditResponse {
  apiConfigured: boolean;
  truncated: boolean;
  // 時間バジェット（POSTAL_AUDIT_TIME_BUDGET_MS）超過で未処理 owner が出たか（Codex P1）。
  timeBudgetExhausted: boolean;
  // 実際に照合まで到達した owner 件数。
  processed: number;
  // 時間バジェット超過などで未処理（not_processed）になった owner 件数。
  notProcessed: number;
  maxTargets: number;
  // lookup ループの経過時間バジェット（ミリ秒）。通知文言の根拠に使う。
  timeBudgetMs: number;
  summary: {
    total: number;
    match: number;
    mismatch: number;
    indeterminate: number;
  };
  rows: PostalAuditRowDTO[];
}

/** 郵便番号×住所 整合チェックレポートを取得する（read-only）。 */
export async function fetchPostalCodeAudit(): Promise<PostalCodeAuditResponse> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      apiConfigured: false,
      truncated: false,
      timeBudgetExhausted: false,
      processed: 0,
      notProcessed: 0,
      maxTargets: 200,
      timeBudgetMs: 45000,
      summary: { total: 0, match: 0, mismatch: 0, indeterminate: 0 },
      rows: [],
    };
  }
  return apiFetch<PostalCodeAuditResponse>("/api/admin/postal-code-audit");
}

// ---------- DM送付管理(PR-A): 宛名CSVの控えと送付確定 ----------

export interface DmBatchSummary {
  id: string;
  createdAt: string;
  rowCount: number;
  downloadedAt: string | null;
  confirmedAt: string | null;
  /** 作成者名(スタッフ名=非PII)。admin/office が複数人の控えを見分けるための表示。 */
  creatorName: string;
}

/**
 * 宛名CSV出力の第1段: 検索条件を評価して控え(バッチ)を作る。
 * attemptKey は押下ごとに client で採番(本番はHTTPのため crypto.randomUUID は使わない)。
 * 返った batchId の GET /csv へブラウザ遷移してダウンロードする(第2段)。
 */
export async function createDmBatch(filters: Record<string, string>): Promise<{
  batchId: string;
  rowCount: number;
  reused: boolean;
  /** 拒否・宛先不明の反響で自動除外した宛先数(再利用時は undefined)。 */
  excludedTerminalCount?: number;
  /** 所有者が業者(名簿・国交省の一覧)と同じ名前で自動除外した宛先数(再利用時は undefined)。 */
  excludedAgentNameCount?: number;
  /** 所有者の名前に謄本の外字(私用領域の字)があり自動除外した宛先数(再利用時は undefined)。 */
  excludedGaijiNameCount?: number;
  /** 所有者の名前が自治体・国で自動除外した宛先数(再利用時は undefined・2026-11-24)。 */
  excludedPublicNameCount?: number;
  /** 同じ所有者あての2通目として自動除外した宛先数(登録の新しい物件から送る・再利用時は undefined)。 */
  excludedSecondLetterCount?: number;
  /** 2通目として宛先が残らず、DM判断を「送付不可」にした物件数(再利用時は undefined)。 */
  demotedSecondLetterCount?: number;
  /** CSVの「配信停止URL」の頭(売却DM設定の追跡URL)があるか。false なら列は空になる。 */
  unsubscribeUrlAvailable?: boolean;
}> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      batchId: "mock-batch-1",
      rowCount: 3,
      reused: false,
      excludedTerminalCount: 0,
      unsubscribeUrlAvailable: true,
    };
  }
  return apiFetch("/api/properties/dm-batches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ filters, attemptKey: safeRandomId() }),
  });
}

/** 送付確定モーダル用: 未確定の控え一覧(非PII・50件ページング)。 */
export async function fetchUnconfirmedDmBatches(page = 1): Promise<{
  data: DmBatchSummary[];
  page: number;
  hasMore: boolean;
}> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      data: [
        {
          id: "mock-batch-1",
          createdAt: new Date().toISOString(),
          rowCount: 3,
          downloadedAt: new Date().toISOString(),
          confirmedAt: null,
          creatorName: "モック 太郎",
        },
      ],
      page: 1,
      hasMore: false,
    };
  }
  return apiFetch<{ data: DmBatchSummary[]; page: number; hasMore: boolean }>(
    `/api/properties/dm-batches?unconfirmed=1&page=${page}`,
  );
}

/** 送付確定: 投函日(YYYY-MM-DD)を入れて控えの宛先全件を送付記録にする。 */
export async function confirmDmBatch(
  batchId: string,
  sentOn: string,
): Promise<{ confirmed: number }> {
  if (USE_MOCK) {
    await mockDelay();
    return { confirmed: 3 };
  }
  return apiFetch<{ confirmed: number }>(
    `/api/properties/dm-batches/${batchId}/confirm`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sentOn }),
    },
  );
}

/** 個別の送付記録(手渡し等)を追加する。sentOn=YYYY-MM-DD(過去日可・今日以前)。 */
export async function createPropertyDmLog(
  propertyId: string,
  data: { sentOn: string; method?: "mail" | "hand_delivery" | "other"; note?: string },
): Promise<{ id: string }> {
  if (USE_MOCK) {
    await mockDelay();
    return { id: "mock-dm-log-1" };
  }
  return apiFetch<{ id: string }>(`/api/properties/${propertyId}/dm-logs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

/** 送付記録の反響(4種)を手動記録する(PR-B)。売却DM由来の行(ブリッジ)は保存直後に
 * サーバが draft の証拠から再導出する(手動 no_response で消しても証拠があれば戻る)。 */
export async function updatePropertyDmLogReaction(
  propertyId: string,
  logId: string,
  data: {
    status: "no_response" | "replied" | "refused" | "undeliverable";
    reactedAt?: string;
    /** 省略=変更なし / null=消す / 文字列=上書き(GET はマスク値を返すため往復させない)。 */
    note?: string | null;
  },
): Promise<{
  id: string;
  reactionStatus: string;
  undeliverableLinked: boolean;
  undeliverableCleared: boolean;
}> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      id: logId,
      reactionStatus: data.status,
      undeliverableLinked: false,
      undeliverableCleared: false,
    };
  }
  return apiFetch(`/api/properties/${propertyId}/dm-logs/${logId}/reaction`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

/** 送付記録の取消(記録ミスの訂正)。売却DM由来の行はサーバが 409 で拒否する。 */
export async function deletePropertyDmLog(
  propertyId: string,
  logId: string,
): Promise<{ deleted: boolean }> {
  if (USE_MOCK) {
    await mockDelay();
    return { deleted: true };
  }
  return apiFetch<{ deleted: boolean }>(
    `/api/properties/${propertyId}/dm-logs/${logId}`,
    { method: "DELETE" },
  );
}

// ---------- 謄本取得の事前確認(preflight・発注者要望 2026-08-08) ----------

import type { RegistryTarget } from "@/lib/registry-fetch/registry-target";

export interface RegistryPreflightFlags {
  propertyId: string;
  /** 登記状況が「取得済」か。 */
  registryObtained: boolean;
  /** 謄本PDF(未削除)が既に添付されているか。 */
  hasRegistryAttachment: boolean;
  /** 所有者が1名以上リンク済みか。 */
  hasOwners: boolean;
  /**
   * ⚠「何を取りに行くか(土地/建物)」。**参考情報ではなく買う対象そのもの**なので、
   * 上の3つとは扱いが違う。これが読めないうちは実行させない(fail closed)。
   */
  target: RegistryTarget;
  /**
   * ⚠画面が見せた内容の指紋(digest)。一括の作成時に「この内容で承認した」と
   * 伝えるために持ち回る。地番そのものではない。
   */
  fingerprintHash: string;
}

/**
 * 謄本取得(単発・所在検索・一括)の前に「取得済み/添付あり/所有者あり」を確認する。
 * 3つの入口が同じサーバ判定を表示する(警告のみ・取得はブロックしない)。
 */
export async function fetchRegistryPreflight(
  propertyIds: string[],
  /** 取る土地・建物(足した行の id・物件1件のときだけ)。分類をその行で出す。 */
  targetParcelId?: string | null,
): Promise<{
  data: RegistryPreflightFlags[];
  excluded: number;
  /** ログイン画面のサーバ実効URL(A案・env上書きに追従)。旧応答は未返却=undefined。 */
  registryLoginUrl?: string;
}> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      data: propertyIds.map((propertyId) => ({
        propertyId,
        registryObtained: false,
        hasRegistryAttachment: false,
        hasOwners: false,
        target: { kind: "none" as const, mismatchWarning: null },
        fingerprintHash: "",
      })),
      excluded: 0,
    };
  }
  return apiFetch<{
    data: RegistryPreflightFlags[];
    excluded: number;
    registryLoginUrl?: string;
  }>(
    "/api/registry-fetch/preflight",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyIds, ...(targetParcelId ? { targetParcelId } : {}) }),
    },
  );
}

// ---------- 謄本の有料取得「今月の利用額」(2026-10-29 月の上限=5万円) ----------

import type { RegistryMonthlyUsage } from "@/lib/registry-fetch/monthly-cap";

/** ⚠表示の目安。本物の判定はサーバーが課金の直前に行う。 */
export async function fetchRegistryMonthlyUsage(): Promise<RegistryMonthlyUsage> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      capYen: 50_000,
      spentYen: 0,
      pendingYen: 0,
      usedYen: 0,
      prices: { owner: 140, all: 335 },
      resetsAt: new Date().toISOString(),
    };
  }
  return apiFetch<RegistryMonthlyUsage>("/api/registry-fetch/monthly-usage");
}

// ---------- 編集中の鍵(第1段の窓口5本・仕様 4章) ----------
//
// ⚠この節の窓口は USE_MOCK を見ない(サーバ側5本は本番に既に live)。
//   すべて editLockHeaders() 経由でヘッダを組み立てる(合言葉+鍵の世代)。

/** 取得。423(他の人が持っている)は**エラーにせず**裸の応答をそのまま返す。 */
export async function acquireEditLockApi(
  resourceType: "property" | "owner",
  resourceId: string,
): Promise<AcquireResponse> {
  const res = await fetch("/api/edit-locks/acquire", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...editLockHeaders() },
    body: JSON.stringify({ resourceType, resourceId }),
  });
  if (res.status === 423) return (await res.json()) as AcquireResponse;
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as AcquireResponse;
}

/** 合図。404(資源が消えた)は `{notFound:true}` に畳んで返す(仕様 6.2・N5)。 */
export async function heartbeatEditLockApi(
  resourceType: "property" | "owner",
  resourceId: string,
  active: boolean,
): Promise<HeartbeatResponse> {
  const res = await fetch("/api/edit-locks/heartbeat", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...editLockHeaders() },
    body: JSON.stringify({ resourceType, resourceId, active }),
  });
  if (res.status === 404) return { notFound: true };
  if (!res.ok) throw await toApiError(res);
  return (await res.json()) as HeartbeatResponse;
}

/** 解除。常に 200 が返る契約なので、失敗しても画面は進める。 */
export async function releaseEditLockApi(
  resourceType: "property" | "owner",
  resourceId: string,
  lockId: string,
): Promise<void> {
  await fetch("/api/edit-locks/release", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...editLockHeaders() },
    body: JSON.stringify({ resourceType, resourceId, lockId }),
  }).catch(() => {});
}

/** 管理者の強制解除。409 `EDIT_LOCK_CHANGED` は封筒のエラーとして投げる。 */
export async function forceReleaseEditLockApi(
  resourceType: "property" | "owner",
  resourceId: string,
  lockId: string,
): Promise<void> {
  await apiFetch<{ ok: true }>("/api/edit-locks/force-release", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...editLockHeaders() },
    body: JSON.stringify({ resourceType, resourceId, lockId }),
  });
}

export interface EditLockStatusRow {
  resourceType: "property" | "owner";
  resourceId: string;
  state: "mine" | "held_by_self_other_screen" | "held_by_other" | "free";
  since?: string;
  holderName?: string;
  /** 管理者にだけ返る(強制解除に要る)。 */
  lockId?: string;
}

/** 状態の一覧。⚠窓口は1回50件まで(仕様 4.5)なので呼び出し側で分割する。 */
export async function fetchEditLockStatus(
  resources: { resourceType: "property" | "owner"; resourceId: string }[],
): Promise<EditLockStatusRow[]> {
  if (resources.length === 0) return [];
  const { locks } = await apiFetch<{ locks: EditLockStatusRow[] }>("/api/edit-locks/status", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...editLockHeaders() },
    body: JSON.stringify({ resources }),
  });
  return locks;
}

/** 画面を閉じるときの解除(beacon)。⚠ヘッダを付けられないので合言葉は本文に入れる(窓口が対応済)。 */
export function releaseEditLockByBeacon(
  resourceType: "property" | "owner",
  resourceId: string,
  lockId: string,
): void {
  try {
    const body = JSON.stringify({ resourceType, resourceId, lockId, screenToken: getScreenToken() });
    navigator.sendBeacon("/api/edit-locks/release", new Blob([body], { type: "text/plain" }));
  } catch {
    /* 閉じる処理は最善努力。失敗しても5分で期限切れになる */
  }
}

// ---------- 添付済み謄本からの所有者反映 ----------

export interface RegistryOwnerCandidate {
  name: string;
  address: string | null;
  share: string | null;
}

export interface RegistryOwnerPreview {
  alreadyHasOwners: boolean;
  /** ⚠生ファイル名は含めない(氏名や住所を含みうる)。label は固定の呼び名。 */
  attachment: { id: string; label: string; createdAt: string };
  owners: RegistryOwnerCandidate[];
}

/** 下見: 添付済みの所有者事項から、登録される予定の所有者を取得する(保存しない)。 */
export async function fetchRegistryOwnerPreview(
  propertyId: string,
): Promise<RegistryOwnerPreview> {
  if (USE_MOCK) {
    await mockDelay();
    return {
      alreadyHasOwners: false,
      attachment: {
        id: "mock",
        label: "謄本(所有者事項)_2026-09-15.pdf",
        createdAt: new Date().toISOString(),
      },
      owners: [
        { name: "山田太郎", address: "東京都渋谷区神宮前三丁目12番3号", share: null },
      ],
    };
  }
  return apiFetch<RegistryOwnerPreview>(
    `/api/properties/${propertyId}/registry-owners`,
  );
}

/** 反映の結果(取込処理の応答のうち画面が使う分)。 */
export interface RegistryOwnerApplyResult {
  /** 既存の所有者を使い回した数 */
  ownersMatched: number;
  /** 新しく作った数 */
  ownersCreated: number;
  /** 物件に紐づけた数(⚠同じ人が謄本に2回載っていれば1人にまとまる=行数と違いうる) */
  ownersLinked: number;
}

/** 反映: 添付済みの所有者事項から所有者を登録する。 */
export async function applyRegistryOwners(
  propertyId: string,
  /** 下見で見せた添付のID。別の謄本が追加されていたらサーバーが拒否する。 */
  attachmentId: string,
): Promise<RegistryOwnerApplyResult> {
  if (USE_MOCK) {
    await mockDelay();
    return { ownersMatched: 0, ownersCreated: 1, ownersLinked: 1 };
  }
  return apiFetch<RegistryOwnerApplyResult>(
    `/api/properties/${propertyId}/registry-owners`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attachmentId }),
    },
  );
}

// ---------- 添付済み謄本からの所有者反映（まとめて） ----------

export interface RegistryOwnerApplyTarget {
  /** 所有者が空で、所有者事項の謄本がある物件の件数 */
  targetCount: number;
  /** 今回処理する件数の既定 */
  defaultLimit: number;
  /** 一度に流せる上限 */
  maxLimit: number;
  /** ほかの取込を処理中か（処理中は実行できない） */
  busy: boolean;
}

/** まとめて反映の対象件数を取得する（保存しない）。 */
export async function fetchRegistryOwnerApplyTarget(): Promise<RegistryOwnerApplyTarget> {
  if (USE_MOCK) {
    await mockDelay();
    return { targetCount: 1821, defaultLimit: 100, maxLimit: 5000, busy: false };
  }
  return apiFetch<RegistryOwnerApplyTarget>("/api/import/registry-owner-apply");
}

export interface RegistryOwnerApplyStartResult {
  /** 作られた取込ジョブ。対象が0件なら null */
  jobId: string | null;
  totalRows: number;
}

/** まとめて反映を始める（裏で1件ずつ処理される）。 */
export async function startRegistryOwnerApply(
  limit: number,
): Promise<RegistryOwnerApplyStartResult> {
  if (USE_MOCK) {
    await mockDelay();
    return { jobId: "mock-job", totalRows: limit };
  }
  return apiFetch<RegistryOwnerApplyStartResult>("/api/import/registry-owner-apply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ limit }),
  });
}

// ============================================================
// 業者からの反響の受付(受付の窓)— 設計 docs/superpowers/specs/2026-09-28-agent-inquiry-desk-design.md
// ============================================================
export type AdMediumKey = "own_site" | "athome" | "suumo" | "homes" | "other_portal" | "flyer";
export type AdValueKey = "ok" | "ng" | "ask";
export type InquiryKindKey = "viewing" | "ad_permission" | "material_request";
export type InquiryStatusKey = "open" | "in_progress" | "done";
export type InquiryChannelKey = "phone" | "email" | "fax";
export type ViewingTypeKey = "guided" | "preview";

/** 受付の窓に出してよい物件の形(API の許可リストと同じ)。 */
export interface DeskProperty {
  id: string;
  name: string;
  roomNo: string | null;
  town: string;
  propertyType: string;
  adPermissions: Partial<Record<AdMediumKey, AdValueKey>>;
  /**
   * キーボックスの設置場所・解除番号(2026-11-26 発注者=全員に見せる)。API は必ず返す(null=未入力)。
   * 省略できる形にしてあるのは、画面の部品が古い形の値(テストの物件など)でも動くようにするため。
   */
  keyBoxLocation?: string | null;
  keyBoxCode?: string | null;
}
export interface AgentHit {
  id: string;
  companyName: string;
  branchName: string | null;
  phone: string;
  lastContact: { name: string | null; mobile: string | null; email: string | null } | null;
  matchedBy: "phone" | "mobile" | "text";
}
export interface ViewingView {
  id: string;
  scheduledAt: string | null;
  viewingType: ViewingTypeKey;
  canceledAt: string | null;
  resultNote: string | null;
  version: number;
  attendant: { id: string; name: string } | null;
}
export interface InquiryView {
  id: string;
  kind: InquiryKindKey;
  status: InquiryStatusKey;
  channel: InquiryChannelKey;
  receivedAt: string;
  version: number;
  contactName: string | null;
  contactMobile: string | null;
  contactEmail: string | null;
  note: string | null;
  assignee: { id: string; name: string } | null;
  /** 名簿に入れずに受け付けた反響は null で、agentNameText に名前がある(2026-11-25)。 */
  agent: { id: string; companyName: string; branchName: string | null; phone: string } | null;
  agentNameText?: string | null;
  viewings: ViewingView[];
  property: DeskProperty;
}
export interface UpcomingViewing {
  id: string;
  scheduledAt: string;
  viewingType: ViewingTypeKey;
  version: number;
  attendant: { id: string; name: string } | null;
  inquiry: {
    id: string;
    contactName: string | null;
    agent: { companyName: string; branchName: string | null } | null;
    agentNameText?: string | null;
    property: DeskProperty;
  };
}
export interface InquiryCounts {
  open: number;
  upcomingViewings: number;
  /** ホームの重要指標の内訳(2026-11-10)。未対応の反響の種類別。 */
  openByKind?: Partial<Record<InquiryKindKey, number>>;
  viewingsToday?: number;
  viewingsTomorrow?: number;
}
export interface DeskAgentInput {
  companyName: string;
  phone: string;
  companyKana?: string | null;
  branchName?: string | null;
  licenseNo?: string | null;
  fax?: string | null;
  email?: string | null;
  address?: string | null;
  note?: string | null;
  /** 押し直しの鍵(二重登録を防ぐ)。 */
  clientToken?: string;
}
export interface AgentInquiryCreateBody {
  propertyId: string;
  /** 名簿の業者か、名簿に入れずに受け付ける業者の名前(agentNameText)のどちらか1つ(2026-11-25)。 */
  agentId?: string | null;
  agentNameText?: string | null;
  kind: InquiryKindKey;
  channel: InquiryChannelKey;
  contactName?: string | null;
  contactMobile?: string | null;
  contactEmail?: string | null;
  note?: string | null;
  viewing?: { viewingType: ViewingTypeKey; scheduledAt?: string | null; attendantId?: string | null };
  /** 押し直しの鍵(二重登録を防ぐ)。 */
  clientToken?: string;
}

const deskJsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** 国交省の一覧から来た業者の候補(名簿に無い会社)。選ぶと名簿へ写す。 */
export interface RegistryHit {
  id: string;
  companyName: string;
  phone: string;
  licenseLabel: string;
}
/** 業者を探す。registry=true(受付の窓)のときだけ、名簿に無い会社を国交省の一覧からも返す。 */
export async function searchDeskAgents(q: string, opts: { registry?: boolean } = {}) {
  if (USE_MOCK) {
    await mockDelay();
    return { agents: [] as AgentHit[], registry: [] as RegistryHit[] };
  }
  const qs = `q=${encodeURIComponent(q)}${opts.registry ? "&registry=1" : ""}`;
  return apiFetch<{ agents: AgentHit[]; registry?: RegistryHit[] }>(`/api/agents?${qs}`);
}
/** 国交省の一覧の会社を名簿へ写す(名簿にあればそれを返す)。 */
export async function adoptRegistryAgent(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { agent: { id: "mock-agent", companyName: "", branchName: null, phone: "", lastContact: null, matchedBy: "text" } as AgentHit, created: true };
  }
  return apiFetch<{ agent: AgentHit; created: boolean }>(`/api/agent-registry/${encodeURIComponent(id)}/adopt`, deskJsonInit("POST", {}));
}
export async function createDeskAgent(body: DeskAgentInput) {
  if (USE_MOCK) {
    await mockDelay();
    return { id: "mock-agent" };
  }
  return apiFetch<{ id: string }>("/api/agents", deskJsonInit("POST", body));
}
export async function searchDeskProperties(q: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { properties: [] as DeskProperty[] };
  }
  return apiFetch<{ properties: DeskProperty[] }>(`/api/agent-inquiries/property-search?q=${encodeURIComponent(q)}`);
}
export async function createAgentInquiry(body: AgentInquiryCreateBody) {
  if (USE_MOCK) {
    await mockDelay();
    return { id: "mock-inquiry" };
  }
  return apiFetch<{ id: string }>("/api/agent-inquiries", deskJsonInit("POST", body));
}
export async function fetchAgentInquiries(p: { status?: string; assignee?: string; cursor?: string; days?: number }) {
  if (USE_MOCK) {
    await mockDelay();
    return { items: [] as InquiryView[], nextCursor: null as string | null };
  }
  const sp = new URLSearchParams();
  if (p.status) sp.set("status", p.status);
  if (p.assignee) sp.set("assignee", p.assignee);
  if (p.days) sp.set("days", String(p.days));
  if (p.cursor) sp.set("cursor", p.cursor);
  const qs = sp.toString();
  return apiFetch<{ items: InquiryView[]; nextCursor: string | null }>(`/api/agent-inquiries${qs ? `?${qs}` : ""}`);
}
export async function fetchAgentInquiry(id: string) {
  if (USE_MOCK) {
    await mockDelay();
    throw new Error("モックでは反響の詳細を読めません");
  }
  return apiFetch<{ inquiry: InquiryView; canOpenProperty: boolean }>(`/api/agent-inquiries/${id}`);
}
export async function updateAgentInquiry(
  id: string,
  /** agentId=名簿に入れずに受け付けた反響を名簿の業者に付け替える(2026-11-25)。 */
  body: { version: number; status?: string; assigneeId?: string | null; note?: string | null; agentId?: string },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { version: body.version + 1 };
  }
  return apiFetch<{ version: number }>(`/api/agent-inquiries/${id}`, deskJsonInit("PATCH", body));
}
/** 資料請求への資料送付(2026-10-18)。送ってよい添付と最初の文面。 */
export interface MaterialCandidateFile {
  id: string;
  fileName: string;
  fileSize: number;
  type: string;
  createdAt: string;
  warning: string | null;
}
export interface MaterialCandidates {
  mailConfigured: boolean;
  to: string;
  subject: string;
  body: string;
  files: MaterialCandidateFile[];
  maxTotalBytes: number;
  maxFiles: number;
}
export interface MaterialSendView {
  id: string;
  createdAt: string;
  result: "sending" | "sent" | "failed";
  state: "送信中" | "結果不明" | "送信済み" | "送れなかった";
  sentBy: { name: string };
  toAddress: string;
  subject: string;
  body: string;
  attachments: { attachmentId: string; fileName: string; fileSize: number; type: string }[];
  totalSize: number;
  errorCode: string | null;
}
export async function fetchMaterialCandidates(inquiryId: string) {
  if (USE_MOCK) {
    await mockDelay();
    throw new Error("モックでは資料を送れません");
  }
  return apiFetch<MaterialCandidates>(`/api/agent-inquiries/${inquiryId}/material-candidates`);
}
export async function fetchMaterialSends(inquiryId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { items: [] as MaterialSendView[], needsApply: false };
  }
  return apiFetch<{ items: MaterialSendView[]; needsApply: boolean }>(`/api/agent-inquiries/${inquiryId}/material-sends`);
}
/** 送れたのに反響へ反映できていない記録を反映し直す(書ける人だけ)。 */
export async function applyMaterialSends(inquiryId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return { applied: false };
  }
  return apiFetch<{ applied: boolean }>(`/api/agent-inquiries/${inquiryId}/material-sends/apply`, { method: "POST" });
}
export async function sendMaterial(
  inquiryId: string,
  body: { to: string; subject: string; body: string; attachmentIds: string[]; clientToken: string },
) {
  if (USE_MOCK) {
    await mockDelay();
    throw new Error("モックでは資料を送れません");
  }
  return apiFetch<{ id: string; result: string; state?: string; version?: number; replayed?: boolean; statusUpdated?: boolean }>(
    `/api/agent-inquiries/${inquiryId}/material-sends`,
    deskJsonInit("POST", body),
  );
}
export async function addAgentViewing(
  inquiryId: string,
  body: { viewingType: ViewingTypeKey; scheduledAt?: string | null; attendantId?: string | null },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { id: "mock-viewing" };
  }
  return apiFetch<{ id: string }>(`/api/agent-inquiries/${inquiryId}/viewings`, deskJsonInit("POST", body));
}
export async function updateAgentViewing(
  inquiryId: string,
  viewingId: string,
  body: {
    version: number;
    scheduledAt?: string | null;
    viewingType?: ViewingTypeKey;
    attendantId?: string | null;
    resultNote?: string | null;
    canceled?: boolean;
  },
) {
  if (USE_MOCK) {
    await mockDelay();
    return { ok: true as const, version: body.version + 1 };
  }
  return apiFetch<{ ok: true; version: number }>(
    `/api/agent-inquiries/${inquiryId}/viewings/${viewingId}`,
    deskJsonInit("PATCH", body),
  );
}
export async function fetchAgentInquiryCounts() {
  if (USE_MOCK) {
    await mockDelay();
    return { open: 0, upcomingViewings: 0 };
  }
  return apiFetch<InquiryCounts>("/api/agent-inquiries/counts");
}
export async function fetchUpcomingViewings() {
  if (USE_MOCK) {
    await mockDelay();
    return { viewings: [] as UpcomingViewing[] };
  }
  return apiFetch<{ viewings: UpcomingViewing[] }>("/api/agent-inquiries/upcoming");
}

// ---- 業者からの反響の受付: メイン画面側(設計 §2.3) ----
export interface PropertyInquiryCounts {
  total: number;
  guided: number;
  preview: number;
  materialRequest: number;
  adPermission: number;
}
export interface PropertyTimelineEntry {
  key: string;
  at: string;
  inquiryId: string;
  kind: InquiryKindKey;
  viewingType: ViewingTypeKey | null;
  agentName: string;
  contactName: string | null;
  attendantName: string | null;
  resultNote: string | null;
  canceled: boolean;
  unscheduled: boolean;
}
export interface PropertyAgentInquiries {
  counts: PropertyInquiryCounts;
  timeline: PropertyTimelineEntry[];
  adPermissions: Partial<Record<AdMediumKey, AdValueKey>>;
}
/** 広告の可否の変更1件。from=画面に出ていた値(null=未設定)。今の値と違えば 409。 */
export interface AdPermissionChange {
  medium: AdMediumKey;
  value: AdValueKey | null;
  from: AdValueKey | null;
}
export interface AgentDirectoryRow {
  id: string;
  companyName: string;
  branchName: string | null;
  phone: string;
  isArchived: boolean;
  inquiryCount: number;
  lastReceivedAt: string | null;
}
export interface AgentDetail {
  id: string;
  companyName: string;
  companyKana: string | null;
  branchName: string | null;
  licenseNo: string | null;
  phone: string;
  fax: string | null;
  email: string | null;
  address: string | null;
  note: string | null;
  isArchived: boolean;
  version: number;
}
export interface AgentHistoryItem {
  id: string;
  kind: InquiryKindKey;
  status: InquiryStatusKey;
  receivedAt: string;
  contactName: string | null;
  property: DeskProperty;
}

const EMPTY_PROPERTY_INQUIRIES: PropertyAgentInquiries = {
  counts: { total: 0, guided: 0, preview: 0, materialRequest: 0, adPermission: 0 },
  timeline: [],
  adPermissions: {},
};

export async function fetchPropertyAgentInquiries(propertyId: string) {
  if (USE_MOCK) {
    await mockDelay();
    return EMPTY_PROPERTY_INQUIRIES;
  }
  return apiFetch<PropertyAgentInquiries>(`/api/properties/${propertyId}/agent-inquiries`);
}
export async function putPropertyAdPermission(propertyId: string, change: AdPermissionChange) {
  if (USE_MOCK) {
    await mockDelay();
    return { adPermissions: (change.value ? { [change.medium]: change.value } : {}) as PropertyAgentInquiries["adPermissions"] };
  }
  return apiFetch<{ adPermissions: PropertyAgentInquiries["adPermissions"] }>(
    `/api/properties/${propertyId}/ad-permissions`,
    deskJsonInit("PUT", { items: [change] }),
  );
}
export async function fetchAgentDirectory(p: { archived?: boolean; cursor?: string }) {
  if (USE_MOCK) {
    await mockDelay();
    return { agents: [] as AgentDirectoryRow[], nextCursor: null as string | null, canWrite: true };
  }
  const sp = new URLSearchParams({ list: "1" });
  if (p.archived) sp.set("archived", "1");
  if (p.cursor) sp.set("cursor", p.cursor);
  return apiFetch<{ agents: AgentDirectoryRow[]; nextCursor: string | null; canWrite: boolean }>(`/api/agents?${sp.toString()}`);
}
export async function fetchAgentDetail(id: string, cursor?: string) {
  if (USE_MOCK) {
    await mockDelay();
    throw new Error("モックでは業者の詳細を読めません");
  }
  return apiFetch<{ agent: AgentDetail; inquiries: AgentHistoryItem[]; nextCursor: string | null; canWrite: boolean }>(
    `/api/agents/${id}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
  );
}
export async function updateAgent(
  id: string,
  // 商号・代表電話は null にできない(API が 422 を返す)=型で先に止める。
  body: { version: number; isArchived?: boolean; companyName?: string; phone?: string } & Partial<
    Record<Exclude<keyof DeskAgentInput, "companyName" | "phone" | "clientToken">, string | null>
  >,
) {
  if (USE_MOCK) {
    await mockDelay();
    return { version: body.version + 1 };
  }
  return apiFetch<{ version: number }>(`/api/agents/${id}`, deskJsonInit("PATCH", body));
}

// ============================================================
// 査定報告書の受け取り箱(2026-10-10)
// ============================================================

export interface ReportInboxCandidate {
  propertyId: string;
  address: string;
  buildingName: string | null;
  roomNo: string | null;
  propertyType: string;
  match: "name_room" | "name" | "address_room" | "address";
}

export interface ReportInboxItem {
  id: string;
  fileName: string;
  fileSize: number;
  /** 書類の受け取り箱(2026-10-24): PDF 以外も受ける。種類・段階・確からしさは自動判別の結果(null=その他)。 */
  mimeType: string;
  docKind: string | null;
  docStage: string | null;
  docConfidence: string | null;
  /** 添付は済んだが受け取り箱側のファイルを消せずに「削除中」で残っている(「削除」で片付ける)。 */
  attachedAlready?: boolean;
  originalSize: number | null;
  source: "sre" | "unknown";
  /** pending=未処理 / discarding=削除が途中で止まった / uploading=取り込みが途中で止まった(どちらも「削除」を押す) */
  status: "pending" | "discarding" | "uploading";
  buildingName: string | null;
  roomNo: string | null;
  address: string | null;
  createdAt: string;
  uploaderName: string | null;
  candidates: ReportInboxCandidate[];
}

export interface ReportInboxSearchRow {
  id: string;
  address: string;
  buildingName: string | null;
  roomNo: string | null;
  propertyType: string;
}

export interface ReportInboxPage {
  data: ReportInboxItem[];
  total: number;
  page: number;
  pageSize: number;
}

export async function fetchReportInbox(page = 1): Promise<ReportInboxPage> {
  return apiFetch<ReportInboxPage>(`/api/report-inbox?page=${page}`);
}

/** 「ファイルを入れる」: 表(CSV・Excel)の行き先(保存しない)。中身は readFileForImport で読んだもの。 */
export async function detectDropSheet(entry: {
  fileName: string;
  csvText?: string;
  xlsxBase64?: string;
}): Promise<{ target: DropTarget }> {
  return apiFetch("/api/import/detect", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(entry),
  });
}

/** 「ファイルを入れる」: PDF の行き先(保存しない)。 */
export async function detectDropPdf(file: File): Promise<{ target: DropTarget }> {
  const fd = new FormData();
  fd.append("file", file);
  return apiFetch("/api/import/detect", { method: "POST", body: fd });
}

export async function uploadReportToInbox(file: File): Promise<{ id: string; compressed: boolean }> {
  const fd = new FormData();
  fd.append("file", file);
  return apiFetch("/api/report-inbox", { method: "POST", body: fd });
}

/** `docKind` を渡すと、その種類で添付する(人が選び直したとき)。渡さなければ受け取ったときの判別。 */
export async function attachReportInboxItem(
  id: string,
  propertyId: string,
  docKind?: string | null,
): Promise<{ attachmentId: string }> {
  return apiFetch(`/api/report-inbox/${id}/attach`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(docKind === undefined ? { propertyId } : { propertyId, docKind }),
  });
}

export async function deleteReportInboxItem(id: string): Promise<void> {
  await apiFetch(`/api/report-inbox/${id}`, { method: "DELETE" });
}

export async function searchPropertiesForReportInbox(q: string): Promise<ReportInboxSearchRow[]> {
  const json = await apiFetch<{ data: ReportInboxSearchRow[] }>(
    `/api/report-inbox/search?q=${encodeURIComponent(q)}`,
  );
  return json.data;
}

// ---------- Google ドライブ連携(管理者・第2段 2a・2026-10-24) ----------

export interface DriveConnectionStatus {
  connected: boolean;
  accountEmail: string | null;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  consecutiveFailures: number;
  clientConfigured: boolean;
  cryptoConfigured: boolean;
  redirectUri: string | null;
  linkedFolderCount: number;
}

export interface DrivePropertyCandidate {
  propertyId: string;
  reason: "name_room" | "name" | "address";
  buildingName: string | null;
  roomNo: string | null;
  address: string;
  linkedFolderId: string | null;
}

export interface DriveFolderRow {
  id: string;
  name: string;
  ownedByMe: boolean;
  ownerEmail: string | null;
  linkedProperty: { id: string; buildingName: string | null; roomNo: string | null; address: string } | null;
  candidates: DrivePropertyCandidate[];
}

export interface DriveFolderLink {
  id: string;
  propertyId: string;
  folderId: string;
  folderName: string;
  folderPath: string;
  webViewLink: string | null;
  createdAt: string;
  /** null=見回りが自動で紐づけたもの(2026-11-21〜)。 */
  linkedById: string | null;
  property: { buildingName: string | null; roomNo: string | null; address: string };
}

export async function getDriveStatus(): Promise<DriveConnectionStatus> {
  return (await apiFetch<{ data: DriveConnectionStatus }>("/api/admin/drive")).data;
}

export async function disconnectDrive(): Promise<DriveConnectionStatus> {
  return (await apiFetch<{ data: DriveConnectionStatus }>("/api/admin/drive", { method: "DELETE" })).data;
}

export async function listDriveFolders(args: { parent: string; q?: string; pageToken?: string }): Promise<{
  data: DriveFolderRow[];
  path: string;
  /** 開いたフォルダの名前(マイドライブ直下・共有アイテムのときは null)。 */
  folderName: string | null;
  /** 開いたフォルダそのものの行(フォルダの中を開いたときだけ)。 */
  self: DriveFolderRow | null;
  nextPageToken: string | null;
}> {
  const sp = new URLSearchParams({ parent: args.parent });
  if (args.q) sp.set("q", args.q);
  if (args.pageToken) sp.set("pageToken", args.pageToken);
  return apiFetch(`/api/admin/drive/folders?${sp.toString()}`);
}

export async function listDriveLinks(): Promise<DriveFolderLink[]> {
  return (await apiFetch<{ data: DriveFolderLink[] }>("/api/admin/drive/links")).data;
}

export async function createDriveLink(propertyId: string, folderId: string): Promise<DriveFolderLink> {
  return (
    await apiFetch<{ data: DriveFolderLink }>("/api/admin/drive/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ propertyId, folderId }),
    })
  ).data;
}

export async function deleteDriveLink(id: string): Promise<void> {
  await apiFetch(`/api/admin/drive/links/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ---------- 謄本の名義の確認(2026-11-08) ----------

export interface RegistryOwnerReviewList {
  /** diffKind=違いの種類の文言(種類を残す前に比べた行は null) */
  data: Array<{ propertyId: string; address: string; dmStatus: string; checkedAt: string; diffKind: string | null }>;
  total: number;
  offset: number;
  pageSize: number;
  sort: RegistryOwnerReviewSort;
  canRun: boolean;
  /** まだ比べていない件数(管理者だけ・それ以外は null) */
  pending: number | null;
  runMax: number;
  canKeep: boolean;
  /** DM を「送付可」に戻せるか(物件を編集できる人) */
  canRestoreDm: boolean;
  canReplace: boolean;
}

/** kind=違いの種類の順 / default=今までの順 */
export type RegistryOwnerReviewSort = "kind" | "default";

export function fetchRegistryOwnerReviewList(
  offset = 0,
  sort: RegistryOwnerReviewSort = "kind",
): Promise<RegistryOwnerReviewList> {
  return apiFetch(`/api/registry-owner-checks?offset=${offset}&sort=${sort}`);
}

export interface RegistryOwnerCheckRunResult {
  processed: number;
  counts: Record<string, number>;
  failed: number;
  remaining: number;
}

export function runRegistryOwnerCheckBatch(limit: number): Promise<RegistryOwnerCheckRunResult> {
  return apiFetch(`/api/registry-owner-checks/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ limit }),
  });
}

export interface RegistryOwnerReviewDetail {
  propertyId: string;
  address: string;
  dmStatus: string;
  check: { result: string; stale: boolean; decision: string | null; checkedAt: string; attachmentId: string | null } | null;
  attachment: { id: string; label: string };
  systemOwners: Array<{
    ownerId: string;
    name: string;
    address: string | null;
    isPrimary: boolean;
    willBeRemoved: boolean;
    hasNote: boolean;
  }>;
  registryOwners: Array<{ name: string; address: string | null; share: string | null; willBeAdded: boolean }>;
  plan: { linkedOwnerIds: string[]; removeOwnerIds: string[]; addCount: number };
  readable: boolean;
}

export function fetchRegistryOwnerReviewDetail(propertyId: string): Promise<RegistryOwnerReviewDetail> {
  return apiFetch(`/api/registry-owner-checks/${encodeURIComponent(propertyId)}`);
}

export function keepRegistryOwnerCheck(
  propertyId: string,
  body: { attachmentId: string; restoreDm: boolean },
): Promise<{ dmRestored: boolean; dmAgentNoSend?: boolean }> {
  return apiFetch(`/api/registry-owner-checks/${encodeURIComponent(propertyId)}/keep`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function replaceRegistryOwnerCheck(
  propertyId: string,
  body: { attachmentId: string; linkedOwnerIds: string[]; removeOwnerIds: string[]; restoreDm: boolean },
): Promise<{ removed: number; added: number; dmRestored: boolean; dmAgentNoSend?: boolean; resultAfter: string | null }> {
  return apiFetch(`/api/registry-owner-checks/${encodeURIComponent(propertyId)}/replace`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ---------- API トークン(設定 > API トークン・2026-12-25) ----------

export interface ApiTokenData {
  id: string;
  name: string;
  /** 見分けるための頭の数文字(例: pmt_AbCd)。これだけでは使えない。 */
  tokenPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function fetchApiTokens(): Promise<ApiTokenData[]> {
  const r = await apiFetch<{ data: ApiTokenData[] }>("/api/me/api-tokens", { cache: "no-store" });
  return r.data;
}

/** 発行する(今のパスワードが要る)。value は**この応答の1回だけ**(二度と取れない)。 */
export async function createApiToken(
  name: string,
  currentPassword: string,
): Promise<{ token: ApiTokenData; value: string }> {
  const r = await apiFetch<{ data: { token: ApiTokenData; value: string } }>("/api/me/api-tokens", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, currentPassword }),
  });
  return r.data;
}

export async function renameApiToken(id: string, name: string): Promise<ApiTokenData> {
  const r = await apiFetch<{ data: ApiTokenData }>(`/api/me/api-tokens/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return r.data;
}

/** 作り直す(今のパスワードが要る・前の値はすぐ使えなくなる)。value は**この応答の1回だけ**。 */
export async function regenerateApiToken(
  id: string,
  currentPassword: string,
): Promise<{ token: ApiTokenData; value: string }> {
  const r = await apiFetch<{ data: { token: ApiTokenData; value: string } }>(`/api/me/api-tokens/${id}/regenerate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ currentPassword }),
  });
  return r.data;
}

export async function revokeApiToken(id: string): Promise<ApiTokenData> {
  const r = await apiFetch<{ data: ApiTokenData }>(`/api/me/api-tokens/${id}`, { method: "DELETE" });
  return r.data;
}
