/**
 * 部屋の間取り図(PanoRoom で書き出した PDF・1部屋に1つ・2026-12-18 発注者)。
 * PUT    multipart { file: PDF } = 入れる/差し替える。文字から面積を読み取る(「22.95 m2」など)。
 *        ページの画像は、このあと画面が1ページずつ pages に送る(ブラウザで PDF を画像にする)。
 * DELETE 間取り図(PDF とページの画像)を消す。
 *
 * 面積: 部屋の面積が「手で入力」でなければ、読み取った値のいちばん大きいものにする(読み取れなければ空に)。
 * ⚠PDF は 20MB まで受ける=10MB で切る proxy の外(src/proxy.ts の LARGE_UPLOAD_API_PATTERN)。
 *   本文を読む前にログインと Content-Length を確かめる。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { assertImportMultipartBodySize } from "@/lib/import-body-size";
import { isPdfBuffer } from "@/lib/pdf-extract";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { getStorage } from "@/lib/storage";
import { areaStringFromCents, extractAreaCandidates } from "@/lib/rooms/area";
import {
  MAX_FLOORPLAN_PAGES,
  MAX_FLOORPLAN_PDF_BYTES,
  ROOM_AREA_SOURCE,
  ROOM_FILE_KIND,
} from "@/lib/rooms/constants";
import { readFloorplanPdf } from "@/lib/rooms/pdf-read";
import {
  deleteStorageKeysBestEffort,
  isUuid,
  loadRoomDto,
  requireRoomProperty,
  roomNotFound,
  roomStorageKey,
  storageKeysOfFiles,
  assertRoomStorageQuota,
  FILE_KEYS_SELECT,
  type FileKeysRow,
} from "@/lib/rooms/server";
import { safeUploadFileName } from "@/lib/rooms/file-name";

type Ctx = { params: Promise<{ id: string; roomId: string }> };
const ROUTE = "PUT /api/properties/[id]/rooms/[roomId]/floorplan";

export async function PUT(request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    assertImportMultipartBodySize(request, MAX_FLOORPLAN_PDF_BYTES);
    const exists = await prisma.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
    if (!exists) throw roomNotFound();

    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof Blob) || file.size === 0) {
      throw new ApiError(422, "PDF のファイルを選んでください", "VALIDATION_ERROR");
    }
    if (file.size > MAX_FLOORPLAN_PDF_BYTES) {
      throw new ApiError(422, `間取り図の PDF は ${MAX_FLOORPLAN_PDF_BYTES / 1024 / 1024}MB までです`, "VALIDATION_ERROR");
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    if (!isPdfBuffer(buffer)) {
      throw new ApiError(422, "PDF ではありません。PanoRoom で書き出した PDF を選んでください", "VALIDATION_ERROR");
    }

    let read: { text: string; pageCount: number };
    try {
      read = await readFloorplanPdf(buffer);
    } catch {
      throw new ApiError(
        422,
        "PDF を読み取れませんでした(壊れているか、パスワードが付いています)",
        "VALIDATION_ERROR",
      );
    }
    if (read.pageCount < 1) {
      throw new ApiError(422, "PDF のページを数えられませんでした", "VALIDATION_ERROR");
    }
    if (read.pageCount > MAX_FLOORPLAN_PAGES) {
      throw new ApiError(422, `間取り図の PDF は ${MAX_FLOORPLAN_PAGES} ページまでです`, "VALIDATION_ERROR");
    }
    const candidates = extractAreaCandidates(read.text);
    const fileName = safeUploadFileName(file instanceof File ? file.name : "", "floorplan.pdf");

    const storage = getStorage();
    const key = roomStorageKey(id, roomId, "pdf");
    const stored = await storage.upload(buffer, { key, mimeType: "application/pdf", fileName });
    const storedKey = stored.key || key;

    let oldFiles: FileKeysRow[];
    let replaced = false;
    try {
      oldFiles = await prisma.$transaction(async (tx) => {
        await lockPropertyRecordForWrite(tx, id, session);
        const room = await tx.propertyRoom.findFirst({
          where: { id: roomId, propertyId: id },
          select: { id: true, areaSource: true },
        });
        if (!room) throw roomNotFound();
        const old = await tx.propertyRoomFile.findMany({
          where: { roomId, kind: { in: [ROOM_FILE_KIND.floorplanPdf, ROOM_FILE_KIND.floorplanPage] } },
          select: { id: true, ...FILE_KEYS_SELECT },
        });
        // 物件の部屋のファイルの合計 3GB(差し替えで消える今の間取り図は数えない・@codex #853)。
        await assertRoomStorageQuota(tx, id, buffer.length, old.map((f) => f.id));
        if (old.length > 0) {
          await tx.propertyRoomFile.deleteMany({ where: { id: { in: old.map((f) => f.id) } } });
        }
        await tx.propertyRoomFile.create({
          data: {
            roomId,
            propertyId: id,
            kind: ROOM_FILE_KIND.floorplanPdf,
            storageKey: storedKey,
            fileName,
            fileSize: buffer.length,
            mimeType: "application/pdf",
            pageCount: read.pageCount,
            areaCandidates: candidates.map(areaStringFromCents),
            createdById: session.id,
          },
        });
        if (room.areaSource !== ROOM_AREA_SOURCE.manual) {
          const best = candidates[0];
          await tx.propertyRoom.update({
            where: { id: roomId },
            data:
              best === undefined
                ? { areaSqm: null, areaSource: null }
                : { areaSqm: areaStringFromCents(best), areaSource: ROOM_AREA_SOURCE.pdf },
          });
        } else {
          await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
        }
        return old;
      });
      replaced = oldFiles.length > 0;
    } catch (error) {
      await deleteStorageKeysBestEffort([storedKey], ROUTE);
      throw error;
    }

    await deleteStorageKeysBestEffort(storageKeysOfFiles(oldFiles), ROUTE);
    await writeAuditLog({
      userId: session.id,
      action: "room_floorplan_upload",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId: id, pageCount: read.pageCount, areaCount: candidates.length, replaced },
    });
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto }, 201);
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
      const room = await tx.propertyRoom.findFirst({
        where: { id: roomId, propertyId: id },
        select: { id: true, areaSource: true },
      });
      if (!room) throw roomNotFound();
      const rows = await tx.propertyRoomFile.findMany({
        where: { roomId, kind: { in: [ROOM_FILE_KIND.floorplanPdf, ROOM_FILE_KIND.floorplanPage] } },
        select: { id: true, ...FILE_KEYS_SELECT },
      });
      if (rows.length === 0) throw new ApiError(404, "間取り図が見つかりません", "NOT_FOUND");
      await tx.propertyRoomFile.deleteMany({ where: { id: { in: rows.map((f) => f.id) } } });
      // PDF から読み取った面積は、もとの PDF が無くなったら消す(手で入れた面積は残す)。
      await tx.propertyRoom.update({
        where: { id: roomId },
        data: room.areaSource === ROOM_AREA_SOURCE.pdf ? { areaSqm: null, areaSource: null } : { updatedAt: new Date() },
      });
      return rows;
    });

    await deleteStorageKeysBestEffort(storageKeysOfFiles(files), "DELETE /api/properties/[id]/rooms/[roomId]/floorplan");
    await writeAuditLog({
      userId: session.id,
      action: "room_floorplan_delete",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId: id, fileCount: files.length },
    });
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto });
  } catch (error) {
    return handleApiError(error);
  }
}
