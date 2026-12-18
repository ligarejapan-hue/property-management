/**
 * 大きなファイル(3D・動画)を 8MB ずつ分けて受け取る共通の処理(「間取り・3D」タブ 第2弾・第3弾)。
 * 道(route)は種類ごとに薄く分け、中身はここで共通にする:
 *   start    POST { fileName, fileSize } → { id, chunkSize, chunkCount }(送っている途中の行を作る)
 *   chunk    PUT  本文=そのままのバイト列(0番目は先頭の印で形式を確かめる)
 *   complete POST 全部届いたかを確かめ(動画は撮った場所を消し)、「送っている途中」から完成に変える
 *   remove   DELETE(?upload=1 は送っている途中のものだけ)
 * ⚠ログ・監査にファイル名は出さない。
 */
import type { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { getStorage } from "@/lib/storage";
import {
  MAX_MEDIA_PER_ROOM,
  MAX_MODELS_PER_ROOM,
  MAX_ROOM_MODEL_BYTES,
  MAX_ROOM_VIDEO_BYTES,
  MAX_VIDEO_MOOV_BYTES,
  ROOM_FILE_KIND,
  ROOM_MODEL_FORMATS,
  ROOM_MODEL_FORMATS_LABEL,
  ROOM_UPLOAD_CHUNK_BYTES,
  ROOM_UPLOAD_STALE_MS,
  ROOM_VIDEO_FORMATS,
  ROOM_VIDEO_FORMATS_LABEL,
  chunkCountFor,
  expectedChunkLength,
  roomModelFormatFromName,
  roomVideoFormatFromName,
} from "./constants";
import { safeUploadFileName } from "./file-name";
import {
  FILE_KEYS_SELECT,
  assertRoomStorageQuota,
  chunkKey,
  deleteStorageKeysBestEffort,
  isModelHeader,
  isUuid,
  loadRoomDto,
  requireRoomProperty,
  roomNotFound,
  roomStorageKey,
  storageKeysOfFiles,
  type FileKeysRow,
} from "./server";
import { LocationScanError, isVideoHeader, listBoxes, scrubMoovLocation, scrubTopLevelBox } from "./video-location";
import { z } from "zod";
import { firstIssueMessage } from "./input";

type CategoryConfig = {
  kind: string;
  uploadKind: string;
  /** 1部屋の数を数える種類と上限。 */
  countKinds: string[];
  maxPerRoom: number;
  maxBytes: number;
  /** 画面に出す名前(「3D」「動画」)。 */
  label: string;
  /** 「写真・動画は」など、数の上限の文の主語。 */
  countLabel: string;
  formatsLabel: string;
  formatOf: (fileName: string) => string | null;
  mimeOf: (format: string) => string;
  headerOk: (format: string, head: Buffer) => boolean;
  auditUpload: string;
  auditDelete: string;
};

export const CHUNKED_CATEGORIES = {
  model: {
    kind: ROOM_FILE_KIND.model,
    uploadKind: ROOM_FILE_KIND.modelUpload,
    countKinds: [ROOM_FILE_KIND.model, ROOM_FILE_KIND.modelUpload],
    maxPerRoom: MAX_MODELS_PER_ROOM,
    maxBytes: MAX_ROOM_MODEL_BYTES,
    label: "3D",
    countLabel: "3D は",
    formatsLabel: ROOM_MODEL_FORMATS_LABEL,
    formatOf: roomModelFormatFromName,
    mimeOf: (f) => ROOM_MODEL_FORMATS[f as keyof typeof ROOM_MODEL_FORMATS].mimeType,
    headerOk: (f, head) => isModelHeader(f as keyof typeof ROOM_MODEL_FORMATS, head),
    auditUpload: "room_model_upload",
    auditDelete: "room_model_delete",
  },
  video: {
    kind: ROOM_FILE_KIND.video,
    uploadKind: ROOM_FILE_KIND.videoUpload,
    countKinds: [ROOM_FILE_KIND.photo, ROOM_FILE_KIND.video, ROOM_FILE_KIND.videoUpload],
    maxPerRoom: MAX_MEDIA_PER_ROOM,
    maxBytes: MAX_ROOM_VIDEO_BYTES,
    label: "動画",
    countLabel: "写真と動画は合わせて",
    formatsLabel: ROOM_VIDEO_FORMATS_LABEL,
    formatOf: roomVideoFormatFromName,
    mimeOf: (f) => ROOM_VIDEO_FORMATS[f as keyof typeof ROOM_VIDEO_FORMATS].mimeType,
    headerOk: (_f, head) => isVideoHeader(head),
    auditUpload: "room_video_upload",
    auditDelete: "room_video_delete",
  },
} satisfies Record<string, CategoryConfig>;
export type ChunkedCategory = keyof typeof CHUNKED_CATEGORIES;

type RoomParams = { id: string; roomId: string };
type FileParams = RoomParams & { fileId: string };

function uploadNotFound(c: CategoryConfig): ApiError {
  return new ApiError(404, `送っている途中の${c.label}が見つかりません(取り消されたか、時間がたちすぎました)`, "NOT_FOUND");
}

/** 送り始めの入力(種類ごとの形式と上限)。 */
export function startUploadSchemaFor(category: ChunkedCategory) {
  return startSchema(CHUNKED_CATEGORIES[category]);
}

function startSchema(c: CategoryConfig) {
  return z
    .object({
      fileName: z
        .string()
        .min(1, { message: "ファイル名がありません" })
        .max(255, { message: "ファイル名が長すぎます" })
        .refine((n) => c.formatOf(n) !== null, { message: `入れられない形式です。対応している形式: ${c.formatsLabel}` }),
      fileSize: z
        .number()
        .int({ message: "ファイルの大きさが正しくありません" })
        .positive({ message: "空のファイルです" })
        .max(c.maxBytes, { message: `${c.label}のファイルは 1つ ${c.maxBytes / 1024 / 1024}MB までです` }),
    })
    .strict();
}

/** この物件の、送っている途中のまま1日たったもの(3D も動画も)を tx の中で消し、置き場の名前を返す。 */
async function sweepStaleUploads(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  propertyId: string,
): Promise<FileKeysRow[]> {
  const rows: Array<FileKeysRow & { id: string }> = await tx.propertyRoomFile.findMany({
    where: {
      propertyId,
      kind: { in: [ROOM_FILE_KIND.modelUpload, ROOM_FILE_KIND.videoUpload] },
      createdAt: { lt: new Date(Date.now() - ROOM_UPLOAD_STALE_MS) },
    },
    select: { id: true, ...FILE_KEYS_SELECT },
  });
  if (rows.length > 0) await tx.propertyRoomFile.deleteMany({ where: { id: { in: rows.map((r) => r.id) } } });
  return rows;
}

export async function startChunkedUpload(category: ChunkedCategory, request: NextRequest, params: RoomParams, route: string) {
  const c: CategoryConfig = CHUNKED_CATEGORIES[category];
  try {
    const { id, roomId } = params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    const parsed = startSchema(c).safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ApiError(422, firstIssueMessage(parsed.error), "VALIDATION_ERROR");
    const { fileSize } = parsed.data;
    const format = c.formatOf(parsed.data.fileName);
    if (!format) throw new ApiError(422, "入れられない形式です", "VALIDATION_ERROR");
    const fileName = safeUploadFileName(parsed.data.fileName, `${category}.${format}`);
    // 名前を整えたあとも拡張子が残っていること(形式は名前の拡張子で決める)。
    if (c.formatOf(fileName) !== format) throw new ApiError(422, "ファイル名が正しくありません", "VALIDATION_ERROR");

    const { created, stale } = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();
      const staleRows = await sweepStaleUploads(tx, id);
      const count = await tx.propertyRoomFile.count({ where: { roomId, kind: { in: c.countKinds } } });
      if (count >= c.maxPerRoom) {
        throw new ApiError(422, `${c.countLabel} 1部屋 ${c.maxPerRoom}個までです`, "VALIDATION_ERROR");
      }
      await assertRoomStorageQuota(tx, id, fileSize);
      const row = await tx.propertyRoomFile.create({
        data: {
          roomId,
          propertyId: id,
          kind: c.uploadKind,
          storageKey: roomStorageKey(id, roomId, format),
          fileName,
          fileSize,
          mimeType: c.mimeOf(format),
          createdById: session.id,
        },
        select: { id: true },
      });
      return { created: row, stale: staleRows };
    });

    await deleteStorageKeysBestEffort(storageKeysOfFiles(stale), route);
    return apiResponse(
      { data: { id: created.id, chunkSize: ROOM_UPLOAD_CHUNK_BYTES, chunkCount: chunkCountFor(fileSize) } },
      201,
    );
  } catch (error) {
    return handleApiError(error);
  }
}

