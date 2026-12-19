import type { PermissionEntry } from "@/lib/api-helpers";
import {
  isIdentityOnlyDocument,
  selectableAttachmentForSend,
  type MaterialAttachmentRow,
} from "@/lib/agent-inquiry/material-send";
import { dealScopeOf, type ScopeDeal } from "@/lib/attachments/deal-scope";
import { DEAL_MAIL_LIMITS, DEAL_MAIL_MAX_RECIPIENTS, isSingleAddress } from "./mail-send-limits";

/**
 * 取引の書類タブ「メールで送る」の決まり(DB を読まない=純関数)。
 * ⚠サーバー専用(uploads-authorization を読む)。画面は mail-send-limits / mail-send-form を読む。
 */

export { REGISTRY_WARNING } from "@/lib/agent-inquiry/material-send";
export const IDENTITY_WARNING = "本人確認書類です。送ってよい相手か確かめてください";
/** 本人確認書類を開けない人に、送付履歴で元のファイル名の代わりに出す名前。 */
export const IDENTITY_HIDDEN_FILE_LABEL = "本人確認書類";

export type DealMailAttachmentRow = MaterialAttachmentRow & {
  dealId: string | null;
  dealCommon: boolean;
  docStage: string | null;
};

export type DealMailDocRow = {
  id: string;
  dealId: string;
  docType: string;
  variant: string;
  version: number;
  pdfKey: string | null;
  fileBaseName: string;
};

/**
 * この取引の添付か。この取引に振り分けた・「共通」・この取引(または共通)と推定されるもの・取引で分けない物件の添付。
 * ⚠ほかの取引に振り分けた添付(推定でほかの取引になるものも)は出さない。
 */
export function belongsToDeal(a: DealMailAttachmentRow, dealId: string, deals: readonly ScopeDeal[]): boolean {
  const { scope } = dealScopeOf(
    { id: a.id, type: a.type, docStage: a.docStage, dealId: a.dealId, dealCommon: a.dealCommon, createdAt: a.createdAt.toISOString() },
    deals,
  );
  return scope === null || scope === "common" || scope === dealId;
}

/** 本人確認書類か(種類は general のまま docKind だけで分かる書類)。 */
export function isIdentityAttachment(a: { type: string; docKind: string | null }): boolean {
  return isIdentityOnlyDocument(a);
}

/**
 * 送る候補にしてよい取引の添付(記録だけで決める)。物件の添付で、送ってよい種類(general・registry)。
 * 謄本は registry_pdf の preview+download、本人確認書類は本人確認書類を開ける人(canOpenReferralDocument)だけ。
 * 反響資料・査定報告書は出さない。
 */
export function dealAttachmentCandidates(
  rows: DealMailAttachmentRow[],
  deal: { id: string; propertyId: string | null },
  deals: readonly ScopeDeal[],
  perms: PermissionEntry[],
): DealMailAttachmentRow[] {
  const propertyId = deal.propertyId;
  if (!propertyId) return [];
  return rows.filter(
    (a) => selectableAttachmentForSend(a, propertyId, perms, { allowIdentity: true }) && belongsToDeal(a, deal.id, deals),
  );
}

export type DealMailSelectionCode = "NO_FILES" | "TOO_MANY" | "NOT_SELECTABLE" | "TOO_LARGE";
export type DealMailSelection =
  | { ok: true; docs: DealMailDocRow[]; atts: DealMailAttachmentRow[]; totalSize: number }
  | { ok: false; code: DealMailSelectionCode };

/**
 * 送信の直前に、DB から読み直した行で頼まれた ID を確かめる(1つでもだめなら何も送らない)。
 * 書類=この取引の発行した書類で PDF があるもの。添付=dealAttachmentCandidates を通るもの。
 * 大きさはここでは記録の値で見る(書類は記録に大きさが無い=0)。実際に読んだ大きさは送る前にもう一度確かめる。
 */
export function checkDealMailSelection(s: {
  docs: DealMailDocRow[];
  atts: DealMailAttachmentRow[];
  documentIds: string[];
  attachmentIds: string[];
  deal: { id: string; propertyId: string | null };
  deals: readonly ScopeDeal[];
  perms: PermissionEntry[];
}): DealMailSelection {
  const count = s.documentIds.length + s.attachmentIds.length;
  if (count === 0) return { ok: false, code: "NO_FILES" };
  if (count > DEAL_MAIL_LIMITS.maxFiles) return { ok: false, code: "TOO_MANY" };
  const docById = new Map(s.docs.map((d) => [d.id, d]));
  const docs: DealMailDocRow[] = [];
  for (const id of s.documentIds) {
    const d = docById.get(id);
    if (!d || d.dealId !== s.deal.id || d.pdfKey == null) return { ok: false, code: "NOT_SELECTABLE" };
    docs.push(d);
  }
  const selectable = new Set(dealAttachmentCandidates(s.atts, s.deal, s.deals, s.perms).map((a) => a.id));
  const attById = new Map(s.atts.map((a) => [a.id, a]));
  const atts: DealMailAttachmentRow[] = [];
  for (const id of s.attachmentIds) {
    const a = attById.get(id);
    if (!a || !selectable.has(id)) return { ok: false, code: "NOT_SELECTABLE" };
    atts.push(a);
  }
  const totalSize = atts.reduce((sum, a) => sum + a.fileSize, 0);
  if (totalSize > DEAL_MAIL_LIMITS.maxTotalBytes) return { ok: false, code: "TOO_LARGE" };
  return { ok: true, docs, atts, totalSize };
}

