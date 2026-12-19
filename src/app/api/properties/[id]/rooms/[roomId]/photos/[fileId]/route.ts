/**
 * 部屋の写真を消す(「間取り・3D」タブ 第3弾・2026-12-18 発注者)。DELETE → 部屋を返す。
 * 行を消してから、写真と縮小画像を置き場から消す。監査=room_photo_delete(ファイル名は入れない)。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { ROOM_FILE_KIND } from "@/lib/rooms/constants";
import {
  FILE_KEYS_SELECT,
  deleteStorageKeysBestEffort,
  isUuid,
  loadRoomDto,
  requireRoomProperty,
  roomNotFound,
  storageKeysOfFiles,
} from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; roomId: string; fileId: string }> };

function photoNotFound(): ApiError {
  return new ApiError(404, "写真が見つかりません(ほかの操作で削除された可能性があります)", "NOT_FOUND");
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId, fileId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    if (!isUuid(fileId)) throw photoNotFound();
    const row = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();
      const file = await tx.propertyRoomFile.findFirst({
        where: { id: fileId, roomId, kind: ROOM_FILE_KIND.photo },
        select: FILE_KEYS_SELECT,
      });
      if (!file) throw photoNotFound();
      await tx.propertyRoomFile.delete({ where: { id: fileId } });
      await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
      return file;
    });
    await deleteStorageKeysBestEffort(storageKeysOfFiles([row]), "DELETE /api/properties/[id]/rooms/[roomId]/photos/[fileId]");
    await writeAuditLog({
      userId: session.id,
      action: "room_photo_delete",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId: id, fileId },
    });
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto });
  } catch (error) {
    return handleApiError(error);
  }
}
