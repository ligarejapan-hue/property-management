import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, getApiSession, getUserPermissions, handleApiError } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { writeAuditLog } from "@/lib/audit";
import { getStorage } from "@/lib/storage";
import { extractStorageKeyFromUrl } from "@/lib/storage/url-to-key";
import { readUploadedThumbnail, storeThumbnailBuffer } from "@/lib/photo-thumbnail-server";
import { PHOTO_THUMBNAIL_FIELD, isUnderOwnPhotoPrefix } from "@/lib/photo-thumbnail-rules";
import {
  PHOTO_THUMBNAIL_BACKFILL_BATCH,
  isThumbnailBackfillKind,
  type ThumbnailBackfillKind,
} from "@/lib/photo-thumbnail-backfill";

// すでにある写真の一覧用の小さな写真(サムネイル)を作る(2026-12-03 発注者 案A)。管理者(user_management:write)だけ。
// - GET  … サムネイルの無い写真(元の写真が /uploads にあるもの)を id の順に少しずつ返す。kind が無ければ種類ごとの残りの数。
// - POST … ブラウザが作ったサムネイルを1枚受け取り、まだ無い写真にだけ付ける(上書きしない)。
// 写真の中身・ファイル名・URL は記録に出さない。

const NO_STORE = { "Cache-Control": "no-store" };

async function requireAdmin() {
  const session = await getApiSession();
  if (!hasPermission(await getUserPermissions(session.id), "user_management", "write")) {
    throw new ApiError(403, "管理者だけが使えます", "FORBIDDEN");
  }
  return session;
}

/** サムネイルが無く、元の写真が自分たちの置き場にある写真。 */
const MISSING = { thumbnailUrl: null, fileUrl: { startsWith: "/uploads/" } };

function tableOf(kind: ThumbnailBackfillKind) {
  return kind === "property" ? "property_photos" : kind === "building" ? "building_photos" : "field_survey_pin_photos";
}

async function countMissing(kind: ThumbnailBackfillKind): Promise<number> {
  if (kind === "property") return prisma.propertyPhoto.count({ where: MISSING });
  if (kind === "building") return prisma.buildingPhoto.count({ where: MISSING });
  return prisma.fieldSurveyPinPhoto.count({ where: MISSING });
}

/**
 * サムネイルの無い写真を id の順に少しずつ。返す fileUrl は、確かめた保存名から組み立て直した `/uploads/<key>` だけ
 * (DB の生の URL をブラウザに取りに行かせない)。自分の置き場の外・名前の形が違う行は、続きの位置(id)だけ返して飛ばす。
 */
async function listMissing(kind: ThumbnailBackfillKind, after: string | null): Promise<{ id: string; fileUrl: string | null }[]> {
  const where = after ? { ...MISSING, id: { gt: after } } : MISSING;
  const base = { where, orderBy: { id: "asc" as const }, take: PHOTO_THUMBNAIL_BACKFILL_BATCH };
  const rows: { id: string; fileUrl: string; parentId: string }[] =
    kind === "property"
      ? (await prisma.propertyPhoto.findMany({ ...base, select: { id: true, fileUrl: true, propertyId: true } })).map((r) => ({ id: r.id, fileUrl: r.fileUrl, parentId: r.propertyId }))
      : kind === "building"
        ? (await prisma.buildingPhoto.findMany({ ...base, select: { id: true, fileUrl: true, buildingId: true } })).map((r) => ({ id: r.id, fileUrl: r.fileUrl, parentId: r.buildingId }))
        : (await prisma.fieldSurveyPinPhoto.findMany({ ...base, select: { id: true, fileUrl: true, pinId: true } })).map((r) => ({ id: r.id, fileUrl: r.fileUrl, parentId: r.pinId }));
  return rows.map((r) => {
    const key = extractStorageKeyFromUrl(r.fileUrl);
    return { id: r.id, fileUrl: key && isUnderOwnPhotoPrefix(kind, r.parentId, key) ? `/uploads/${key}` : null };
  });
}

/** 写真の行と、その持ち主(物件・棟・ピン)の id。 */
async function findPhoto(kind: ThumbnailBackfillKind, id: string): Promise<{ fileUrl: string; thumbnailUrl: string | null; parentId: string } | null> {
  if (kind === "property") {
    const r = await prisma.propertyPhoto.findUnique({ where: { id }, select: { fileUrl: true, thumbnailUrl: true, propertyId: true } });
    return r && { fileUrl: r.fileUrl, thumbnailUrl: r.thumbnailUrl, parentId: r.propertyId };
  }
  if (kind === "building") {
    const r = await prisma.buildingPhoto.findUnique({ where: { id }, select: { fileUrl: true, thumbnailUrl: true, buildingId: true } });
    return r && { fileUrl: r.fileUrl, thumbnailUrl: r.thumbnailUrl, parentId: r.buildingId };
  }
  const r = await prisma.fieldSurveyPinPhoto.findUnique({ where: { id }, select: { fileUrl: true, thumbnailUrl: true, pinId: true } });
  return r && { fileUrl: r.fileUrl, thumbnailUrl: r.thumbnailUrl, parentId: r.pinId };
}

