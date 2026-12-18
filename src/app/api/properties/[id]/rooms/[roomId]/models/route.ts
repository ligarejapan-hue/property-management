/**
 * 部屋の 3D を送り始める(「間取り・3D」タブ 第2弾・2026-12-18 発注者)。
 * POST { fileName, fileSize } → { id, chunkSize, chunkCount }
 *   このあと画面が chunks/[index] に 8MB ずつ送り、最後に complete を呼ぶ。
 *   形式=GLB・USDZ・PLY・SPZ(1つ 300MB まで)・1部屋 10個まで・1物件の部屋のファイルの合計 3GB まで。
 *   送っている途中のまま 1日たったもの(この物件の分)はここで掃除する。
 * ⚠ログ・監査にファイル名は出さない。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import {
  MAX_MODELS_PER_ROOM,
  MAX_PROPERTY_ROOM_BYTES,
  ROOM_FILE_KIND,
  ROOM_MODEL_FORMATS,
  ROOM_UPLOAD_CHUNK_BYTES,
  ROOM_UPLOAD_STALE_MS,
  chunkCountFor,
  formatBytes,
  roomModelFormatFromName,
} from "@/lib/rooms/constants";
import { safeUploadFileName } from "@/lib/rooms/file-name";
import { firstIssueMessage, startModelUploadSchema } from "@/lib/rooms/input";
import {
  FILE_KEYS_SELECT,
  deleteStorageKeysBestEffort,
  isUuid,
  requireRoomProperty,
  roomNotFound,
  roomStorageKey,
  storageKeysOfFiles,
  type FileKeysRow,
} from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; roomId: string }> };
const ROUTE = "POST /api/properties/[id]/rooms/[roomId]/models";

export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    const parsed = startModelUploadSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ApiError(422, firstIssueMessage(parsed.error), "VALIDATION_ERROR");
    const { fileSize } = parsed.data;
    const format = roomModelFormatFromName(parsed.data.fileName);
    if (!format) throw new ApiError(422, "入れられない形式です", "VALIDATION_ERROR");
    const fileName = safeUploadFileName(parsed.data.fileName, `model.${format}`);
    // 名前を整えたあとも拡張子が残っていること(形式は名前の拡張子で決める)。
    if (roomModelFormatFromName(fileName) !== format) {
      throw new ApiError(422, "ファイル名が正しくありません", "VALIDATION_ERROR");
    }

    const { created, stale } = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();

      const staleRows: Array<FileKeysRow & { id: string }> = await tx.propertyRoomFile.findMany({
        where: {
          propertyId: id,
          kind: ROOM_FILE_KIND.modelUpload,
          createdAt: { lt: new Date(Date.now() - ROOM_UPLOAD_STALE_MS) },
        },
        select: { id: true, ...FILE_KEYS_SELECT },
      });
      if (staleRows.length > 0) {
        await tx.propertyRoomFile.deleteMany({ where: { id: { in: staleRows.map((r) => r.id) } } });
      }

      const count = await tx.propertyRoomFile.count({
        where: { roomId, kind: { in: [ROOM_FILE_KIND.model, ROOM_FILE_KIND.modelUpload] } },
      });
      if (count >= MAX_MODELS_PER_ROOM) {
        throw new ApiError(422, `3D は 1部屋 ${MAX_MODELS_PER_ROOM}個までです`, "VALIDATION_ERROR");
      }
      const used = await tx.propertyRoomFile.aggregate({ where: { propertyId: id }, _sum: { fileSize: true } });
      const usedBytes = Number(used._sum.fileSize ?? 0);
      if (usedBytes + fileSize > MAX_PROPERTY_ROOM_BYTES) {
        throw new ApiError(
          422,
          `この物件の部屋のファイルは合計 ${formatBytes(MAX_PROPERTY_ROOM_BYTES)} までです(今 ${formatBytes(usedBytes)})`,
          "VALIDATION_ERROR",
        );
      }

      const row = await tx.propertyRoomFile.create({
        data: {
          roomId,
          propertyId: id,
          kind: ROOM_FILE_KIND.modelUpload,
          storageKey: roomStorageKey(id, roomId, format),
          fileName,
          fileSize,
          mimeType: ROOM_MODEL_FORMATS[format].mimeType,
          createdById: session.id,
        },
        select: { id: true },
      });
      return { created: row, stale: staleRows };
    });

    await deleteStorageKeysBestEffort(storageKeysOfFiles(stale), ROUTE);
    return apiResponse(
      { data: { id: created.id, chunkSize: ROOM_UPLOAD_CHUNK_BYTES, chunkCount: chunkCountFor(fileSize) } },
      201,
    );
  } catch (error) {
    return handleApiError(error);
  }
}
