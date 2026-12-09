import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requirePropertyPhotos, withPropertyShareLock } from "@/lib/photo-share/guard";
import {
  batchLimitError, normalizeShareMemo, normalizeShareTitle, PHOTO_BATCH_MAX_COUNT, PHOTO_SHARE_DEFAULT_DAYS, PHOTO_SHARE_MAX_DAYS,
  photoShareExpiresAt,
} from "@/lib/photo-share/constants";
import { loadShareViews, SHARE_VIEW_SELECT, shareViewContext, toShareView } from "@/lib/photo-share/staff-store";
import { shareablePhotoIds } from "@/lib/photo-share/create";
import { newPhotoSharePublicId } from "@/lib/photo-share/token";
import type { PhotoShareCreateResult, PhotoSharesResponse } from "@/lib/photo-share/types";

type Ctx = { params: Promise<{ id: string }> };
const NO_STORE = { "Cache-Control": "no-store" };

const createSchema = z.object({
  photoIds: z.array(z.string().uuid()).min(1, "写真を選んでください").max(PHOTO_BATCH_MAX_COUNT, `一度に扱えるのは${PHOTO_BATCH_MAX_COUNT}枚までです`),
  title: z.string().max(200).nullable().optional(),
  memo: z.string().max(2000).nullable().optional(),
  days: z.number().int().min(1).max(PHOTO_SHARE_MAX_DAYS).default(PHOTO_SHARE_DEFAULT_DAYS),
}).strict();

/** 写真タブの共有リンクの一覧。URL・案内文・メモはリンクを扱える人(物件の編集)にだけ返す。 */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const propertyId = z.string().uuid().parse((await ctx.params).id);
    const { canManage } = await requirePropertyPhotos(propertyId, "read");
    const body: PhotoSharesResponse = await loadShareViews(propertyId, canManage, new Date());
    return NextResponse.json(body, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}

/** 選んだ写真で共有リンクを作る(写真の登録と同じ権限)。 */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const propertyId = z.string().uuid().parse((await ctx.params).id);
    const { session, property } = await requirePropertyPhotos(propertyId, "write");
    const body = createSchema.parse(await parseJsonBody(request));
    const title = normalizeShareTitle(body.title);
    if (!title.ok) throw new ApiError(422, title.message, "VALIDATION_ERROR");
    const memo = normalizeShareMemo(body.memo);
    if (!memo.ok) throw new ApiError(422, memo.message, "VALIDATION_ERROR");
    if (property.isArchived) throw new ApiError(422, "アーカイブした物件では共有リンクを作れません", "PROPERTY_ARCHIVED");
    const view = await shareViewContext(true);
    if (!view.configured) {
      throw new ApiError(503, "共有リンクの設定が済んでいないため、作れません。管理者に連絡してください。", "PHOTO_SHARE_NOT_CONFIGURED");
    }
    const picked = await shareablePhotoIds(propertyId, body.photoIds);
    if (picked.ids.length === 0) {
      await writeAuditLog({ userId: session.id, action: "photo_share_create", targetTable: "properties", targetId: propertyId, detail: { count: 0, result: "no_photo" } });
      throw new ApiError(422, "渡せる写真がありません(位置情報を外せない写真は渡せません)", "NO_SHAREABLE_PHOTO");
    }
    const limit = batchLimitError(picked.ids.length, picked.totalBytes);
    if (limit) throw new ApiError(413, limit, "PHOTO_BATCH_TOO_LARGE");
    const now = new Date();
    // 写真を読み直すあいだに担当から外された・アーカイブされた・写真が消えた場合に備え、物件を押さえて確かめ直してから作る(@codex #823 P2)。
    const row = await withPropertyShareLock(session, propertyId, { allowArchived: false }, async (tx) => {
      const alive = new Set((await tx.propertyPhoto.findMany({ where: { propertyId, id: { in: picked.ids } }, select: { id: true } })).map((p) => p.id));
      const ids = picked.ids.filter((id) => alive.has(id));
      if (ids.length === 0) throw new ApiError(422, "渡せる写真がありません(写真が削除されました)", "NO_SHAREABLE_PHOTO");
      return tx.propertyPhotoShare.create({
        data: {
          propertyId, publicId: newPhotoSharePublicId(), title: title.value, memo: memo.value,
          expiresAt: photoShareExpiresAt(now, body.days), createdById: session.id,
          items: { create: ids.map((photoId, i) => ({ photoId, sortOrder: i })) },
        },
        select: SHARE_VIEW_SELECT,
      });
    });
    const skipped = new Set(body.photoIds).size - row._count.items;
    await writeAuditLog({
      userId: session.id, action: "photo_share_create", targetTable: "property_photo_shares", targetId: row.id,
      detail: { propertyId, count: row._count.items, skipped, days: body.days, expiresAt: row.expiresAt.toISOString(), result: "ok" },
    });
    const result: PhotoShareCreateResult = { share: toShareView(row, now, view), skipped };
    return NextResponse.json(result, { status: 201, headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}
