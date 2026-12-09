import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requirePropertyPhotos, withPropertyShareLock } from "@/lib/photo-share/guard";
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

/**
 * 共有リンクの操作(写真の登録と同じ権限)。
 * どの操作も物件の行を押さえた中で、担当の範囲(とアーカイブ)を確かめ直してから書く(@codex #823 P2)。
 */
export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const params = await ctx.params;
    const propertyId = z.string().uuid().parse(params.id);
    const shareId = z.string().uuid().parse(params.shareId);
    const { session } = await requirePropertyPhotos(propertyId, "write");
    const body = actionSchema.parse(await parseJsonBody(request));
    const now = new Date();
    const audit = (action: string, targetId: string, detail: Record<string, unknown>) =>
      writeAuditLog({ userId: session.id, action, targetTable: "property_photo_shares", targetId, detail: { propertyId, ...detail } });
    const view = body.action === "rotate" ? await shareViewContext(true) : null;
    if (view && !view.configured) {
      throw new ApiError(503, "共有リンクの設定が済んでいないため、作れません。管理者に連絡してください。", "PHOTO_SHARE_NOT_CONFIGURED");
    }

    // 無効にするのはアーカイブした物件でもできる(閉じる操作は止めない)。延ばす・作り直すはアーカイブなら断る。
    const result = await withPropertyShareLock(session, propertyId, { allowArchived: body.action === "revoke" }, async (tx) => {
      const share = await tx.propertyPhotoShare.findFirst({
        where: { id: shareId, propertyId },
        select: { id: true, title: true, memo: true, revokedAt: true, items: { orderBy: { sortOrder: "asc" }, select: { photoId: true } } },
      });
      if (!share) throw new ApiError(404, "共有リンクが見つかりません", "NOT_FOUND");
      if (body.action === "revoke") {
        const r = await tx.propertyPhotoShare.updateMany({ where: { id: share.id, revokedAt: null }, data: { revokedAt: now } });
        return { kind: "revoke" as const, share, ok: r.count === 1 };
      }
      if (body.action === "extend") {
        const expiresAt = photoShareExpiresAt(now, body.days);
        const r = await tx.propertyPhotoShare.updateMany({ where: { id: share.id, revokedAt: null }, data: { expiresAt } });
        return { kind: "extend" as const, share, ok: r.count === 1, expiresAt };
      }
      if (share.items.length === 0) throw new ApiError(422, "このリンクの写真はすべて削除されています", "NO_SHAREABLE_PHOTO");
      await tx.propertyPhotoShare.updateMany({ where: { id: share.id, revokedAt: null }, data: { revokedAt: now } });
      const created = await tx.propertyPhotoShare.create({
        data: {
          propertyId, publicId: newPhotoSharePublicId(), title: share.title, memo: share.memo,
          expiresAt: photoShareExpiresAt(now, body.days), createdById: session.id,
          items: { create: share.items.map((it, i) => ({ photoId: it.photoId, sortOrder: i })) },
        },
        select: SHARE_VIEW_SELECT,
      });
      return { kind: "rotate" as const, share, created };
    });

    if (result.kind === "rotate") {
      await audit("photo_share_rotate", result.created.id, {
        previousId: result.share.id, count: result.share.items.length, days: body.action === "rotate" ? body.days : null,
        expiresAt: result.created.expiresAt.toISOString(), result: "ok",
      });
      return NextResponse.json({ share: toShareView(result.created, now, view!) }, { headers: NO_STORE });
    }
    const count = result.share.items.length;
    if (result.kind === "revoke") {
      await audit("photo_share_revoke", result.share.id, { count, result: result.ok ? "ok" : "already_revoked" });
    } else if (!result.ok) {
      await audit("photo_share_extend", result.share.id, { count, result: "revoked" });
      throw new ApiError(422, "無効にしたリンクは延ばせません。「作り直す」で新しいリンクを作ってください", "SHARE_REVOKED");
    } else {
      await audit("photo_share_extend", result.share.id, {
        count, days: body.action === "extend" ? body.days : null, expiresAt: result.expiresAt.toISOString(), result: "ok",
      });
    }
    const [row, ctxView] = await Promise.all([
      prisma.propertyPhotoShare.findUniqueOrThrow({ where: { id: result.share.id }, select: SHARE_VIEW_SELECT }),
      shareViewContext(true),
    ]);
    return NextResponse.json({ share: toShareView(row, now, ctxView) }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}