export async function putChunk(
  category: ChunkedCategory,
  request: NextRequest,
  params: FileParams & { index: string },
  route: string,
) {
  const c: CategoryConfig = CHUNKED_CATEGORIES[category];
  try {
    const { id, roomId, fileId, index: rawIndex } = params;
    await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    if (!isUuid(fileId)) throw uploadNotFound(c);
    if (!/^\d{1,4}$/.test(rawIndex)) throw new ApiError(422, "何番目かが正しくありません", "VALIDATION_ERROR");
    const index = Number(rawIndex);

    const upload = await prisma.propertyRoomFile.findFirst({
      where: { id: fileId, roomId, propertyId: id, kind: c.uploadKind },
      select: { id: true, storageKey: true, fileSize: true, fileName: true },
    });
    if (!upload) throw uploadNotFound(c);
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
      const format = c.formatOf(upload.fileName);
      if (!format || !c.headerOk(format, body)) {
        throw new ApiError(422, `ファイルの中身が形式と合いません。対応している形式: ${c.formatsLabel}`, "VALIDATION_ERROR");
      }
    }

    const key = chunkKey(upload.storageKey, index);
    await getStorage().upload(body, { key, mimeType: "application/octet-stream", fileName: "chunk" });
    // 送っている間に取り消された(行が消えた)なら、置いたものを消す(取り消し側は commit の前に名前を拾い終えている)。
    // ⚠行が残っていれば消さない: 同じ番目の送り直しが「完了」のあとに届いても、できあがったものの一部を消さない(中身は同じ部分)。
    const still = await prisma.propertyRoomFile.findFirst({ where: { id: fileId, propertyId: id }, select: { id: true } });
    if (!still) {
      await deleteStorageKeysBestEffort([key], route);
      throw uploadNotFound(c);
    }
    return apiResponse({ data: { index, size: body.length } });
  } catch (error) {
    return handleApiError(error);
  }
}

