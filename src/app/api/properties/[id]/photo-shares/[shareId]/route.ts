import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requirePropertyPhotos } from "@/lib/photo-share/guard";
import { PHOTO_SHARE_DEFAULT_DAYS, PHOTO_SHARE_MAX_DAYS, photoShareExpiresAt } from "@/lib/photo-share/constants";
import { SHARE_VIEW_SELECT, shareViewContext, toShareView } from "@/lib/photo-share/staff-store";
import { newPhotoSharePublicId } from "@/lib/photo-share/token";

type Ctx = { params: Promise<{ id: string; shareId: string }> };
const NO_STORE = { "Cache-Control": "no-store" };

const actionSchema = z.discriminatedUnion("action", [
  /** 期限を延ばす(今日から days 日後の終わりまで)。期限切れのリンクも使えるように戻る。無効にしたリンクは延ばせない。 */
  z.object({ action: z.literal("extend"), days: z.number().int().min(1).max(PHOTO_SHARE_MAX_DAYS) }).strict(),
  /** 無効にする(同じ URL は二度と使えない)。 */
  z.object({ action: z.literal("revoke") }).strict(),
  /** 作り直す: 同じ写真・題名・メモで新しいリンクを作り、前のリンクは無効にする(リンクが漏れたときなど)。 */
  z.object({ action: z.literal("rotate"), days: z.number().int().min(1).max(PHOTO_SHARE_MAX_DAYS).default(PHOTO_SHARE_DEFAULT_DAYS) }).strict(),
]);

/** 共有リンクの操作(写真の登録と同じ権限)。 */
export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const params = await ctx.params;
    const propertyId = z.string().uuid().parse(params.id);
    const shareId = z.string().uuid().parse(params.shareId);
    const { session, property } = await requirePropertyPhotos(propertyId, "write");
    const body = actionSchema.parse(await parseJsonBody(request));
    const share = await prisma.propertyPhotoShare.findFirst({
      where: { id: shareId, propertyId },
      select: { id: true, title: true, memo: true, revokedAt: true, items: { orderBy: { sortOrder: "asc" }, select: { photoId: true } } },
    });
    if (!share) throw new ApiError(404, "共有リンクが見つかりません", "NOT_FOUND");
    const now = new Date();
    const audit = (action: string, targetId: string, detail: Record<string, unknown>) =>
      writeAuditLog({ userId: session.id, action, targetTable: "property_photo_shares", targetId, detail: { propertyId, ...detail } });

    if (body.action === "revoke") {
      const r = await prisma.propertyPhotoShare.updateMany({ where: { id: share.id, revokedAt: null }, data: { revokedAt: now } });
      await audit("photo_share_revoke", share.id, { count: share.items.length, result: r.count === 1 ? "ok" : "already_revoked" });
    } else if (body.action === "extend") {
      if (property.isArchived) throw new ApiError(422, "アーカイブした物件のリンクは延ばせません", "PROPERTY_ARCHIVED");
      const expiresAt = photoShareExpiresAt(now, body.days);
      const r = await prisma.propertyPhotoShare.updateMany({ where: { id: share.id, revokedAt: null }, data: { expiresAt } });
      if (r.count !== 1) {
        await audit("photo_share_extend", share.id, { count: share.items.length, result: "revoked" });
        throw new ApiError(422, "無効にしたリンクは延ばせません。「作り直す」で新しいリンクを作ってください", "SHARE_REVOKED");
      }
      await audit("photo_share_extend", share.id, { count: share.items.length, days: body.days, expiresAt: expiresAt.toISOString(), result: "ok" });
    } else {
      if (property.isArchived) throw new ApiError(422, "アーカイブした物件では共有リンクを作れません", "PROPERTY_ARCHIVED");
      if (share.items.length === 0) throw new ApiError(422, "このリンクの写真はすべて削除されています", "NO_SHAREABLE_PHOTO");
      const view = await shareViewContext(true);
      if (!view.configured) {
        throw new ApiError(503, "共有リンクの設定が済んでいないため、作れません。管理者に連絡してください。", "PHOTO_SHARE_NOT_CONFIGURED");
      }
      const created = await prisma.$transaction(async (tx) => {
        await tx.propertyPhotoShare.updateMany({ where: { id: share.id, revokedAt: null }, data: { revokedAt: now } });
        return tx.propertyPhotoShare.create({
          data: {
            propertyId, publicId: newPhotoSharePublicId(), title: share.title, memo: share.memo,
            expiresAt: photoShareExpiresAt(now, body.days), createdById: session.id,
            items: { create: share.items.map((it, i) => ({ photoId: it.photoId, sortOrder: i })) },
          },
          select: SHARE_VIEW_SELECT,
        });
      });
      await audit("photo_share_rotate", created.id, {
        previousId: share.id, count: share.items.length, days: body.days, expiresAt: created.expiresAt.toISOString(), result: "ok",
      });
      return NextResponse.json({ share: toShareView(created, now, view) }, { headers: NO_STORE });
    }
    const [row, view] = await Promise.all([
      prisma.propertyPhotoShare.findUniqueOrThrow({ where: { id: share.id }, select: SHARE_VIEW_SELECT }),
      shareViewContext(true),
    ]);
    return NextResponse.json({ share: toShareView(row, now, view) }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}
