/**
 * 部屋の 3D を消す(送っている途中のものの取り消しも)(「間取り・3D」タブ 第2弾・2026-12-18 発注者)。
 * DELETE → 部屋を返す。行を消してから、置き場の分けた全部を消す。
 *   ?upload=1 = 送っている途中のものだけ取り消す(画面の後始末用: 「送り終える」の返事が途中で消えても、できあがった 3D は消さない)。
 * 監査=room_model_delete(できあがった 3D を消したときだけ・取り消しは記録しない)。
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
const ROUTE = "DELETE /api/properties/[id]/rooms/[roomId]/models/[fileId]";

function modelNotFound(): ApiError {
  return new ApiError(404, "3D が見つかりません(ほかの操作で削除された可能性があります)", "NOT_FOUND");
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId, fileId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    if (!isUuid(fileId)) throw modelNotFound();
    const uploadOnly = request.nextUrl?.searchParams.get("upload") === "1";

    const row = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();
      const file = await tx.propertyRoomFile.findFirst({
        where: {
          id: fileId,
          roomId,
          kind: uploadOnly ? ROOM_FILE_KIND.modelUpload : { in: [ROOM_FILE_KIND.model, ROOM_FILE_KIND.modelUpload] },
        },
        select: FILE_KEYS_SELECT,
      });
      if (!file) throw modelNotFound();
      await tx.propertyRoomFile.delete({ where: { id: fileId } });
      if (file.kind === ROOM_FILE_KIND.model) {
        await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
      }
      return file;
    });

    await deleteStorageKeysBestEffort(storageKeysOfFiles([row]), ROUTE);
    if (row.kind === ROOM_FILE_KIND.model) {
      await writeAuditLog({
        userId: session.id,
        action: "room_model_delete",
        targetTable: "property_rooms",
        targetId: roomId,
        detail: { propertyId: id, fileId },
      });
    }
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto });
  } catch (error) {
    return handleApiError(error);
  }
}
