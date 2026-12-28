import type { PropertyDealSummary } from "@/lib/property-business-type";
import type { DealListItem, DealPartyView, DealView } from "./view";
import type { DealSettingsView } from "./settings";
import type { BankAccount } from "./schemas";
import type { PropertyKindDef } from "./constants";
import type { DealCalc } from "./calc/deal-calc";
import type { FundingPlanCalc } from "./calc/funding-plan";
import type { FundingInputs } from "./funding-schema";
import type { DealImageKind } from "./branding";
import type { BusinessInputs } from "./business-schema";
import type { BusinessPlanCalc } from "./calc/business-plan";
import type { BusinessSectionKey } from "./business-sections";
import type { RegistryRightsResultView } from "./registry-rights";
import type { CrosscheckResult } from "./crosscheck";
import type { ScheduleItemView } from "./schedule-sync";
import type { DocLinksResponse, DocProgress } from "./doc-links/staff-store";
import type { RequestDraftCopyView, RequestDraftResponse } from "./request-drafts/store";
import type { FormDef } from "@/lib/deals/documents/forms/types";
import type { DealParcelOption } from "./target-parcels";

/** 取引の画面から API を呼ぶ。失敗はサーバーの文言とコードを持った DealApiError にする。 */
export class DealApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/**
 * 処理の前で落ちた失敗(本文が JSON でない 5xx・つながらない)の文(2026-12-09 発注者)。
 * 本番の入れ替え(再起動)の数秒に当たると、こうなる(12/9 は反映中に取引の書類が「通信に失敗しました」とだけ出た)。
 */
export const SERVER_BUSY_MESSAGE = "サーバーの更新中かもしれません。少し待ってからもう一度お試しください。";
/** 読み込み(GET)だけ、処理の前で落ちた失敗をこの間隔でやり直す(3回まで)。 */
export const GET_RETRY_DELAYS_MS = [500, 1000, 2000] as const;
/** 待ち方(テストで差し替える)。 */
export const retryTiming = { sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };

/**
 * 発行・保存などの書き込みは自動でやり直さない: 書類の発行は送るたびに新しい版を作るので、
 * 処理が済んでいたのに応答だけ届かなかった場合に二重に発行してしまう(中継の 502/504 は区別できない)。
 */
async function call<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const form = init?.body instanceof FormData;
  const method = init?.method ?? "GET";
  for (let attempt = 0; ; attempt++) {
    const canRetry = method === "GET" && attempt < GET_RETRY_DELAYS_MS.length;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        // FormData はブラウザに区切り付きの Content-Type を付けさせる。
        headers: init?.body !== undefined && !form ? { "Content-Type": "application/json" } : undefined,
        body: init?.body === undefined ? undefined : form ? (init.body as FormData) : JSON.stringify(init.body),
      });
    } catch {
      // つながらない(fetch が投げる)。
      if (canRetry) { await retryTiming.sleep(GET_RETRY_DELAYS_MS[attempt]); continue; }
      throw new DealApiError(0, "NETWORK", SERVER_BUSY_MESSAGE);
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      // 処理の中の失敗は必ず JSON の本文で返る(handleApiError)。本文が無い 5xx は、処理の前で落ちたもの。
      const beforeHandler = res.status >= 500 && !body?.error;
      if (beforeHandler && canRetry) { await retryTiming.sleep(GET_RETRY_DELAYS_MS[attempt]); continue; }
      throw new DealApiError(
        res.status, body?.error?.code ?? "ERROR",
        body?.error?.message ?? (beforeHandler ? SERVER_BUSY_MESSAGE : "通信に失敗しました。もう一度お試しください。"),
      );
    }
    return body as T;
  }
}

