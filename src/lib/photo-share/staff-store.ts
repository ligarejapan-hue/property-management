/**
 * 写真タブの「共有リンク」の一覧と、作る・延ばす・無効にする・作り直す(社内・2026-12-09 発注者)。
 */
import prisma from "@/lib/prisma";
import { loadSaleDmPublicPageConfig } from "@/lib/sale-dm-letter/config-store";
import { resolveCompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { photoShareExpiresOn, photoShareMessage, photoShareStateOf } from "./constants";
import { buildPhotoShareToken, buildPhotoShareUrl, photoShareKey } from "./token";
import type { PhotoShareView } from "./types";

/** 相手に渡す URL の頭(広告用ページ・お客様の書類提出と同じ「追跡用URL」= 公開のアドレス)。 */
export async function photoShareBaseUrl(): Promise<string | null> {
  return (await loadSaleDmPublicPageConfig()).trackingBaseUrl ?? null;
}

export const SHARE_VIEW_SELECT = {
  id: true, publicId: true, title: true, memo: true, expiresAt: true, revokedAt: true, viewCount: true, downloadCount: true,
  createdAt: true, createdBy: { select: { name: true } }, _count: { select: { items: true } },
} as const;

type ShareRow = {
  id: string; publicId: string; title: string | null; memo: string | null; expiresAt: Date; revokedAt: Date | null;
  viewCount: number; downloadCount: number; createdAt: Date; createdBy: { name: string | null } | null; _count: { items: number };
};

export function toShareView(
  row: ShareRow, now: Date, opts: { canManage: boolean; key: Buffer | null; baseUrl: string | null; companyName: string },
): PhotoShareView {
  const state = photoShareStateOf(row, now);
  const expiresOn = photoShareExpiresOn(row.expiresAt);
  // ⚠URL は扱える人にだけ・使えるリンクだけ(期限切れ・無効の URL は出さない)。
  const url = opts.canManage && state === "active" && opts.key && opts.baseUrl
    ? buildPhotoShareUrl(opts.baseUrl, buildPhotoShareToken(row.publicId, opts.key)) : null;
  return {
    id: row.id, title: row.title, memo: opts.canManage ? row.memo : null, photoCount: row._count.items,
    expiresAt: row.expiresAt.toISOString(), expiresOn, state, viewCount: row.viewCount, downloadCount: row.downloadCount,
    createdByName: row.createdBy?.name ?? null, createdAt: row.createdAt.toISOString(),
    url, message: url ? photoShareMessage({ companyName: opts.companyName, url, expiresOn }) : null,
  };
}

/** 一覧のための共通の値(鍵・公開の URL・会社名)。 */
export async function shareViewContext(canManage: boolean) {
  const [baseUrl, companyRow] = await Promise.all([
    photoShareBaseUrl(),
    prisma.companyProfile.findUnique({ where: { id: "singleton" } }),
  ]);
  const key = photoShareKey();
  return { canManage, key, baseUrl, companyName: resolveCompanyProfile(companyRow).nameJa, configured: !!key && !!baseUrl };
}

/** 期限切れ・無効のリンクを一覧に出す数(新しいものから)。使えるリンクは数に関係なくすべて出す。 */
export const INACTIVE_SHARES_SHOWN = 50;

/**
 * 写真タブの一覧。⚠使えるリンクは件数で切らない(隠れると無効にできなくなる・@codex #823 P2)。
 * 期限切れ・無効のものは履歴として新しい50件だけ。
 */
export async function loadShareViews(propertyId: string, canManage: boolean, now: Date) {
  const [active, inactive, ctx] = await Promise.all([
    prisma.propertyPhotoShare.findMany({
      where: { propertyId, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: "desc" }, select: SHARE_VIEW_SELECT,
    }),
    prisma.propertyPhotoShare.findMany({
      where: { propertyId, OR: [{ revokedAt: { not: null } }, { expiresAt: { lte: now } }] },
      orderBy: { createdAt: "desc" }, take: INACTIVE_SHARES_SHOWN, select: SHARE_VIEW_SELECT,
    }),
    shareViewContext(canManage),
  ]);
  const rows = [...active, ...inactive].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return { shares: rows.map((r) => toShareView(r, now, ctx)), canManage, configured: ctx.configured };
}
