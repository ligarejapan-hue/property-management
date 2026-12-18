/**
 * 3D の中身を 8MB ずつ受け取る(「間取り・3D」タブ 第2弾・2026-12-18 発注者)。
 * PUT 本文=そのままのバイト列(index は 0 から)。同じ index を送り直してもよい(上書き)。
 *   大きさは「全体の大きさ」から決まる(最後以外は 8MB ちょうど)。Content-Length が合わなければ本文を読まずに断る。
 *   0番目は先頭の印で形式を確かめる(GLB="glTF" など)。
 * ⚠8MB=proxy(10MB)と nginx(12MB)の内側=proxy の外に出さない。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { getStorage } from "@/lib/storage";
import { ROOM_FILE_KIND, ROOM_MODEL_FORMATS_LABEL, expectedChunkLength, roomModelFormatFromName } from "@/lib/rooms/constants";
import {
  chunkKey,
  deleteStorageKeysBestEffort,
  isModelHeader,
  isUuid,
  requireRoomProperty,
  roomNotFound,
} from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; roomId: string; fileId: string; index: string }> };
const ROUTE = "PUT /api/properties/[id]/rooms/[roomId]/models/[fileId]/chunks/[index]";

function uploadNotFound(): ApiError {
  return new ApiError(404, "送っている途中の 3D が見つかりません(取り消されたか、時間がたちすぎました)", "NOT_FOUND");
}

async function findUpload(id: string, roomId: string, fileId: string) {
  return prisma.propertyRoomFile.findFirst({
    where: { id: fileId, roomId, propertyId: id, kind: ROOM_FILE_KIND.modelUpload },
    select: { id: true, storageKey: true, fileSize: true, fileName: true },
  });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId, fileId, index: rawIndex } = await params;
    await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    if (!isUuid(fileId)) throw uploadNotFound();
    if (!/^\d{1,4}$/.test(rawIndex)) throw new ApiError(422, "何番目かが正しくありません", "VALIDATION_ERROR");
    const index = Number(rawIndex);

    const upload = await findUpload(id, roomId, fileId);
    if (!upload) throw uploadNotFound();
    const expected = expectedChunkLength(upload.fileSize, index);
    if (expected === null) throw new ApiError(422, "何番目かが正しくありません", "VALIDATION_ERROR");

    const header = request.headers.get("content-length");
    if (header === null || !/^\d+$/.test(header.trim())) {
      throw new ApiError(411, "Content-Length ヘッダが必要です", "LENGTH_REQUIRED");
    }
    if (Number(header.trim()) !== expected) {
      throw new ApiError(422, "送った大きさが合いません。もう一度入れ直してください", "VALIDATION_ERROR");
    }
    const body = Buffer.from(await request.arrayBuffer());
    if (body.length !== expected) {
      throw new ApiError(422, "送った大きさが合いません。もう一度入れ直してください", "VALIDATION_ERROR");
    }
    if (index === 0) {
      const format = roomModelFormatFromName(upload.fileName);
      if (!format || !isModelHeader(format, body)) {
        throw new ApiError(
          422,
          `ファイルの中身が形式と合いません。対応している形式: ${ROOM_MODEL_FORMATS_LABEL}`,
          "VALIDATION_ERROR",
        );
      }
    }

    const key = chunkKey(upload.storageKey, index);
    await getStorage().upload(body, { key, mimeType: "application/octet-stream", fileName: "chunk" });
    // 送っている間に取り消された(行が消えた)なら、置いたものを消す(取り消し側は commit の前に名前を拾い終えている)。
    // ⚠行が残っていれば消さない: 同じ番目の送り直しが「完了」のあとに届いても、完了した 3D の一部を消さない(中身は同じファイルの同じ部分)。
    const still = await prisma.propertyRoomFile.findFirst({ where: { id: fileId, propertyId: id }, select: { id: true } });
    if (!still) {
      await deleteStorageKeysBestEffort([key], ROUTE);
      throw uploadNotFound();
    }
    return apiResponse({ data: { index, size: body.length } });
  } catch (error) {
    return handleApiError(error);
  }
}
