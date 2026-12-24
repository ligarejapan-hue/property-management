import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions, handleApiError, apiResponse, ApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { getStorage, validateFile, ALLOWED_PHOTO_MIMES } from "@/lib/storage";
import { HEIF_UPLOAD_REJECTED_MESSAGE, isHeifUpload } from "@/lib/heic-photo-rules";
import { normalizeFileUrlsInRecord } from "@/lib/url-normalize";
import { photoStorageKeys, storeUploadedThumbnail } from "@/lib/photo-thumbnail-server";
import { ROTATE_CONFLICT_MESSAGE, ROTATE_SALES_SHEET_CONFLICT_MESSAGE, extensionForPhotoMime, isRotateDirection, rotationDegrees } from "@/lib/photo-rotate";
import { replaceDocumentImageSrc } from "@/lib/sales-sheet/replace-image-src";
import { isUnderOwnPhotoPrefix, thumbnailKeyFor } from "@/lib/photo-thumbnail-rules";
import { isStorageKeyStillReferenced } from "@/lib/attachment-cleanup";

const ROUTE = "POST /api/properties/[id]/photos/[photoId]/rotate";

/** 回した写真の形式(作り直すのは JPEG・PNG・WebP だけ)。 */
const ROTATED_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

/**
 * 画面の動きの改善 P7(M61): 物件の写真の向きを直す(2026-12-24 発注者承認)。
 *
 * ブラウザが90度回して作り直したファイル(file)と一覧用の小さな写真(thumbnail)を受け取り、
 * 写真の行はそのままでファイルだけを差し替える(説明・代表・並び順・共有リンクは変わらない)。
 *
 * - 守り: 写真の編集と同じ(物件の編集権限・現地担当は自分の物件だけ・親の物件行を先に押さえる)。
 * - 競合: 回す前のファイル(expectedFileUrl)と今のファイルが違えば 409(上書きしない)。
 * - 新しいファイルは新しい保存名で置く(同じ名前に上書きしない=/uploads の ETag の前提・途中で失敗しても元の写真が残る)。
 * - もう作ってある、この物件の販売図面の同じ写真も新しいほうへ書き換える(写真の行と同じ取引の中で)。
 * - 古いファイルは、差し替えが成功したあとで消す(失敗は残るだけ=DB が正)。
 * - AuditLog: どの物件のどの写真を何度回したかだけ(ファイル名・中身は残さない)。
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; photoId: string }> },
) {
  try {
    const { id, photoId } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);
    if (!hasPermission(permissions, "property", "write")) {
      throw new ApiError(403, "物件編集の権限がありません", "FORBIDDEN");
    }

    const photo = await prisma.propertyPhoto.findUnique({
      where: { id: photoId },
      include: { property: { select: { createdBy: true, assignedTo: true } } },
    });
    if (!photo || photo.propertyId !== id) {
      throw new ApiError(404, "写真が見つかりません", "NOT_FOUND");
    }
    if (!canAccessPropertyRecord(session, photo.property)) {
      throw new ApiError(403, "この写真を編集する権限がありません", "FORBIDDEN");
    }

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.includes("multipart/form-data")) {
      throw new ApiError(422, "ファイルが必要です", "VALIDATION_ERROR");
    }
    const formData = await request.formData();
    const direction = formData.get("direction");
    if (!isRotateDirection(direction)) {
      throw new ApiError(422, "回す向きが正しくありません", "VALIDATION_ERROR");
    }
    const storage = getStorage();
    const expected = formData.get("expectedFileUrl");
    const currentKey = storage.keyFromUrl(photo.fileUrl);
    if (typeof expected !== "string" || !currentKey || storage.keyFromUrl(expected) !== currentKey) {
      throw new ApiError(409, ROTATE_CONFLICT_MESSAGE, "CONFLICT");
    }
    // ⚠セキュリティ点検: 昔の「URL だけで登録する」入口では、この物件の写真の置き場の外(ほかの書類など)を指す行を
    //   作れた。そういう行は回さない(回すと古いファイル=ほかの記録のファイルを消せてしまう・販売図面の書き換えも外のファイルに及ぶ)。
    if (!isUnderOwnPhotoPrefix("property", id, currentKey)) {
      throw new ApiError(422, "この写真は向きを直せません(古い方法で登録された写真です)", "VALIDATION_ERROR");
    }
    const file = formData.get("file");
    if (!file || !(file instanceof Blob)) {
      throw new ApiError(422, "ファイルが必要です", "VALIDATION_ERROR");
    }
    const mimeType = file.type || "image/jpeg";
    if (!ROTATED_MIMES.has(mimeType)) {
      throw new ApiError(422, "この形式の写真は保存できません", "VALIDATION_ERROR");
    }
    const validationError = validateFile(file.size, mimeType, ALLOWED_PHOTO_MIMES);
    if (validationError) {
      throw new ApiError(422, validationError, "VALIDATION_ERROR");
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    if (isHeifUpload({ type: mimeType, name: "photo", head: buffer.subarray(0, 16) })) {
      throw new ApiError(422, HEIF_UPLOAD_REJECTED_MESSAGE, "VALIDATION_ERROR");
    }

    // 新しい保存名で置く(randomUUID 入り=同じ名前を使い回さない)。
    const key = `properties/${id}/photos/${Date.now()}-${randomUUID()}.${extensionForPhotoMime(mimeType)}`;
    const uploaded = await storage.upload(buffer, { key, mimeType, fileName: photo.fileName });
    const newKey = uploaded.key || key;
    const newFileUrl = `/uploads/${newKey}`;
    const newThumbnailUrl = await storeUploadedThumbnail(formData, newKey, storage, ROUTE);
    const newKeys = newThumbnailUrl ? [newKey, thumbnailKeyFor(newKey)] : [newKey];

    // 古いファイル(元の写真とサーバーが作った小さな写真)→ 新しいファイル。販売図面の書き換えに使う。
    const oldKeys = photoStorageKeys(photo);
    const replacements = new Map<string, string>([[currentKey, newFileUrl]]);
    for (const k of oldKeys) {
      if (k !== currentKey) replacements.set(k, newThumbnailUrl ?? newFileUrl);
    }

    let updated;
    let sheetsUpdated = 0;
    try {
      updated = await prisma.$transaction(async (tx) => {
        await lockPropertyRecordForWrite(tx, id, session);
        const applied = await tx.propertyPhoto.updateMany({
          where: { id: photoId, propertyId: id, fileUrl: photo.fileUrl },
          data: { fileUrl: newFileUrl, thumbnailUrl: newThumbnailUrl, fileSize: buffer.length, mimeType },
        });
        if (applied.count === 0) {
          // 途中でほかの人が回した・消した。
          throw new ApiError(409, ROTATE_CONFLICT_MESSAGE, "CONFLICT");
        }
        const designs = await tx.salesSheetDesign.findMany({
          where: { propertyId: id },
          select: { id: true, document: true, updatedAt: true },
        });
        for (const d of designs) {
          const r = replaceDocumentImageSrc(d.document, replacements, (u) => storage.keyFromUrl(u));
          if (!r.changed) continue;
          // ⚠販売図面の保存は物件行の鍵を取らない=読んでから書くまでの間に保存されうる。保存と同じ
          //   「最後に保存した時刻」の確かめで書き、変わっていたら回すのを全部取りやめる(@codex #909 P2)。
          const written = await tx.salesSheetDesign.updateMany({
            where: { id: d.id, propertyId: id, updatedAt: d.updatedAt },
            data: { document: r.document as object, updatedBy: session.id },
          });
          if (written.count === 0) {
            throw new ApiError(409, ROTATE_SALES_SHEET_CONFLICT_MESSAGE, "CONFLICT");
          }
          sheetsUpdated += 1;
        }
        return tx.propertyPhoto.findUnique({
          where: { id: photoId },
          include: { photographer: { select: { id: true, name: true } } },
        });
      });
    } catch (err) {
      // 差し替えなかった=新しく置いたファイルは使われない。片付ける(失敗は残るだけ)。
      for (const k of newKeys) {
        await storage.delete(k).catch(() => undefined);
      }
      throw err;
    }

    for (const k of oldKeys) {
      try {
        // 同じファイルをほかの記録(写真・棟の写真・現地の写真・添付)がまだ指していれば残す(@codex #909 P2)。
        //   写真の登録は昔の入口で好きな URL を入れられたため、同じファイルを2つの行が指していることがある。
        // ⚠消すのはこの物件の写真の置き場の中だけ(上の確かめと二重に守る)。
        if (!isUnderOwnPhotoPrefix("property", id, k)) continue;
        if (await isStorageKeyStillReferenced(k)) continue;
        await storage.delete(k);
      } catch (err) {
        console.error("[photo_rotate] storage.delete failed", {
          route: ROUTE,
          photoId,
          propertyId: id,
          errorName: err instanceof Error ? err.name : "Unknown",
        });
      }
    }

    await writeAuditLog({
      userId: session.id,
      action: "photo_rotate",
      targetTable: "property_photos",
      targetId: photoId,
      detail: { propertyId: id, degrees: rotationDegrees(direction), salesSheets: sheetsUpdated },
    });

    return apiResponse({ data: updated ? normalizeFileUrlsInRecord(updated) : null });
  } catch (error) {
    return handleApiError(error);
  }
}