/** 分けて置いたファイルの [start, start+length) を読む(必要な部分だけ)。 */
async function readChunkedRange(baseKey: string, fileSize: number, start: number, length: number): Promise<Buffer> {
  const storage = getStorage();
  const out = Buffer.alloc(length);
  let written = 0;
  while (written < length) {
    const pos = start + written;
    const index = Math.floor(pos / ROOM_UPLOAD_CHUNK_BYTES);
    const read = await storage.read(chunkKey(baseKey, index));
    const expected = expectedChunkLength(fileSize, index);
    if (!read || read.body.length !== expected) throw new Error("room file chunk missing");
    const from = pos - index * ROOM_UPLOAD_CHUNK_BYTES;
    const n = Math.min(length - written, read.body.length - from);
    read.body.copy(out, written, from, from + n);
    written += n;
  }
  return out;
}

/** 分けて置いたファイルの start から data を書き戻す(関わる部分だけ置き直す)。 */
async function writeChunkedRange(baseKey: string, fileSize: number, start: number, data: Buffer): Promise<void> {
  const storage = getStorage();
  const first = Math.floor(start / ROOM_UPLOAD_CHUNK_BYTES);
  const last = Math.floor((start + data.length - 1) / ROOM_UPLOAD_CHUNK_BYTES);
  for (let index = first; index <= last; index++) {
    const key = chunkKey(baseKey, index);
    const read = await storage.read(key);
    if (!read || read.body.length !== expectedChunkLength(fileSize, index)) throw new Error("room file chunk missing");
    const chunk = Buffer.from(read.body);
    const chunkStart = index * ROOM_UPLOAD_CHUNK_BYTES;
    const from = Math.max(start, chunkStart);
    const to = Math.min(start + data.length, chunkStart + chunk.length);
    data.copy(chunk, from - chunkStart, from - start, to - start);
    await storage.upload(chunk, { key, mimeType: "application/octet-stream", fileName: "chunk" });
  }
}