export interface DealOptions {
  propertyKinds: PropertyKindDef[];
  selfParty: { name: string; representative: string | null; address: string | null; phone: string | null };
  /** 取引の設定の自社の口座(お金の受け渡しの初期値)。 */
  selfBankAccount: BankAccount;
  /** selfBankAccount が取引の設定のとおりか(取引を編集できる人だけ true)。 */
  selfBankAccountKnown?: boolean;
}
export interface UserOption { id: string; name: string; role: string }
export interface RateTableView { id: string; kind: string; validFrom: string; validTo: string | null; content: unknown; updatedAt: string }
/** 書類タブに出す業務書類と、出す前の確認(段5)。 */
export interface AvailableDocument {
  docType: string; label: string; group: "contract" | "settlement" | "other" | "oc" | "checklist"; missing: string[]; blocking: string[]; defaults: Record<string, unknown>;
  issuers: { value: string; label: string; individual: boolean }[] | null;
  /** 当事者などから選ぶ欄の選べる値(欄の名前ごと)。 */
  choices: Record<string, { value: string; label: string }[]> | null;
  /** 項目の表(入力欄を共通の部品で描く・第2段階 段B)。無い書類は null。 */
  form: FormDef | null;
  /** 前回の入力を分けて覚える欄(媒介契約書=依頼の内容・契約のご案内=宛先)。無い書類は null。 */
  rememberBy: string | null;
  /** その欄の値ごとの初めの値(切り替えたらこれに入れ替える・両手の取引の売主様用と買主様用・発注者決定 2026-10-29)。 */
  starts: Record<string, Record<string, unknown>> | null;
  /** その欄の値ごとの、前回の入力を混ぜない今の初めの値(契約のご案内のお持ちいただくもの。足りない行の知らせに使う・2026-11-15)。無い書類は null。 */
  freshDefaults?: Record<string, Record<string, unknown>> | null;
}
export interface DealDocumentView {
  id: string; docType: string; variant: string; version: number; title: string;
  issuedAt: string; issuedByName: string; fileBaseName: string; hasPdf: boolean; hasXlsx: boolean;
}

/** 「メールで送る」の小窓の中身(取引の書類タブ・2026-12-20)。 */
export interface DealMailCandidates {
  mailConfigured: boolean;
  /** メール設定の From(差出人のアドレス・いつもこれ)。 */
  fromAddress: string | null;
  companyName: string;
  me: { name: string; email: string | null };
  subject: string;
  body: string;
  documents: { id: string; title: string; version: number; fileName: string; issuedAt: string }[];
  attachments: { id: string; fileName: string; fileSize: number; type: "general" | "registry" | "identity"; createdAt: string; warning: string | null }[];
  previousRecipients: string[];
  limits: { maxTotalBytes: number; maxFiles: number; maxRecipients: number; subject: number; body: number };
}
export interface DealMailSendResult {
  id: string;
  results: { recipientId: string; to: string; state: "sent" | "failed" | "unknown" | "sending" }[];
  selfCopy: "sent" | "failed" | "unknown" | "sending" | "skipped";
  partial?: boolean;
  replayed?: boolean;
}
export interface DealMailSendView {
  id: string; createdAt: string; subject: string; senderMode: string; totalSize: number; sentByName: string;
  attachments: { kind: "document" | "attachment"; id: string; fileName: string; fileSize: number; type: string }[];
  recipients: { id: string; to: string; isSelfCopy: boolean; state: string }[];
}
export interface DealMailAgent { id: string; companyName: string; branchName: string | null; email: string | null }

/** 同じ物件のほかの取引(買取再販の仕入・売却を行き来する)。 */
export type RelatedDeal = PropertyDealSummary & { price: number | null };
export interface DealDetailResponse {
  deal: DealView; canOpenProperty: boolean; canChangeStatus: boolean; canChangeAssignee: boolean; canMoveCaseStatus: boolean;
  /** 「この取引を削除」を出すか(管理者で・状態が中止のとき・2026-12-11)。 */
  canDelete?: boolean;
  relatedDeals: RelatedDeal[];
  /** この取引の土地・建物で選べるもの(空=選ぶ欄を出さない)。 */
  parcelOptions?: DealParcelOption[];
  /** 物件の販売価格(円・物件を見られる人だけ)。事業計画書の売却価格が空のときの最初の値。 */
  propertySalePrice?: number | null;
}

/**
 * 取引の一覧を Excel で受け取る(一覧と同じ絞り込み)。失敗は一覧と同じ文で投げる。
 * 受け取ったファイルは、その場でブラウザの保存に渡す。
 */
