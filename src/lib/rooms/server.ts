/**
 * 物件の「間取り・3D」タブのサーバー側の共通処理(2026-12-18 発注者)。
 * 権限=物件の閲覧/編集(property:read / property:write)+現地担当は自分の物件だけ(写真と同じ)。
 * ⚠ログ・監査にファイル名・PDF の文字は出さない。
 */
import { randomUUID } from "node:crypto";
import type { Prisma } from "@/generated/prisma";
import prisma from "@/lib/prisma";
import { ApiError, getApiSession, getUserPermissions, type ApiSession } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { getStorage } from "@/lib/storage";
import { centsFromDecimal, areaStringFromCents, sumAreaCents, tatamiFromCents } from "./area";
import {
  MAX_PROPERTY_ROOM_BYTES,
  ROOM_FILE_KIND,
  ROOM_STORAGE_PREFIX,
  formatBytes,
  ROOM_UPLOAD_CHUNK_BYTES,
  chunkCountFor,
  roomModelFormatFromName,
  type RoomModelFormat,
} from "./constants";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** 物件の部屋を扱う前の確認(ログイン・権限・物件・担当)。 */
export async function requireRoomProperty(
  propertyId: string,
  intent: "read" | "write",
): Promise<{ session: ApiSession }> {
  return requireRoomPropertyFor(await getApiSession(), propertyId, intent);
}

/**
 * 決まった利用者で、物件の部屋を扱う前の確認(権限・物件・担当)。
 * iPhone のショートカット(API トークンで入る)からも使う=ログインの cookie と同じ確かめ。
 */
export async function requireRoomPropertyFor(
  session: ApiSession,
  propertyId: string,
  intent: "read" | "write",
): Promise<{ session: ApiSession }> {
  const permissions = await getUserPermissions(session.id);
  if (!hasPermission(permissions, "property", intent)) {
    throw new ApiError(403, intent === "read" ? "物件閲覧の権限がありません" : "物件編集の権限がありません", "FORBIDDEN");
  }
  if (!isUuid(propertyId)) throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
  const property = await prisma.property.findUnique({
    where: { id: propertyId },
    select: { id: true, createdBy: true, assignedTo: true },
  });
  if (!property) throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
  if (!canAccessPropertyRecord(session, property)) {
    throw new ApiError(
      403,
      intent === "read" ? "この物件を閲覧する権限がありません" : "この物件を編集する権限がありません",
      "FORBIDDEN",
    );
  }
  return { session };
}

export function roomNotFound(): ApiError {
  return new ApiError(404, "部屋が見つかりません(ほかの操作で削除された可能性があります)", "NOT_FOUND");
}

/** 部屋のファイルの置き場(key は使い回さない=日時+ランダム)。 */
export function roomStorageKey(propertyId: string, roomId: string, ext: string): string {
  return `${ROOM_STORAGE_PREFIX}${propertyId}/${roomId}/${Date.now()}-${randomUUID()}.${ext}`;
}

/** 実体のファイルを消す(DB を消したあと・失敗しても画面には成功を返す=DB が正)。 */
export async function deleteStorageKeysBestEffort(keys: Iterable<string | null | undefined>, route: string): Promise<void> {
  const storage = getStorage();
  for (const key of keys) {
    if (!key) continue;
    try {
      await storage.delete(key);
    } catch (err) {
      console.error("[property_rooms] storage.delete failed", {
        route,
        errorName: err instanceof Error ? err.name : "Unknown",
      });
    }
  }
}

/**
 * 1物件の部屋のファイルの合計(間取り図・ページの画像・3D・送っている途中の分も)が上限を超えないか。
 * ⚠物件の行を押さえた tx の中で呼ぶ(同時に入れても超えない)。差し替えで消える行は excludeIds で除く。
 */
export async function assertRoomStorageQuota(
  tx: Prisma.TransactionClient,
  propertyId: string,
  addBytes: number,
  excludeIds: string[] = [],
): Promise<void> {
  const used = await tx.propertyRoomFile.aggregate({
    where: { propertyId, ...(excludeIds.length > 0 ? { id: { notIn: excludeIds } } : {}) },
    _sum: { fileSize: true },
  });
  const usedBytes = Number(used._sum.fileSize ?? 0);
  if (usedBytes + addBytes > MAX_PROPERTY_ROOM_BYTES) {
    throw new ApiError(
      422,
      `この物件の部屋のファイルは合計 ${formatBytes(MAX_PROPERTY_ROOM_BYTES)} までです(今 ${formatBytes(usedBytes)})`,
      "VALIDATION_ERROR",
    );
  }
}

