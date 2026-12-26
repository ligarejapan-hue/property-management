/**
 * 大きなファイル(3D・動画)を 8MB ずつ分けて受け取る共通の処理(「間取り・3D」タブ 第2弾・第3弾)。
 * 道(route)は種類ごとに薄く分け、中身はここで共通にする:
 *   start    POST { fileName, fileSize } → { id, chunkSize, chunkCount }(送っている途中の行を作る)
 *   chunk    PUT  本文=そのままのバイト列(0番目は先頭の印で形式を確かめる)
 *   complete POST 全部届いたかを確かめ(動画は撮った場所を消し)、「送っている途中」から完成に変える
 *   remove   DELETE(?upload=1 は送っている途中のものだけ)
 *   move     PATCH { roomId }(3D を同じ物件の別の部屋へ移す・2026-12-25)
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
import { LocationScanError, isVideoHeader, scrubBoxLocation, scrubTopLevelBox } from "./video-location";
import { z } from "zod";
import { firstIssueMessage } from "./input";

type CategoryConfig = {
  kind: string;
  uploadKind: string;
  /** 送り終えて仕上げている途中の種類(動画だけ=撮った場所を消している間)。 */
  finalizingKind?: string;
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
    finalizingKind: ROOM_FILE_KIND.videoFinalizing,
    countKinds: [ROOM_FILE_KIND.photo, ROOM_FILE_KIND.video, ROOM_FILE_KIND.videoUpload, ROOM_FILE_KIND.videoFinalizing],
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
export async function sweepStaleUploads(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  propertyId: string,
): Promise<FileKeysRow[]> {
  const rows: Array<FileKeysRow & { id: string }> = await tx.propertyRoomFile.findMany({
    where: {
      propertyId,
      kind: { in: [ROOM_FILE_KIND.modelUpload, ROOM_FILE_KIND.videoUpload, ROOM_FILE_KIND.videoFinalizing] },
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
    // 3D: 行が残っていれば消さない=「完了」のあとに届いた同じ番目の送り直しは中身が同じ部分。
    // 動画: 「送っている途中」でなくなっていたら消す=仕上げは別の名前に写してから撮った場所を消すので、
    //   ここで置いた部分はできあがりに入らない(撮った場所の残った元の部分を、消したあとに上書きさせない)。
    //   ⚠仕上げ中(同じ名前)なら消さない=仕上げが元の部分をまだ写している途中かもしれない(元の部分は仕上げが最後に消す)。
    const still = await prisma.propertyRoomFile.findFirst({
      where: c.finalizingKind
        ? {
            id: fileId,
            propertyId: id,
            kind: { in: [c.uploadKind, c.finalizingKind] },
            storageKey: upload.storageKey,
          }
        : { id: fileId, propertyId: id },
      select: { id: true },
    });
    if (!still) {
      await deleteStorageKeysBestEffort([key], route);
      throw uploadNotFound(c);
    }
    return apiResponse({ data: { index, size: body.length } });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * 分けて置いたファイルを読む道具。直前に読んだ部分(8MB)を覚えておき、同じ部分を何度も読み直さない
 * (小さな箱がたくさん並ぶ動画でも、1つの部分を読むのは1回)。
 */
class ChunkedFile {
  private cache: { index: number; body: Buffer } | null = null;
  constructor(
    readonly baseKey: string,
    readonly fileSize: number,
  ) {}

  private async chunk(index: number): Promise<Buffer> {
    if (this.cache?.index === index) return this.cache.body;
    const read = await getStorage().read(chunkKey(this.baseKey, index));
    if (!read || read.body.length !== expectedChunkLength(this.fileSize, index)) throw new Error("room file chunk missing");
    this.cache = { index, body: Buffer.from(read.body) };
    return this.cache.body;
  }

  /** [start, start+length) を読む(必要な部分だけ)。 */
  async read(start: number, length: number): Promise<Buffer> {
    const out = Buffer.alloc(length);
    let written = 0;
    while (written < length) {
      const pos = start + written;
      const index = Math.floor(pos / ROOM_UPLOAD_CHUNK_BYTES);
      const body = await this.chunk(index);
      const from = pos - index * ROOM_UPLOAD_CHUNK_BYTES;
      const n = Math.min(length - written, body.length - from);
      body.copy(out, written, from, from + n);
      written += n;
    }
    return out;
  }

  /** start から data を書き戻す(関わる部分だけ置き直す)。 */
  async write(start: number, data: Buffer): Promise<void> {
    const first = Math.floor(start / ROOM_UPLOAD_CHUNK_BYTES);
    const last = Math.floor((start + data.length - 1) / ROOM_UPLOAD_CHUNK_BYTES);
    for (let index = first; index <= last; index++) {
      const chunk = Buffer.from(await this.chunk(index));
      const chunkStart = index * ROOM_UPLOAD_CHUNK_BYTES;
      const from = Math.max(start, chunkStart);
      const to = Math.min(start + data.length, chunkStart + chunk.length);
      data.copy(chunk, from - chunkStart, from - start, to - start);
      await getStorage().upload(chunk, { key: chunkKey(this.baseKey, index), mimeType: "application/octet-stream", fileName: "chunk" });
      this.cache = { index, body: chunk };
    }
  }
}

export class VideoUnreadableError extends Error {}

/** 一番外にあってよい、中を見なくてよい箱(映像・音声の中身・目次・空き)。 */
const TOP_LEVEL_SKIP = new Set(["ftyp", "mdat", "free", "skip", "wide", "pdin", "sidx", "ssix", "styp", "mfra", "prft"]);
/** 一番外にあって、撮った場所が入りうるので中を見て消す箱。 */
const TOP_LEVEL_SCRUB = new Set(["moov", "meta", "udta", "moof"]);

/**
 * 分けて置いた動画から撮った場所を消す(一番外の箱をたどる)。書き換えた数を返す。
 * ⚠知らない箱・読めない入れ物があれば VideoUnreadableError=断る(黙って通すと撮った場所が残りうる)。
 */
export async function scrubChunkedVideoLocation(baseKey: string, fileSize: number): Promise<number> {
  const file = new ChunkedFile(baseKey, fileSize);
  let offset = 0;
  let count = 0;
  let sawMoov = false;
  for (let guard = 0; offset < fileSize; guard++) {
    if (guard > 10_000) throw new VideoUnreadableError("too many boxes");
    const head = await file.read(offset, Math.min(32, fileSize - offset));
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
    if (TOP_LEVEL_SCRUB.has(type)) {
      if (size > MAX_VIDEO_MOOV_BYTES) throw new VideoUnreadableError("metadata box too large");
      if (type === "moov") sawMoov = true;
      const box = await file.read(offset, size);
      let n: number;
      try {
        n = scrubBoxLocation(box);
      } catch (e) {
        if (e instanceof LocationScanError) throw new VideoUnreadableError("bad metadata box");
        throw e;
      }
      if (n > 0) await file.write(offset, box);
      count += n;
    } else if (type === "uuid") {
      if (size < headerSize + 16) throw new VideoUnreadableError("bad uuid box");
      const hdr = await file.read(offset, headerSize + 16);
      // XMP だけ受け付ける(種類を free に・中身を 0 で塗る)。ほかの uuid は中身が分からない=断る。
      if (!scrubTopLevelBox(hdr, { type, start: 0, headerSize, size })) throw new VideoUnreadableError("unknown uuid box");
      if (size > MAX_VIDEO_MOOV_BYTES) throw new VideoUnreadableError("xmp too large");
      const zeroed = Buffer.alloc(size);
      hdr.copy(zeroed, 0, 0, headerSize);
      await file.write(offset, zeroed);
      count++;
    } else if (!TOP_LEVEL_SKIP.has(type)) {
      throw new VideoUnreadableError("unknown top-level box");
    }
    offset += size;
  }
  if (!sawMoov) throw new VideoUnreadableError("no moov");
  return count;
}

/** 分けて置いたファイルを、別の名前へ写す(部分ごと)。 */
async function copyChunks(fromBase: string, toBase: string, fileSize: number): Promise<void> {
  const storage = getStorage();
  for (let i = 0; i < chunkCountFor(fileSize); i++) {
    const read = await storage.read(chunkKey(fromBase, i));
    if (!read || read.body.length !== expectedChunkLength(fileSize, i)) throw new Error("room file chunk missing");
    await storage.upload(read.body, { key: chunkKey(toBase, i), mimeType: "application/octet-stream", fileName: "chunk" });
  }
}

const COMPLETE_ROUTE = "POST /api/properties/[id]/rooms/[roomId]/videos/[fileId]/complete";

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

    let locationRemoved: number | undefined;
    if (category !== "video" || !c.finalizingKind) {
      await prisma.$transaction(async (tx) => {
        await lockPropertyRecordForWrite(tx, id, session);
        const res = await tx.propertyRoomFile.updateMany({
          where: { id: fileId, roomId, propertyId: id, kind: c.uploadKind },
          data: { kind: c.kind },
        });
        if (res.count !== 1) throw uploadNotFound(c);
        await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
      });
    } else {
      locationRemoved = await finalizeVideo(c, c.finalizingKind, { id, roomId, fileId }, session, upload);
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

/**
 * 動画の仕上げ(2026-12-18 発注者「入れるときにサーバーで位置情報の部分だけ消す」):
 *   1) 行を「仕上げ中」に変える=これ以降、新しい部分は受け付けない
 *   2) 別の名前へ写し、写した方から撮った場所を消す=遅れて届いた送り直しが、消したあとを元に戻せない
 *   3) 行をできあがり(新しい名前)に変え、元の部分を消す
 * 途中で失敗したら、行と置いたものを全部消す(読めない動画は 422=入れない)。
 */
async function finalizeVideo(
  c: CategoryConfig,
  finalizingKind: string,
  ids: { id: string; roomId: string; fileId: string },
  session: Awaited<ReturnType<typeof requireRoomProperty>>["session"],
  upload: { storageKey: string; fileSize: number; fileName: string },
): Promise<number> {
  const { id, roomId, fileId } = ids;
  const flipped = await prisma.$transaction(async (tx) => {
    await lockPropertyRecordForWrite(tx, id, session);
    const res = await tx.propertyRoomFile.updateMany({
      where: { id: fileId, roomId, propertyId: id, kind: c.uploadKind },
      data: { kind: finalizingKind },
    });
    return res.count;
  });
  if (flipped !== 1) throw uploadNotFound(c);

  const format = c.formatOf(upload.fileName) ?? "bin";
  const finalBase = roomStorageKey(id, roomId, format);
  const chunksOf = (storageKey: string, kind: string) =>
    storageKeysOfFiles([{ storageKey, thumbKey: null, kind, fileSize: upload.fileSize }]);
  let removed: number;
  try {
    await copyChunks(upload.storageKey, finalBase, upload.fileSize);
    removed = await scrubChunkedVideoLocation(finalBase, upload.fileSize);
    await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const res = await tx.propertyRoomFile.updateMany({
        where: { id: fileId, roomId, propertyId: id, kind: finalizingKind },
        data: { kind: c.kind, storageKey: finalBase, sortOrder: await nextMediaSortOrder(tx, roomId) },
      });
      if (res.count !== 1) throw uploadNotFound(c);
      await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
    });
  } catch (e) {
    // 写した方は必ず消す。行がまだ仕上げ中なら行と元の部分も消す(取り消し側が消した後なら、元の部分は取り消し側が消している)。
    await deleteStorageKeysBestEffort(chunksOf(finalBase, c.kind), COMPLETE_ROUTE);
    const dropped = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      return (await tx.propertyRoomFile.deleteMany({ where: { id: fileId, propertyId: id, kind: finalizingKind } })).count;
    });
    if (dropped > 0) await deleteStorageKeysBestEffort(chunksOf(upload.storageKey, c.uploadKind), COMPLETE_ROUTE);
    if (e instanceof VideoUnreadableError) {
      throw new ApiError(422, "動画として読み取れませんでした(壊れているか、対応していない形式です)。もう一度入れるときは、撮ったままの動画を選んでください", "VALIDATION_ERROR");
    }
    throw e;
  }
  // 元の部分(撮った場所が残っている)を消す。
  await deleteStorageKeysBestEffort(chunksOf(upload.storageKey, c.uploadKind), COMPLETE_ROUTE);
  return removed;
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

const moveSchema = z.object({ roomId: z.string() }).strict();

/**
 * 3D を、同じ物件の別の部屋へ移す(2026-12-25 発注者・iPhone のショートカットで違う部屋に入れたときに直す)。
 * - 移せるのは完成した 3D だけ(送っている途中のものは移さない)。
 * - 行の部屋の番号だけを変える。置き場の名前(storageKey)は変えない=ファイルは動かさない。
 * - 移し先が 1部屋の上限(10個)なら断る。物件の合計は変わらない。
 */
export async function moveModelToRoom(request: NextRequest, params: FileParams) {
  const c: CategoryConfig = CHUNKED_CATEGORIES.model;
  const notFound = () => new ApiError(404, "3D が見つかりません(ほかの操作で削除された可能性があります)", "NOT_FOUND");
  try {
    const { id, roomId, fileId } = params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    if (!isUuid(fileId)) throw notFound();
    const parsed = moveSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new ApiError(422, "移し先の部屋を選んでください", "VALIDATION_ERROR");
    const toRoomId = parsed.data.roomId;
    const targetNotFound = () =>
      new ApiError(404, "移し先の部屋が見つかりません(ほかの操作で削除された可能性があります)", "NOT_FOUND");
    if (!isUuid(toRoomId)) throw targetNotFound();
    if (toRoomId === roomId) throw new ApiError(422, "今と同じ部屋です。別の部屋を選んでください", "VALIDATION_ERROR");

    await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId: id }, select: { id: true } });
      if (!room) throw roomNotFound();
      // ⚠移し先も同じ物件の部屋だけ(propertyId も条件)。
      const target = await tx.propertyRoom.findFirst({ where: { id: toRoomId, propertyId: id }, select: { id: true } });
      if (!target) throw targetNotFound();
      const count = await tx.propertyRoomFile.count({ where: { roomId: toRoomId, kind: { in: c.countKinds } } });
      if (count >= c.maxPerRoom) {
        throw new ApiError(422, `移し先の部屋は 3D がいっぱいです(1部屋 ${c.maxPerRoom}個まで)`, "VALIDATION_ERROR");
      }
      const res = await tx.propertyRoomFile.updateMany({
        where: { id: fileId, roomId, propertyId: id, kind: c.kind },
        data: { roomId: toRoomId },
      });
      if (res.count !== 1) throw notFound();
      const now = new Date();
      await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: now } });
      await tx.propertyRoom.update({ where: { id: toRoomId }, data: { updatedAt: now } });
    });

    await writeAuditLog({
      userId: session.id,
      action: "room_model_move",
      targetTable: "property_rooms",
      targetId: toRoomId,
      detail: { propertyId: id, fileId, fromRoomId: roomId, toRoomId },
    });
    const dto = await loadRoomDto(roomId);
    if (!dto) throw roomNotFound();
    return apiResponse({ data: dto });
  } catch (error) {
    return handleApiError(error);
  }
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
        where: {
          id: fileId,
          roomId,
          kind: {
            in: [...(uploadOnly ? [] : [c.kind]), c.uploadKind, ...(c.finalizingKind ? [c.finalizingKind] : [])],
          },
        },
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