export async function downloadDealListXlsx(params: Record<string, string>): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/deals/export?${new URLSearchParams(params)}`);
  } catch {
    throw new DealApiError(0, "NETWORK", SERVER_BUSY_MESSAGE);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new DealApiError(
      res.status, body?.error?.code ?? "ERROR",
      body?.error?.message ?? (res.status >= 500 ? SERVER_BUSY_MESSAGE : "通信に失敗しました。もう一度お試しください。"),
    );
  }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = dealListXlsxFileName(res.headers.get("Content-Disposition"));
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** 返事の Content-Disposition からファイル名を読む(読めなければ決まった名前)。 */
export function dealListXlsxFileName(disposition: string | null): string {
  const m = disposition?.match(/filename\*=UTF-8''([^;]+)/i);
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      // 読めない名前は下の決まった名前にする。
    }
  }
  return "取引の一覧.xlsx";
}

export const dealsApi = {
  list: (params: Record<string, string>) =>
    call<{ deals: DealListItem[]; total: number; page: number; pageSize: number; canExport?: boolean }>(`/api/deals?${new URLSearchParams(params)}`),
  create: (body: Record<string, unknown>) => call<{ id: string; dealNo: string }>("/api/deals", { method: "POST", body }),
  get: (id: string) => call<DealDetailResponse>(`/api/deals/${id}`),
  /** 物件の謄本(全部事項)の登記の現況(確認用・段5c-2)。 */
  registryRights: (id: string) => call<{ rights: RegistryRightsResultView }>(`/api/deals/${id}/registry-rights`),
  /** 数値照合(確認用)。 */
  crosscheck: (id: string) => call<{ crosscheck: CrosscheckResult }>(`/api/deals/${id}/crosscheck`),
  update: (id: string, body: Record<string, unknown>) => call<{ version: number; caseStatusNotChanged?: boolean }>(`/api/deals/${id}`, { method: "PATCH", body }),
  /** 中止の取引を消す(管理者だけ・書類/リンク/添付があれば 409 の文が返る)。 */
  remove: (id: string, version: number) => call<{ deleted: string }>(`/api/deals/${id}?version=${version}`, { method: "DELETE" }),
  /** 決済までの段取り。 */
  schedule: (id: string) => call<{ items: ScheduleItemView[]; today: string; settlementDate: string | null; docProgress: DocProgress[]; requestDraftCopies: RequestDraftCopyView[] }>(`/api/deals/${id}/schedule`),
  requestDraft: (id: string, itemId: string, q: { templateId?: string; recipientId?: string }) => {
    const qs = new URLSearchParams(q).toString();
    return call<RequestDraftResponse>(`/api/deals/${id}/schedule/${itemId}/request-draft${qs ? `?${qs}` : ""}`);
  },
  logRequestDraftCopy: (id: string, itemId: string, templateId: string) => call<{ ok: true }>(`/api/deals/${id}/schedule/${itemId}/request-draft`, { method: "POST", body: { templateId } }),
  addScheduleItem: (id: string, body: Record<string, unknown>) => call<{ id: string }>(`/api/deals/${id}/schedule`, { method: "POST", body }),
  updateScheduleItem: (id: string, itemId: string, body: Record<string, unknown>) =>
    call<{ ok: true; dealStatus?: "settled" | "forbidden" | "cancelled" | "already" | "not_found" | "conflict" | "undone"; caseStatusNotChanged?: boolean }>(`/api/deals/${id}/schedule/${itemId}`, { method: "PATCH", body }),
  docLinks: (id: string) => call<DocLinksResponse>(`/api/deals/${id}/doc-links`),
  issueDocLink: (id: string, body: { partyId: string; itemIds: string[]; days: number; rotate: boolean }) => call<{ ok: true }>(`/api/deals/${id}/doc-links`, { method: "POST", body }),
  revokeDocLink: (id: string, linkId: string) => call<{ ok: true }>(`/api/deals/${id}/doc-links/${linkId}/revoke`, { method: "POST" }),
  reviewDocRequest: (id: string, requestId: string, body: { action: "receive"; fileIds: string[] } | { action: "reject"; fileIds: string[]; reason: string }) =>
    call<{ ok: true; notice?: string | null; warning?: string | null }>(`/api/deals/${id}/doc-links/requests/${requestId}`, { method: "POST", body }),
  docFileUrl: (id: string, fileId: string) => `/api/deals/${id}/doc-links/files/${fileId}`,
  completePreScheduleItems: (id: string) => call<{ count: number }>(`/api/deals/${id}/schedule/complete-pre`, { method: "POST" }),
  /** この取引の土地・建物(null=全部)。 */
  saveTargetParcels: (id: string, version: number, targetParcels: string[] | null) =>
    call<{ version: number }>(`/api/deals/${id}/target-parcels`, { method: "POST", body: { version, targetParcels } }),
  refreshProperty: (id: string, version: number) =>
    call<{ version: number }>(`/api/deals/${id}/refresh-property`, { method: "POST", body: { version } }),
  /** ownerIds なし=売主がいない取引の全員。あり=選んだ人だけ。 */
  addSellersFromOwners: (id: string, ownerIds?: string[]) =>
    call<{ added: number }>(`/api/deals/${id}/parties/from-owners`, { method: "POST", body: ownerIds ? { ownerIds } : {} }),
  sellerCandidates: (id: string) =>
    call<{ hasSellers: boolean; candidates: { ownerId: string; name: string }[] }>(`/api/deals/${id}/parties/from-owners`),
  addParty: (id: string, body: Record<string, unknown>) =>
    call<{ party: DealPartyView }>(`/api/deals/${id}/parties`, { method: "POST", body }),
  updateParty: (id: string, partyId: string, body: Record<string, unknown>) =>
    call<{ version: number }>(`/api/deals/${id}/parties/${partyId}`, { method: "PATCH", body }),
  deleteParty: (id: string, partyId: string, version: number) =>
    call<{ ok: true }>(`/api/deals/${id}/parties/${partyId}?version=${version}`, { method: "DELETE" }),
  options: () => call<DealOptions>("/api/deals/options"),
  getSettings: () => call<{ settings: DealSettingsView }>("/api/admin/deal-settings"),
  saveSettings: (body: Record<string, unknown>) => call<{ settings: DealSettingsView }>("/api/admin/deal-settings", { method: "PUT", body }),
  rateTables: () => call<{ tables: RateTableView[] }>("/api/admin/deal-settings/rate-tables"),
  /** ロゴ・角印を登録する(差し替えも同じ)。version は取引の設定の版。 */
  uploadSettingsImage: (kind: DealImageKind, file: File, version: number) => {
    const body = new FormData();
    body.append("file", file);
    body.append("version", String(version));
    return call<{ settings: DealSettingsView }>(`/api/admin/deal-settings/images/${kind}`, { method: "POST", body });
  },
  deleteSettingsImage: (kind: DealImageKind, version: number) =>
    call<{ settings: DealSettingsView }>(`/api/admin/deal-settings/images/${kind}?version=${version}`, { method: "DELETE" }),
  users: () => call<{ data: UserOption[] }>("/api/users"),
  calc: (id: string) => call<{ calc: DealCalc }>(`/api/deals/${id}/calc`),
  /** 取引と当事者の版のしるしだけ(ほかで更新されたかを見る・M63)。 */
  revision: (id: string) => call<{ revision: string }>(`/api/deals/${id}/version`),
  fundingPreview: (id: string, fundingPlan: FundingInputs) =>
    call<{ calc: FundingPlanCalc; html: string }>(`/api/deals/${id}/funding-plan/preview`, { method: "POST", body: { fundingPlan } }),
  businessPreview: (id: string, businessPlan: BusinessInputs) =>
    call<{ calc: BusinessPlanCalc; sections: BusinessSectionKey[]; html: string }>(`/api/deals/${id}/business-plan/preview`, { method: "POST", body: { businessPlan } }),
  documents: (id: string) => call<{ documents: DealDocumentView[] }>(`/api/deals/${id}/documents`),
  issueDocument: (id: string, docType: string, version: number, options?: Record<string, unknown>) =>
    call<{ id: string; version: number; title: string; fileBaseName: string }>(`/api/deals/${id}/documents`, {
      method: "POST", body: options === undefined ? { docType, version } : { docType, version, options },
    }),
  /** 「メールで送る」の小窓の中身。 */
  mailCandidates: (id: string) => call<DealMailCandidates>(`/api/deals/${id}/mail-candidates`),
  /** メールの送付履歴(新しい順)。 */
  mailSends: (id: string) => call<{ items: DealMailSendView[] }>(`/api/deals/${id}/mail-sends`),
  /** メールで送る(自動でやり直さない=押し直しは同じ clientToken で)。 */
  sendMail: (id: string, body: {
    to: string[]; subject: string; body: string; documentIds: string[]; attachmentIds: string[]; sender: "self" | "info"; clientToken: string;
  }) => call<DealMailSendResult>(`/api/deals/${id}/mail-sends`, { method: "POST", body }),
  /** 宛先の候補(業者一覧から・会社名で探す)。見られない人は空。 */
  mailAgents: (id: string, q: string) => call<{ agents: DealMailAgent[] }>(`/api/deals/${id}/mail-agents?${new URLSearchParams({ q })}`),
  availableDocuments: (id: string) => call<{ documents: AvailableDocument[]; version: number }>(`/api/deals/${id}/documents/available`),
  createRateTable: (body: Record<string, unknown>) => call<{ id: string }>("/api/admin/deal-settings/rate-tables", { method: "POST", body }),
  updateRateTable: (id: string, body: Record<string, unknown>) => call<{ ok: true }>(`/api/admin/deal-settings/rate-tables/${id}`, { method: "PUT", body }),
  deleteRateTable: (id: string, updatedAt: string) =>
    call<{ ok: true }>(`/api/admin/deal-settings/rate-tables/${id}?updatedAt=${encodeURIComponent(updatedAt)}`, { method: "DELETE" }),
};

/** 発行した書類のファイルを開く道(取引の権限で配る)。 */
export const dealDocumentFileUrl = (dealId: string, docId: string, format: "pdf" | "xlsx") =>
  `/api/deals/${dealId}/documents/${docId}/file?format=${format}`;

export const errorText = (e: unknown) => (e instanceof Error ? e.message : "通信に失敗しました。もう一度お試しください。");