/** 分けて置くファイル(3D など)の index 番目(0から)の置き場。 */
export function chunkKey(baseKey: string, index: number): string {
  return `${baseKey}.part${String(index).padStart(4, "0")}`;
}

/** 分けて置く種類か(置き場の名前は storageKey そのものではなく chunkKey の並び)。 */
export function isChunkedKind(kind: string): boolean {
  return (
    kind === ROOM_FILE_KIND.model ||
    kind === ROOM_FILE_KIND.modelUpload ||
    kind === ROOM_FILE_KIND.video ||
    kind === ROOM_FILE_KIND.videoUpload ||
    kind === ROOM_FILE_KIND.videoFinalizing
  );
}

/** 分けて置いて、できあがっている種類(配る道で流す)。 */
export function isServableChunkedKind(kind: string): boolean {
  return kind === ROOM_FILE_KIND.model || kind === ROOM_FILE_KIND.video;
}

/** 置き場の名前を消す用に拾うときに要る欄。 */
export const FILE_KEYS_SELECT = { storageKey: true, thumbKey: true, kind: true, fileSize: true } as const;
export type FileKeysRow = { storageKey: string; thumbKey: string | null; kind: string; fileSize: number };

/** 物件を消す前に、その物件の部屋のファイルの置き場の名前を拾う(行は Cascade で消える・実体は commit のあとで消す)。 */
export async function collectRoomFileKeys(
  tx: {
    propertyRoomFile: {
      findMany(args: { where: { propertyId: { in: string[] } }; select: typeof FILE_KEYS_SELECT }): Promise<FileKeysRow[]>;
    };
  },
  propertyIds: string[],
): Promise<string[]> {
  if (propertyIds.length === 0) return [];
  const rows = await tx.propertyRoomFile.findMany({
    where: { propertyId: { in: propertyIds } },
    select: FILE_KEYS_SELECT,
  });
  return storageKeysOfFiles(rows);
}

/** 行の置き場の名前を全部(分けて置いたものは分けた全部・送っている途中で無いものが混じっても消すのは無害)。 */
export function storageKeysOfFiles(files: ReadonlyArray<FileKeysRow>): string[] {
  return files.flatMap((f) => {
    const keys = isChunkedKind(f.kind)
      ? Array.from({ length: chunkCountFor(f.fileSize) }, (_, i) => chunkKey(f.storageKey, i))
      : [f.storageKey];
    if (f.thumbKey) keys.push(f.thumbKey);
    return keys;
  });
}

/**
 * 3D のファイルの先頭の印(形式と中身が合わないものを入れさせない)。
 * GLB="glTF"・USDZ=zip("PK\x03\x04")・PLY="ply" と改行・SPZ=gzip か zstd か "NGSP"(作る道具の版で違う)。
 */
export function isModelHeader(format: RoomModelFormat, head: Buffer): boolean {
  const starts = (...bytes: number[]) => head.length >= bytes.length && bytes.every((b, i) => head[i] === b);
  switch (format) {
    case "glb":
      return starts(0x67, 0x6c, 0x54, 0x46);
    case "usdz":
      return starts(0x50, 0x4b, 0x03, 0x04);
    case "ply":
      return starts(0x70, 0x6c, 0x79, 0x0a) || starts(0x70, 0x6c, 0x79, 0x0d, 0x0a);
    case "spz":
      return starts(0x1f, 0x8b) || starts(0x28, 0xb5, 0x2f, 0xfd) || starts(0x4e, 0x47, 0x53, 0x50);
  }
}

/** 中身の先頭から 3D の形式を決める(ファイル名に拡張子が無いとき・iPhone のショートカット)。分からなければ null。 */
export function modelFormatFromHeader(head: Buffer): RoomModelFormat | null {
  for (const format of ["glb", "usdz", "ply", "spz"] as const) {
    if (isModelHeader(format, head)) return format;
  }
  return null;
}

