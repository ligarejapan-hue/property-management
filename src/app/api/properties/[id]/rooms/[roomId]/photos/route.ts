/**
 * 部屋の写真を入れる(「間取り・3D」タブ 第3弾・2026-12-18 発注者)。
 * POST multipart { file: JPEG/PNG/WebP(8MB まで), thumbnail?: 小さな JPEG(画面が作る) } → 部屋を返す。
 *   HEIC は画面が JPEG に変えてから送る(サーバーは HEIC を保存しない=今の写真と同じ)。
 *   写真の撮った場所は、今の写真と同じく保存のときには消さない(外に出すときに消す=発注者の決定)。縮小画像は付随情報を落とす。
 *   写真と動画は合わせて 1部屋 60個まで・物件の部屋のファイルの合計 3GB まで。
 * ⚠ログ・監査にファイル名は出さない。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { HEIF_UPLOAD_REJECTED_MESSAGE, isHeifUpload } from "@/lib/heic-photo-rules";
import { assertImportMultipartBodySize } from "@/lib/import-body-size";
import { PHOTO_THUMBNAIL_FIELD, PHOTO_THUMBNAIL_MAX_BYTES } from "@/lib/photo-thumbnail-rules";
import { readUploadedThumbnail } from "@/lib/photo-thumbnail-server";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { getStorage } from "@/lib/storage";
import { nextMediaSortOrder } from "@/lib/rooms/chunked";
import { MAX_MEDIA_PER_ROOM, MAX_ROOM_PHOTO_BYTES, ROOM_FILE_KIND } from "@/lib/rooms/constants";
import { safeUploadFileName } from "@/lib/rooms/file-name";
import {
  assertRoomStorageQuota,
  deleteStorageKeysBestEffort,
  isUuid,
  loadRoomDto,
  photoFormatOf,
  requireRoomProperty,
  roomNotFound,
  roomStorageKey,
} from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; roomId: string }> };
const ROUTE = "POST /api/properties/[id]/rooms/[roomId]/photos";

export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    assertImportMultipartBodySize(request, MAX_ROOM_PHOTO_BYTES + PHOTO_THUMBNAIL_MAX_BYTES);
    const exists = await prisma.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
    if (!exists) throw roomNotFound();

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof Blob) || file.size === 0) throw new ApiError(422, "写真のファイルを選んでください", "VALIDATION_ERROR");
    if (file.size > MAX_ROOM_PHOTO_BYTES) {
      throw new ApiError(422, `写真は 1枚 ${MAX_ROOM_PHOTO_BYTES / 1024 / 1024}MB までです`, "VALIDATION_ERROR");
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const rawName = file instanceof File ? file.name : "";
    if (isHeifUpload({ type: file.type, name: rawName, head: buffer.subarray(0, 16) })) {
      throw new ApiError(422, HEIF_UPLOAD_REJECTED_MESSAGE, "VALIDATION_ERROR");
    }
    const format = photoFormatOf(buffer);
    if (!format) throw new ApiError(422, "写真(JPEG・PNG・WebP)ではありません", "VALIDATION_ERROR");
    const thumb = await readUploadedThumbnail(form.get(PHOTO_THUMBNAIL_FIELD));
    const fileName = safeUploadFileName(rawName, `photo.${format.ext}`);

    const storage = getStorage();
    const stored: string[] = [];
    try {
      const key = roomStorageKey(id, roomId, format.ext);
      stored.push((await storage.upload(buffer, { key, mimeType: format.mimeType, fileName })).key || key);
      let thumbKey: string | null = null;
      if (thumb) {
        const k = roomStorageKey(id, roomId, "jpg");
        thumbKey = (await storage.upload(thumb, { key: k, mimeType: "image/jpeg", fileName: "thumb.jpg" })).key || k;
        stored.push(thumbKey);
      }
      // 縮小画像の分も含めた大きさ(合計の上限を数えるため)。
      const totalBytes = buffer.length + (thumb?.length ?? 0);
      const created = await prisma.$transaction(async (tx) => {
        await lockPropertyRecordForWrite(tx, id, session);
        const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
        if (!room) throw roomNotFound();
        const count = await tx.propertyRoomFile.count({
          where: { roomId, kind: { in: [ROOM_FILE_KIND.photo, ROOM_FILE_KIND.video, ROOM_FILE_KIND.videoUpload, ROOM_FILE_KIND.videoFinalizing] } },
        });
        if (count >= MAX_MEDIA_PER_ROOM) {
          throw new ApiError(422, `写真と動画は合わせて 1部屋 ${MAX_MEDIA_PER_ROOM}個までです`, "VALIDATION_ERROR");
        }
        await assertRoomStorageQuota(tx, id, totalBytes);
        const row = await tx.propertyRoomFile.create({
          data: {
            roomId,
            propertyId: id,
            kind: ROOM_FILE_KIND.photo,
            storageKey: stored[0],
            thumbKey,
            fileName,
            fileSize: totalBytes,
            mimeType: format.mimeType,
            sortOrder: await nextMediaSortOrder(tx, roomId),
            createdById: session.id,
          },
          select: { id: true },
        });
        await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
        return row;
      });
      await writeAuditLog({
        userId: session.id,
        action: "room_photo_upload",
        targetTable: "property_rooms",
        targetId: roomId,
        detail: { propertyId: id, fileId: created.id, mimeType: format.mimeType, fileSize: totalBytes },
      });
    } catch (error) {
      await deleteStorageKeysBestEffort(stored, ROUTE);
      throw error;
    }
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
