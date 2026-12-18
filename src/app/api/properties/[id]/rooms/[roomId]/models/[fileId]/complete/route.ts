/**
 * 3D を送り終えた(「間取り・3D」タブ 第2弾・2026-12-18 発注者)。
 * POST → 分けた全部が届いて大きさが合うかを確かめ、「送っている途中」から「3D」に変える。部屋を返す。
 * 監査=room_model_upload(形式と大きさだけ・ファイル名は入れない)。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { getStorage } from "@/lib/storage";
import { ROOM_FILE_KIND, chunkCountFor, expectedChunkLength, roomModelFormatFromName } from "@/lib/rooms/constants";
import { chunkKey, isUuid, loadRoomDto, requireRoomProperty, roomNotFound } from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; roomId: string; fileId: string }> };

function uploadNotFound(): ApiError {
  return new ApiError(404, "送っている途中の 3D が見つかりません(取り消されたか、時間がたちすぎました)", "NOT_FOUND");
}

export async function POST(_request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId, fileId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    if (!isUuid(fileId)) throw uploadNotFound();
    const upload = await prisma.propertyRoomFile.findFirst({
      where: { id: fileId, roomId, propertyId: id, kind: ROOM_FILE_KIND.modelUpload },
      select: { storageKey: true, fileSize: true, fileName: true },
    });
    if (!upload) throw uploadNotFound();

    // 全部届いたか(1つずつ読む=全部をメモリに読まない)。
    const storage = getStorage();
    const count = chunkCountFor(upload.fileSize);
    for (let i = 0; i < count; i++) {
      const read = await storage.read(chunkKey(upload.storageKey, i));
      if (!read || read.body.length !== expectedChunkLength(upload.fileSize, i)) {
        throw new ApiError(
          409,
          `届いていない部分があります(${i + 1}/${count})。もう一度入れ直してください`,
          "UPLOAD_INCOMPLETE",
        );
      }
    }

    await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const res = await tx.propertyRoomFile.updateMany({
        where: { id: fileId, roomId, propertyId: id, kind: ROOM_FILE_KIND.modelUpload },
        data: { kind: ROOM_FILE_KIND.model },
      });
      if (res.count !== 1) throw uploadNotFound();
      await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
    });

    await writeAuditLog({
      userId: session.id,
      action: "room_model_upload",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId: id, fileId, format: roomModelFormatFromName(upload.fileName), fileSize: upload.fileSize },
    });
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto });
  } catch (error) {
    return handleApiError(error);
  }
}
