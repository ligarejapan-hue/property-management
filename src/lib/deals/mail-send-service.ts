import prisma from "@/lib/prisma";
import { ApiError, type ApiSession, type PermissionEntry } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { summarizePropertyDeals } from "@/lib/property-business-type";
import type { ScopeDeal } from "@/lib/attachments/deal-scope";
import { MATERIAL_ATTACHMENT_SELECT } from "@/lib/agent-inquiry/material-send-service";
import type { DealMailAttachmentRow, DealMailDocRow } from "./mail-send";

/** 取引の書類タブ「メールで送る」の DB の読み出し(候補・送信・履歴で共通)。 */

export const DEAL_MAIL_ATTACHMENT_SELECT = {
  ...MATERIAL_ATTACHMENT_SELECT,
  dealId: true,
  dealCommon: true,
  docStage: true,
} as const;

export const DEAL_MAIL_DOC_SELECT = {
  id: true, dealId: true, docType: true, variant: true, version: true, pdfKey: true, fileBaseName: true,
} as const;

/** 取引(番号・名前・物件)。無ければ 404。 */
export async function loadDealForMail(id: string) {
  const deal = await prisma.deal.findUnique({ where: { id }, select: { id: true, dealNo: true, name: true, propertyId: true } });
  if (!deal) throw new ApiError(404, "取引が見つかりません", "NOT_FOUND");
  return deal;
}

/**
 * 取引の物件の添付を見てよいか(物件の添付一覧と同じ: property:read と担当範囲)。
 * ⚠取引を見られても物件を見られない人には、添付を候補に出さない・送らせない。
 */
export async function canReadDealProperty(
  propertyId: string | null,
  session: ApiSession,
  perms: PermissionEntry[],
): Promise<boolean> {
  if (!propertyId || !hasPermission(perms, "property", "read")) return false;
  const p = await prisma.property.findUnique({ where: { id: propertyId }, select: { createdBy: true, assignedTo: true } });
  return !!p && canAccessPropertyRecord(session, p);
}

/** 物件の取引(添付をどの取引の書類か推定するのに使う・物件の画面と同じ並び=新しい順)。 */
export async function loadScopeDeals(propertyId: string): Promise<ScopeDeal[]> {
  const rows = await prisma.deal.findMany({
    where: { propertyId },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: {
      id: true, dealNo: true, businessType: true, tradeSide: true, status: true, settlementAt: true, createdAt: true,
      parties: { where: { isSelf: true }, select: { role: true, isSelf: true } },
    },
  });
  return summarizePropertyDeals(rows);
}

/** 物件の添付(削除済みも含めて読む=判定は純関数に任せる)。 */
export async function loadDealAttachments(propertyId: string, ids?: string[]): Promise<DealMailAttachmentRow[]> {
  return prisma.attachment.findMany({
    where: { targetType: "property", targetId: propertyId, ...(ids ? { id: { in: ids } } : {}) },
    orderBy: { createdAt: "desc" },
    select: DEAL_MAIL_ATTACHMENT_SELECT,
  });
}

/** 取引の発行した書類(PDF のあるもの)。ids を渡すとその行だけ(別の取引の行は読まない)。 */
export async function loadDealMailDocs(dealId: string, ids?: string[]): Promise<(DealMailDocRow & { issuedAt: Date })[]> {
  return prisma.dealDocument.findMany({
    where: { dealId, pdfKey: { not: null }, ...(ids ? { id: { in: ids } } : {}) },
    orderBy: [{ issuedAt: "desc" }, { version: "desc" }],
    select: { ...DEAL_MAIL_DOC_SELECT, issuedAt: true },
  });
}