/** バイトの範囲 [start, end](end を含む)を、分けて置いたどの部分のどこからどこまで読むかに直す。 */
export function planChunkSlices(
  fileSize: number,
  start: number,
  end: number,
): Array<{ index: number; from: number; to: number }> {
  const out: Array<{ index: number; from: number; to: number }> = [];
  if (fileSize <= 0 || start > end || start < 0 || end >= fileSize) return out;
  for (let i = Math.floor(start / ROOM_UPLOAD_CHUNK_BYTES); i <= Math.floor(end / ROOM_UPLOAD_CHUNK_BYTES); i++) {
    const chunkStart = i * ROOM_UPLOAD_CHUNK_BYTES;
    out.push({
      index: i,
      from: Math.max(start, chunkStart) - chunkStart,
      // to は含まない(Buffer.subarray の終わり)
      to: Math.min(end, chunkStart + ROOM_UPLOAD_CHUNK_BYTES - 1) - chunkStart + 1,
    });
  }
  return out;
}

/**
 * 「Range: bytes=a-b」を読む(1つの範囲だけ)。
 * 無い・書き方が読めない(複数の範囲など)=null(全部を返す・RFC 9110 どおり無視)・範囲の外="invalid"(416)。
 */
export function parseByteRange(header: string | null, fileSize: number): { start: number; end: number } | null | "invalid" {
  if (header === null || header.trim() === "") return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (!Number.isSafeInteger(suffix)) return null;
    if (suffix === 0) return "invalid";
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? fileSize - 1 : Math.min(Number(m[2]), fileSize - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  // 「9-0」のように終わりが始まりより前=書き方の間違い=無視
  if (m[1] !== "" && m[2] !== "" && Number(m[2]) < start) return null;
  if (start >= fileSize || start > end) return "invalid";
  return { start, end };
}

/** 分けて置いたファイルの範囲を、1つずつ読みながら流す(全部をメモリに読まない)。 */
export function chunkedByteStream(baseKey: string, fileSize: number, start: number, end: number): ReadableStream<Uint8Array> {
  const slices = planChunkSlices(fileSize, start, end);
  const storage = getStorage();
  let next = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const slice = slices[next++];
      if (!slice) {
        controller.close();
        return;
      }
      const read = await storage.read(chunkKey(baseKey, slice.index));
      if (!read || read.body.length < slice.to) {
        controller.error(new Error("room file chunk missing"));
        return;
      }
      controller.enqueue(new Uint8Array(read.body.subarray(slice.from, slice.to)));
    },
  });
}

export type RoomPageDto = { id: string; pageNo: number; width: number | null; height: number | null; hasThumb: boolean };
export type RoomFloorplanDto = {
  id: string;
  fileName: string;
  fileSize: number;
  pageCount: number;
  areaCandidates: string[];
  pages: RoomPageDto[];
  createdAt: string;
};
export type RoomModelDto = { id: string; fileName: string; fileSize: number; format: RoomModelFormat; createdAt: string };
/** 部屋の写真・動画(並び順のとおり)。 */
export type RoomMediaDto = {
  id: string;
  kind: "photo" | "video";
  fileName: string;
  fileSize: number;
  mimeType: string;
  hasThumb: boolean;
  createdAt: string;
};
export type RoomDto = {
  id: string;
  name: string;
  areaSqm: string | null;
  areaSource: string | null;
  sortOrder: number;
  updatedAt: string;
  floorplan: RoomFloorplanDto | null;
  models: RoomModelDto[];
  media: RoomMediaDto[];
};
export type RoomsResponse = { rooms: RoomDto[]; totalAreaSqm: string; totalTatami: string; roomsWithoutArea: number };

type FileRow = {
  id: string;
  kind: string;
  mimeType: string;
  sortOrder: number;
  fileName: string;
  fileSize: number;
  pageCount: number | null;
  pageNo: number | null;
  parentId: string | null;
  width: number | null;
  height: number | null;
  thumbKey: string | null;
  areaCandidates: Array<{ toFixed(d: number): string }>;
  createdAt: Date;
};
type RoomRow = {
  id: string;
  name: string;
  areaSqm: { toFixed(d: number): string } | null;
  areaSource: string | null;
  sortOrder: number;
  updatedAt: Date;
  files: FileRow[];
};

const FILE_SELECT = {
  id: true,
  kind: true,
  mimeType: true,
  sortOrder: true,
  fileName: true,
  fileSize: true,
  pageCount: true,
  pageNo: true,
  parentId: true,
  width: true,
  height: true,
  thumbKey: true,
  areaCandidates: true,
  createdAt: true,
} as const;

