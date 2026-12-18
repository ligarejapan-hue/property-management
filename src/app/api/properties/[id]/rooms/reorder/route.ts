/**
 * 部屋の並び順を変える(「間取り・3D」タブ・2026-12-18 発注者)。
 * PUT { roomIds: [...] } = この物件の部屋を全部、上から並べた順に。足りない・余分がある → 409(画面を読み込み直す)。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { firstIssueMessage, reorderRoomsSchema } from "@/lib/rooms/input";
import { loadRooms, requireRoomProperty } from "@/lib/rooms/server";

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { session } = await requireRoomProperty(id, "write");
    const parsed = reorderRoomsSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ApiError(422, firstIssueMessage(parsed.error), "VALIDATION_ERROR");
    const order = parsed.data.roomIds.map((roomId) => roomId.toLowerCase());

    await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const rooms = await tx.propertyRoom.findMany({ where: { propertyId: id }, select: { id: true } });
      const current = new Set(rooms.map((r) => r.id.toLowerCase()));
      if (current.size !== order.length || order.some((roomId) => !current.has(roomId))) {
        throw new ApiError(
          409,
          "ほかの操作で部屋が増えたか減りました。画面を読み込み直してから並べ替えてください",
          "CONFLICT",
        );
      }
      for (const [index, roomId] of order.entries()) {
        await tx.propertyRoom.update({ where: { id: roomId }, data: { sortOrder: index } });
      }
    });

    await writeAuditLog({
      userId: session.id,
      action: "room_reorder",
      targetTable: "properties",
      targetId: id,
      detail: { propertyId: id, count: order.length },
    });
    return apiResponse({ data: await loadRooms(id) });
  } catch (error) {
    return handleApiError(error);
  }
}