export class VideoUnreadableError extends Error {}

/**
 * 分けて置いた動画から撮った場所を消す(一番外の箱をたどり、moov と XMP の uuid だけ読んで書き戻す)。
 * 書き換えた数を返す。動画として読めなければ VideoUnreadableError。
 */
export async function scrubChunkedVideoLocation(baseKey: string, fileSize: number): Promise<number> {
  let offset = 0;
  let count = 0;
  let sawMoov = false;
  for (let guard = 0; offset < fileSize; guard++) {
    if (guard > 10_000) throw new VideoUnreadableError("too many boxes");
    const head = await readChunkedRange(baseKey, fileSize, offset, Math.min(32, fileSize - offset));
    if (head.length < 8) throw new VideoUnreadableError("short header");
    let size = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    let headerSize = 8;
    if (size === 1) {
      if (head.length < 16) throw new VideoUnreadableError("short header");
      const big = head.readBigUInt64BE(8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new VideoUnreadableError("box too large");
      size = Number(big);
      headerSize = 16;
    } else if (size === 0) {
      size = fileSize - offset;
    }
    if (size < headerSize || offset + size > fileSize) throw new VideoUnreadableError("bad box size");
    if (type === "moov") {
      if (size > MAX_VIDEO_MOOV_BYTES) throw new VideoUnreadableError("moov too large");
      sawMoov = true;
      const moov = await readChunkedRange(baseKey, fileSize, offset, size);
      // moov の中が箱として読めること(壊れた入れ物を「消した」とみなさない)
      if (!listBoxes(moov, headerSize, size)) throw new VideoUnreadableError("bad moov");
      let n: number;
      try {
        n = scrubMoovLocation(moov);
      } catch (e) {
        if (e instanceof LocationScanError) throw new VideoUnreadableError("bad moov contents");
        throw e;
      }
      if (n > 0) await writeChunkedRange(baseKey, fileSize, offset, moov);
      count += n;
    } else if (type === "uuid" && size >= headerSize + 16) {
      const hdr = await readChunkedRange(baseKey, fileSize, offset, headerSize + 16);
      if (scrubTopLevelBox(hdr, { type, start: 0, headerSize, size })) {
        if (size > MAX_VIDEO_MOOV_BYTES) throw new VideoUnreadableError("xmp too large");
        // 種類を free に・中身(XMP=撮った場所が入りうる)を 0 で塗る。
        const zeroed = Buffer.alloc(size);
        hdr.copy(zeroed, 0, 0, headerSize);
        await writeChunkedRange(baseKey, fileSize, offset, zeroed);
        count++;
      }
    }
    offset += size;
  }
  if (!sawMoov) throw new VideoUnreadableError("no moov");
  return count;
}

export async function completeChunkedUpload(category: ChunkedCategory, params: FileParams) {
  const c: CategoryConfig = CHUNKED_CATEGORIES[category];
  try {
    const { id, roomId, fileId } = params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    if (!isUuid(fileId)) throw uploadNotFound(c);
    const upload = await prisma.propertyRoomFile.findFirst({
      where: { id: fileId, roomId, propertyId: id, kind: c.uploadKind },
      select: { storageKey: true, fileSize: true, fileName: true },
    });
    if (!upload) throw uploadNotFound(c);

    // 全部届いたか(1つずつ読む=全部をメモリに読まない)。
    const storage = getStorage();
    const count = chunkCountFor(upload.fileSize);
    for (let i = 0; i < count; i++) {
      const read = await storage.read(chunkKey(upload.storageKey, i));
      if (!read || read.body.length !== expectedChunkLength(upload.fileSize, i)) {
        throw new ApiError(409, `届いていない部分があります(${i + 1}/${count})。もう一度入れ直してください`, "UPLOAD_INCOMPLETE");
      }
    }

    // 動画は、できあがりにする前に撮った場所を消す(2026-12-18 発注者)。読めない動画は入れない。
    let locationRemoved: number | undefined;
    try {
      if (category === "video") {
        try {
          locationRemoved = await scrubChunkedVideoLocation(upload.storageKey, upload.fileSize);
        } catch (e) {
          if (e instanceof VideoUnreadableError) {
            throw new ApiError(422, "動画として読み取れませんでした(壊れているか、対応していない形式です)", "VALIDATION_ERROR");
          }
          throw e;
        }
      }
      await prisma.$transaction(async (tx) => {
        await lockPropertyRecordForWrite(tx, id, session);
        const res = await tx.propertyRoomFile.updateMany({
          where: { id: fileId, roomId, propertyId: id, kind: c.uploadKind },
          data: category === "video" ? { kind: c.kind, sortOrder: await nextMediaSortOrder(tx, roomId) } : { kind: c.kind },
        });
        if (res.count !== 1) throw uploadNotFound(c);
        await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
      });
    } catch (e) {
      // 撮った場所を消している間に取り消された(行が無い)なら、書き戻した部分が置き場に残らないよう消す。
      // ⚠行が残っている(別の「完了」が先に済んだ・読めない動画で断っただけ)なら消さない=できあがったものを壊さない。
      if (category === "video") {
        const still = await prisma.propertyRoomFile.findFirst({ where: { id: fileId, propertyId: id }, select: { id: true } });
        if (!still) {
          await deleteStorageKeysBestEffort(
            storageKeysOfFiles([{ storageKey: upload.storageKey, thumbKey: null, kind: c.uploadKind, fileSize: upload.fileSize }]),
            "POST /api/properties/[id]/rooms/[roomId]/videos/[fileId]/complete",
          );
        }
      }
      throw e;
    }

    await writeAuditLog({
      userId: session.id,
      action: c.auditUpload,
      targetTable: "property_rooms",
      targetId: roomId,
      detail: {
        propertyId: id,
        fileId,
        format: c.formatOf(upload.fileName),
        fileSize: upload.fileSize,
        ...(locationRemoved !== undefined ? { locationRemoved } : {}),
      },
    });
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto });
  } catch (error) {
    return handleApiError(error);
  }
}