export const ROOM_SELECT = {
  id: true,
  name: true,
  areaSqm: true,
  areaSource: true,
  sortOrder: true,
  updatedAt: true,
  files: {
    select: FILE_SELECT,
    orderBy: [{ sortOrder: "asc" }, { pageNo: "asc" }, { createdAt: "asc" }] as Prisma.PropertyRoomFileOrderByWithRelationInput[],
  },
} satisfies Prisma.PropertyRoomSelect;

export function toRoomDto(room: RoomRow): RoomDto {
  const pdf = room.files.find((f) => f.kind === ROOM_FILE_KIND.floorplanPdf) ?? null;
  const cents = centsFromDecimal(room.areaSqm);
  return {
    id: room.id,
    name: room.name,
    areaSqm: cents === null ? null : areaStringFromCents(cents),
    areaSource: cents === null ? null : room.areaSource,
    sortOrder: room.sortOrder,
    updatedAt: room.updatedAt.toISOString(),
    floorplan: pdf
      ? {
          id: pdf.id,
          fileName: pdf.fileName,
          fileSize: pdf.fileSize,
          pageCount: pdf.pageCount ?? 0,
          areaCandidates: pdf.areaCandidates
            .map((d) => centsFromDecimal(d))
            .filter((c): c is number => c !== null)
            .map(areaStringFromCents),
          pages: room.files
            .filter((f) => f.kind === ROOM_FILE_KIND.floorplanPage && f.parentId === pdf.id && f.pageNo !== null)
            .map((f) => ({ id: f.id, pageNo: f.pageNo as number, width: f.width, height: f.height, hasThumb: !!f.thumbKey })),
          createdAt: pdf.createdAt.toISOString(),
        }
      : null,
    models: room.files
      .filter((f) => f.kind === ROOM_FILE_KIND.model)
      .flatMap((f) => {
        const format = roomModelFormatFromName(f.fileName);
        return format
          ? [{ id: f.id, fileName: f.fileName, fileSize: f.fileSize, format, createdAt: f.createdAt.toISOString() }]
          : [];
      }),
    media: room.files
      .filter((f) => f.kind === ROOM_FILE_KIND.photo || f.kind === ROOM_FILE_KIND.video)
      .map((f) => ({
        id: f.id,
        kind: f.kind as "photo" | "video",
        fileName: f.fileName,
        fileSize: f.fileSize,
        mimeType: f.mimeType,
        hasThumb: !!f.thumbKey,
        createdAt: f.createdAt.toISOString(),
      })),
  };
}

export function roomsResponse(rooms: RoomRow[]): RoomsResponse {
  const dtos = rooms.map(toRoomDto);
  const cents = dtos.map((r) => centsFromDecimal(r.areaSqm));
  const total = sumAreaCents(cents);
  return {
    rooms: dtos,
    totalAreaSqm: areaStringFromCents(total),
    totalTatami: tatamiFromCents(total),
    roomsWithoutArea: cents.filter((c) => c === null).length,
  };
}

export async function loadRooms(propertyId: string): Promise<RoomsResponse> {
  const rooms = await prisma.propertyRoom.findMany({
    where: { propertyId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: ROOM_SELECT,
  });
  return roomsResponse(rooms);
}

export async function loadRoomDto(roomId: string): Promise<RoomDto | null> {
  const room = await prisma.propertyRoom.findUnique({ where: { id: roomId }, select: ROOM_SELECT });
  return room ? toRoomDto(room) : null;
}

/** PNG の先頭8バイトと、幅・高さ(IHDR)。PNG でなければ null。 */
export function pngSize(buf: Buffer): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (buf.length < 24 || !sig.every((b, i) => buf[i] === b)) return null;
  if (buf.toString("latin1", 12, 16) !== "IHDR") return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export function isJpegBuffer(buf: Buffer): boolean {
  return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

/** 中身の先頭から写真の形式を決める(送ってきた型は信じない)。 */
export function photoFormatOf(buf: Buffer): { mimeType: "image/jpeg" | "image/png" | "image/webp"; ext: string } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mimeType: "image/jpeg", ext: "jpg" };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mimeType: "image/png", ext: "png" };
  }
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
    return { mimeType: "image/webp", ext: "webp" };
  }
  return null;
}
