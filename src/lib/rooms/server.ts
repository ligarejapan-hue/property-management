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
import { ROOM_FILE_KIND, ROOM_STORAGE_PREFIX } from "./constants";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** 物件の部屋を扱う前の確認(ログイン・権限・物件・担当)。 */
export async function requireRoomProperty(
  propertyId: string,
  intent: "read" | "write",
): Promise<{ session: ApiSession }> {
  const session = await getApiSession();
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

/** 物件を消す前に、その物件の部屋のファイルの置き場の名前を拾う(行は Cascade で消える・実体は commit のあとで消す)。 */
export async function collectRoomFileKeys(
  tx: { propertyRoomFile: { findMany(args: { where: { propertyId: { in: string[] } }; select: { storageKey: true; thumbKey: true } }): Promise<{ storageKey: string; thumbKey: string | null }[]> } },
  propertyIds: string[],
): Promise<string[]> {
  if (propertyIds.length === 0) return [];
  const rows = await tx.propertyRoomFile.findMany({
    where: { propertyId: { in: propertyIds } },
    select: { storageKey: true, thumbKey: true },
  });
  return storageKeysOfFiles(rows);
}

export function storageKeysOfFiles(files: ReadonlyArray<{ storageKey: string; thumbKey: string | null }>): string[] {
  return files.flatMap((f) => [f.storageKey, f.thumbKey].filter((k): k is string => !!k));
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
export type RoomDto = {
  id: string;
  name: string;
  areaSqm: string | null;
  areaSource: string | null;
  sortOrder: number;
  updatedAt: string;
  floorplan: RoomFloorplanDto | null;
};
export type RoomsResponse = { rooms: RoomDto[]; totalAreaSqm: string; totalTatami: string; roomsWithoutArea: number };

type FileRow = {
  id: string;
  kind: string;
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
    orderBy: [{ pageNo: "asc" }, { createdAt: "asc" }] as Prisma.PropertyRoomFileOrderByWithRelationInput[],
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