export type RecipientsResult =
  | { ok: true; to: string[]; selfCopy: boolean }
  | { ok: false; code: "INVALID_ADDRESS" | "NO_RECIPIENTS" | "TOO_MANY_RECIPIENTS" | "DUPLICATE_RECIPIENT" };

/**
 * 宛先をそろえる(前後の空白を除く・1件ずつ正しい形・同じ宛先は大文字小文字を区別せずに断る・1〜上限人)。
 * selfCopy=自分への控えを送るか(自分のアドレスが使える形で、宛先に自分が入っていないとき)。
 */
export function normalizeRecipients(list: readonly string[], selfEmail: string | null | undefined): RecipientsResult {
  const to = list.map((v) => v.trim()).filter((v) => v !== "");
  if (to.length === 0) return { ok: false, code: "NO_RECIPIENTS" };
  if (to.length > DEAL_MAIL_MAX_RECIPIENTS) return { ok: false, code: "TOO_MANY_RECIPIENTS" };
  if (!to.every(isSingleAddress)) return { ok: false, code: "INVALID_ADDRESS" };
  const seen = new Set<string>();
  for (const v of to) {
    const k = v.toLowerCase();
    if (seen.has(k)) return { ok: false, code: "DUPLICATE_RECIPIENT" };
    seen.add(k);
  }
  const self = selfEmail?.trim() ?? "";
  const selfCopy = isUsableSelfEmail(self) && !seen.has(self.toLowerCase());
  return { ok: true, to, selfCopy };
}

/** 控えを送れる自分のアドレスか。 */
export function isUsableSelfEmail(email: string | null | undefined): boolean {
  return !!email && isSingleAddress(email.trim());
}

export type DealMailSender = "self" | "info";

/**
 * 差出人の見え方。アドレスはいつもメール設定の From(info)のまま。
 * self=表示名「自分の名前（会社名）」・返信先=自分のアドレス(使える形のときだけ)。info=何も足さない。
 */
export function senderHeaders(
  mode: DealMailSender,
  user: { name: string; email: string | null },
  companyName: string,
): { fromName?: string; replyTo?: string } {
  if (mode !== "self") return {};
  const name = user.name.trim();
  const company = companyName.trim();
  const fromName = name && company ? `${name}（${company}）` : name || company;
  const replyTo = isUsableSelfEmail(user.email) ? user.email!.trim() : undefined;
  return { ...(fromName ? { fromName } : {}), ...(replyTo ? { replyTo } : {}) };
}

export type RecipientState = "sent" | "failed" | "unknown";
export const RECIPIENT_STATE_LABEL: Record<RecipientState, string> = {
  sent: "送信済み",
  failed: "送れなかった",
  unknown: "届いたか分かりません",
};

/**
 * 自分への控え(件名の頭に【控え】・送った宛先と結果・付けたファイルの名前のあとに本文)。
 * 控えにはファイルを付けない(同じ大きさのメールをもう1通送らない=送る時間を延ばさない)。
 */
export function selfCopyMail(s: {
  subject: string;
  body: string;
  results: readonly { to: string; state: RecipientState }[];
  fileNames?: readonly string[];
}): { subject: string; text: string } {
  const lines = [
    "このメールは、取引の書類タブから送ったメールの控えです(1人ずつ別のメールで送りました)。",
    "",
    "送った宛先:",
    ...s.results.map((r) => `・${r.to}（${RECIPIENT_STATE_LABEL[r.state]}）`),
    ...(s.fileNames && s.fileNames.length > 0
      ? ["", "付けたファイル(控えには付けていません):", ...s.fileNames.map((n) => `・${n}`)]
      : []),
    "",
    "──────────────────────",
    "",
    s.body,
  ];
  return { subject: `【控え】${s.subject}`, text: lines.join("\n") };
}

export const DEFAULT_DEAL_MAIL_SUBJECT = "【書類のご送付】{取引名}（取引番号 {取引番号}）";
export const DEFAULT_DEAL_MAIL_BODY = [
  "お世話になっております。",
  "{会社名}の{自分の名前}です。",
  "",
  "「{取引名}」の書類をお送りいたします。",
  "ご確認のほど、よろしくお願いいたします。",
  "",
  "{会社名}",
  "{自分の名前}",
].join("\n");

/** 差し込みは決まった4つだけ。知らない {…} はそのまま残す。 */
export function fillDealMailTemplate(
  tpl: string,
  v: { dealName: string; dealNo: string; companyName: string; senderName: string },
): string {
  const map: Record<string, string> = {
    "{取引名}": v.dealName.trim() || "お取引",
    "{取引番号}": v.dealNo,
    "{会社名}": v.companyName,
    "{自分の名前}": v.senderName,
  };
  return tpl.replace(/\{(取引名|取引番号|会社名|自分の名前)\}/g, (m) => map[m]);
}

/** 送ったファイルの写し(送付履歴に出す)の種類。 */
export type DealMailFileType = "document" | "general" | "registry" | "identity";

/** 全体の結果(応答の状態コード): 全部送れた=201・一部送れなかった=200(partial)・全部はっきり送れなかった=502。 */
export function dealSendSummary(states: readonly RecipientState[]): {
  status: 201 | 200 | 502;
  partial: boolean;
  sent: number;
  failed: number;
  unknown: number;
} {
  const sent = states.filter((s) => s === "sent").length;
  const failed = states.filter((s) => s === "failed").length;
  const unknown = states.filter((s) => s === "unknown").length;
  if (failed === 0 && unknown === 0) return { status: 201, partial: false, sent, failed, unknown };
  if (sent === 0 && unknown === 0) return { status: 502, partial: false, sent, failed, unknown };
  return { status: 200, partial: true, sent, failed, unknown };
}
