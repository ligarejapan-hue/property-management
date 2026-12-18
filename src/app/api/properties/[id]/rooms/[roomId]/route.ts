/**
 * 部屋を直す・消す(「間取り・3D」タブ・2026-12-18 発注者)。
 * PATCH  { name?, areaSqm?(手で入力・null=面積を消す), areaFromPdf?(PDF から読み取った値のどれか) }
 * DELETE 部屋と、その部屋のファイルを全部消す(画面で確認を出してから呼ぶ)
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { ROOM_AREA_SOURCE, ROOM_FILE_KIND } from "@/lib/rooms/constants";
import { firstIssueMessage, updateRoomSchema } from "@/lib/rooms/input";
import { areaStringFromCents, centsFromAreaString, centsFromDecimal } from "@/lib/rooms/area";
import {
  deleteStorageKeysBestEffort,
  isUuid,
  loadRoomDto,
  requireRoomProperty,
  roomNotFound,
  storageKeysOfFiles,
} from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; roomId: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    const parsed = updateRoomSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ApiError(422, firstIssueMessage(parsed.error), "VALIDATION_ERROR");
    const body = parsed.data;

    await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();

      const data: { name?: string; areaSqm?: string | null; areaSource?: string | null } = {};
      if (body.name !== undefined) data.name = body.name;
      if (body.areaSqm !== undefined) {
        data.areaSqm = body.areaSqm === null ? null : areaStringFromCents(body.areaSqm);
        data.areaSource = body.areaSqm === null ? null : ROOM_AREA_SOURCE.manual;
      }
      if (body.areaFromPdf !== undefined) {
        const want = centsFromAreaString(body.areaFromPdf);
        const pdf = await tx.propertyRoomFile.findFirst({
          where: { roomId, kind: ROOM_FILE_KIND.floorplanPdf },
          select: { areaCandidates: true },
        });
        const candidates = (pdf?.areaCandidates ?? []).map((d) => centsFromDecimal(d));
        if (want === null || !candidates.includes(want)) {
          throw new ApiError(422, "間取り図の PDF から読み取った面積の中にありません", "VALIDATION_ERROR");
        }
        data.areaSqm = areaStringFromCents(want);
        data.areaSource = ROOM_AREA_SOURCE.pdf;
      }
      await tx.propertyRoom.update({ where: { id: roomId }, data });
    });

    await writeAuditLog({
      userId: session.id,
      action: "room_update",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: {
        propertyId: id,
        fields: [
          ...(body.name !== undefined ? ["name"] : []),
          ...(body.areaSqm !== undefined || body.areaFromPdf !== undefined ? ["area"] : []),
        ],
      },
    });
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();

    const files = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();
      const rows = await tx.propertyRoomFile.findMany({
        where: { roomId },
        select: { storageKey: true, thumbKey: true },
      });
      await tx.propertyRoom.delete({ where: { id: roomId } });
      return rows;
    });

    await deleteStorageKeysBestEffort(storageKeysOfFiles(files), "DELETE /api/properties/[id]/rooms/[roomId]");
    await writeAuditLog({
      userId: session.id,
      action: "room_delete",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId: id, fileCount: files.length },
    });
    return apiResponse({ message: "削除しました" });
  } catch (error) {
    return handleApiError(error);
  }
}
