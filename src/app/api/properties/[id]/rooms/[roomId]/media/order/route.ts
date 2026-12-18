/**
 * 部屋の写真と動画の並び順を変える(「間取り・3D」タブ 第3弾・2026-12-18 発注者)。
 * PUT { fileIds: [上からの順に、部屋の写真・動画の id を全部] } → 部屋を返す。
 * ほかの人が足した・消したあとで数が合わなければ 409(画面は読み直す)。監査=room_media_reorder(数だけ)。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { ROOM_FILE_KIND } from "@/lib/rooms/constants";
import { firstIssueMessage, reorderMediaSchema } from "@/lib/rooms/input";
import { isUuid, loadRoomDto, requireRoomProperty, roomNotFound } from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; roomId: string }> };

export async function PUT(request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    const parsed = reorderMediaSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ApiError(422, firstIssueMessage(parsed.error), "VALIDATION_ERROR");
    const { fileIds } = parsed.data;

    await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();
      const current = await tx.propertyRoomFile.findMany({
        where: { roomId, kind: { in: [ROOM_FILE_KIND.photo, ROOM_FILE_KIND.video] } },
        select: { id: true },
      });
      const have = new Set(current.map((f) => f.id.toLowerCase()));
      if (have.size !== fileIds.length || fileIds.some((f) => !have.has(f))) {
        throw new ApiError(409, "ほかの操作で写真・動画が変わりました。画面を読み直してから並べ直してください", "CONFLICT");
      }
      for (const [index, fileId] of fileIds.entries()) {
        await tx.propertyRoomFile.update({ where: { id: fileId }, data: { sortOrder: index } });
      }
      await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
    });

    await writeAuditLog({
      userId: session.id,
      action: "room_media_reorder",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId: id, count: fileIds.length },
    });
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto });
  } catch (error) {
    return handleApiError(error);
  }
}