/** 写真と動画の並びの次の番号(部屋の中で)。 */
export async function nextMediaSortOrder(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  roomId: string,
): Promise<number> {
  const max = await tx.propertyRoomFile.aggregate({
    where: { roomId, kind: { in: [ROOM_FILE_KIND.photo, ROOM_FILE_KIND.video] } },
    _max: { sortOrder: true },
  });
  return (max._max.sortOrder ?? -1) + 1;
}

export async function deleteChunkedFile(category: ChunkedCategory, request: NextRequest, params: FileParams, route: string) {
  const c: CategoryConfig = CHUNKED_CATEGORIES[category];
  const notFound = () => new ApiError(404, `${c.label}が見つかりません(ほかの操作で削除された可能性があります)`, "NOT_FOUND");
  try {
    const { id, roomId, fileId } = params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    if (!isUuid(fileId)) throw notFound();
    const uploadOnly = request.nextUrl?.searchParams.get("upload") === "1";

    const row = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();
      const file = await tx.propertyRoomFile.findFirst({
        where: { id: fileId, roomId, kind: uploadOnly ? c.uploadKind : { in: [c.kind, c.uploadKind] } },
        select: FILE_KEYS_SELECT,
      });
      if (!file) throw notFound();
      await tx.propertyRoomFile.delete({ where: { id: fileId } });
      if (file.kind === c.kind) {
        await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
      }
      return file;
    });

    await deleteStorageKeysBestEffort(storageKeysOfFiles([row]), route);
    if (row.kind === c.kind) {
      await writeAuditLog({
        userId: session.id,
        action: c.auditDelete,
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