/** まだサムネイルが無いときだけ付ける(ほかの人が先に付けていたら 0)。 */
async function attachIfMissing(kind: ThumbnailBackfillKind, id: string, thumbnailUrl: string): Promise<number> {
  const args = { where: { id, thumbnailUrl: null }, data: { thumbnailUrl } };
  if (kind === "property") return (await prisma.propertyPhoto.updateMany(args)).count;
  if (kind === "building") return (await prisma.buildingPhoto.updateMany(args)).count;
  return (await prisma.fieldSurveyPinPhoto.updateMany(args)).count;
}

export async function GET(request: NextRequest) {
  try {
    await requireAdmin();
    const searchParams = new URL(request.url).searchParams;
    const kind = searchParams.get("kind");
    if (kind === null) {
      const [property, building, pin] = await Promise.all([countMissing("property"), countMissing("building"), countMissing("pin")]);
      return NextResponse.json({ data: { counts: { property, building, pin } } }, { headers: NO_STORE });
    }
    if (!isThumbnailBackfillKind(kind)) throw new ApiError(422, "種類が正しくありません", "VALIDATION_ERROR");
    const after = searchParams.get("after");
    if (after !== null && !/^[0-9a-f-]{36}$/i.test(after)) throw new ApiError(422, "続きの位置が正しくありません", "VALIDATION_ERROR");
    const items = await listMissing(kind, after);
    return NextResponse.json({ data: { items } }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await requireAdmin();
    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.includes("multipart/form-data")) {
      throw new ApiError(415, "multipart/form-data で送信してください", "UNSUPPORTED_MEDIA_TYPE");
    }
    const formData = await request.formData();
    const kind = formData.get("kind");
    const id = formData.get("id");
    if (typeof kind !== "string" || !isThumbnailBackfillKind(kind)) throw new ApiError(422, "種類が正しくありません", "VALIDATION_ERROR");
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(422, "写真の指定が正しくありません", "VALIDATION_ERROR");

    const photo = await findPhoto(kind, id);
    if (!photo) throw new ApiError(404, "写真が見つかりません", "NOT_FOUND");
    if (photo.thumbnailUrl !== null) return NextResponse.json({ data: { status: "skipped" } }, { headers: NO_STORE });
    const originalKey = extractStorageKeyFromUrl(photo.fileUrl);
    // ⚠元の写真がこの行自身の置き場に無い行(昔の入口で他人のファイルの URL を登録した行)には作らない。
    //   作ると、守られた画像の縮小コピーが「見てはいけない」判定を通らずに出てしまう(社内点検 P2)。
    if (!originalKey || !isUnderOwnPhotoPrefix(kind, photo.parentId, originalKey)) {
      return NextResponse.json({ data: { status: "skipped" } }, { headers: NO_STORE });
    }

    const buffer = await readUploadedThumbnail(formData.get(PHOTO_THUMBNAIL_FIELD));
    if (!buffer) throw new ApiError(422, "サムネイルの画像が正しくありません", "VALIDATION_ERROR");
    const thumbnailUrl = await storeThumbnailBuffer(buffer, originalKey, getStorage(), "POST /api/admin/photo-thumbnails");
    if (!thumbnailUrl) throw new ApiError(500, "サムネイルを保存できませんでした", "STORAGE_ERROR");
    const updated = await attachIfMissing(kind, id, thumbnailUrl);
    if (updated === 0) {
      // 保存名は元の写真から決まる(同時に作っても同じ名前)ので、ほかの人に先を越されただけならファイルは消さない。
      // 途中で写真そのものが消えていたら、作ったサムネイルは持ち主がいないので消す。
      if ((await findPhoto(kind, id)) === null) {
        const thumbKey = extractStorageKeyFromUrl(thumbnailUrl);
        if (thumbKey) await getStorage().delete(thumbKey).catch(() => console.error("[photo_thumbnail] orphan cleanup failed"));
      }
      return NextResponse.json({ data: { status: "skipped" } }, { headers: NO_STORE });
    }

    await writeAuditLog({ userId: session.id, action: "photo_thumbnail_backfill", targetTable: tableOf(kind), targetId: id });
    return NextResponse.json({ data: { status: "saved" } }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}
