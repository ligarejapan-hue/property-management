/**
 * 物件の部屋(「間取り・3D」タブ・2026-12-18 発注者)。
 * GET  一覧(部屋・間取り図・面積の合計)
 * POST 部屋を足す(JSON: { name?, areaSqm? })
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { MAX_ROOMS_PER_PROPERTY, ROOM_AREA_SOURCE } from "@/lib/rooms/constants";
import { createRoomSchema, firstIssueMessage } from "@/lib/rooms/input";
import { loadRoomDto, loadRooms, requireRoomProperty } from "@/lib/rooms/server";
import { areaStringFromCents } from "@/lib/rooms/area";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    await requireRoomProperty(id, "read");
    return apiResponse({ data: await loadRooms(id) });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { session } = await requireRoomProperty(id, "write");
    const parsed = createRoomSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ApiError(422, firstIssueMessage(parsed.error), "VALIDATION_ERROR");
    const cents = parsed.data.areaSqm ?? null;

    const room = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const count = await tx.propertyRoom.count({ where: { propertyId: id } });
      if (count >= MAX_ROOMS_PER_PROPERTY) {
        throw new ApiError(422, `1つの物件の部屋は${MAX_ROOMS_PER_PROPERTY}までです`, "VALIDATION_ERROR");
      }
      const max = await tx.propertyRoom.aggregate({ where: { propertyId: id }, _max: { sortOrder: true } });
      return tx.propertyRoom.create({
        data: {
          propertyId: id,
          name: parsed.data.name ?? "",
          areaSqm: cents === null ? null : areaStringFromCents(cents),
          areaSource: cents === null ? null : ROOM_AREA_SOURCE.manual,
          sortOrder: (max._max.sortOrder ?? -1) + 1,
          createdById: session.id,
        },
        select: { id: true },
      });
    });

    await writeAuditLog({
      userId: session.id,
      action: "room_create",
      targetTable: "property_rooms",
      targetId: room.id,
      detail: { propertyId: id, hasArea: cents !== null },
    });
    return apiResponse({ data: await loadRoomDto(room.id) }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
