/**
 * 「間取り・3D」の公開リンク(第4弾・2026-12-19 発注者)のサーバー側(DB を読む)。
 *
 * ⚠相手のページに出すのは: 会社名・電話・ロゴ・(選んだときだけ)町名までの住所・部屋名・面積・間取り図の画像・3D・写真・動画。
 *   ファイルの元の名前・物件ID・所有者・番地・建物名は渡さない(この形に入れない)。元の PDF と USDZ は出さない。
 * ⚠写真と間取り図の画像は、配るときに位置情報などの記録を外す(写真の共有リンクと同じ cleanPhotoForShare)。
 *   動画は入れるときに撮った場所を消してある(第3弾)。
 */
import prisma from "@/lib/prisma";
import { coarsePropertyLocation } from "@/lib/sale-dm-letter/tags";
import { loadCompanyForSharePage } from "@/lib/photo-share/store";
import { centsFromAreaString, tatamiFromCents } from "./area";
import { ROOM_FILE_KIND, roomModelFormatFromName, toAddressMode, type RoomModelFormat, type RoomShareAddressMode } from "./constants";

export { ROOM_SHARE_ADDRESS_LABELS, ROOM_SHARE_ADDRESS_MODES, toAddressMode, type RoomShareAddressMode } from "./constants";
import { isUuid, loadRooms, type RoomDto } from "./server";

/** 公開ページで回して見せる 3D(USDZ は出さない)。 */
export type PublicModelFormat = Exclude<RoomModelFormat, "usdz">;

export type PublicRoomDto = {
  name: string;
  areaSqm: string | null;
  tatami: string | null;
  pages: { id: string; width: number | null; height: number | null; hasThumb: boolean }[];
  models: { id: string; format: PublicModelFormat }[];
  media: { id: string; kind: "photo" | "video"; hasThumb: boolean }[];
};

export type PublicRoomsView = {
  companyName: string;
  companyTel: string | null;
  logo: string | null;
  /** 町名まで(住所を出さない設定・読めない住所は null)。 */
  location: string | null;
  totalAreaSqm: string;
  totalTatami: string;
  roomsWithoutArea: number;
  rooms: PublicRoomDto[];
};

/** 社内の部屋の形から、公開してよいものだけを抜き出す(ファイル名・日時・PDF を落とす)。 */
export function toPublicRoom(room: RoomDto): PublicRoomDto {
  const cents = centsFromAreaString(room.areaSqm);
  return {
    name: room.name,
    areaSqm: room.areaSqm,
    tatami: cents === null ? null : tatamiFromCents(cents),
    pages: (room.floorplan?.pages ?? []).map((p) => ({ id: p.id, width: p.width, height: p.height, hasThumb: p.hasThumb })),
    models: room.models.flatMap((m) => (m.format === "usdz" ? [] : [{ id: m.id, format: m.format }])),
    media: room.media.map((m) => ({ id: m.id, kind: m.kind, hasThumb: m.hasThumb })),
  };
}

export type OpenRoomShare = { id: string; propertyId: string; addressMode: RoomShareAddressMode };

/** 使えるリンクだけ返す。止めた・作り直して古くなった・アーカイブした物件は null(見分けさせない)。 */
export async function loadOpenRoomShare(publicId: string): Promise<OpenRoomShare | null> {
  const share = await prisma.propertyRoomShare.findUnique({
    where: { publicId },
    select: { id: true, propertyId: true, addressMode: true, revokedAt: true, property: { select: { isArchived: true } } },
  });
  if (!share || share.revokedAt || share.property.isArchived) return null;
  return { id: share.id, propertyId: share.propertyId, addressMode: toAddressMode(share.addressMode) };
}

/** 相手のページの中身。⚠物件から読むのは住所(町名までに丸める)だけ。 */
export async function loadPublicRoomsView(share: OpenRoomShare): Promise<PublicRoomsView> {
  const [rooms, property, company] = await Promise.all([
    loadRooms(share.propertyId),
    share.addressMode === "town"
      ? prisma.property.findUnique({ where: { id: share.propertyId }, select: { address: true } })
      : Promise.resolve(null),
    loadCompanyForSharePage(),
  ]);
  return {
    ...company,
    location: share.addressMode === "town" ? coarsePropertyLocation(property?.address ?? null) : null,
    totalAreaSqm: rooms.totalAreaSqm,
    totalTatami: rooms.totalTatami,
    roomsWithoutArea: rooms.roomsWithoutArea,
    rooms: rooms.rooms.map(toPublicRoom),
  };
}

/** 公開ページから開けるファイルの種類(元の PDF・送っている途中・仕上げ中のものは入れない)。 */
const PUBLIC_FILE_KINDS = [ROOM_FILE_KIND.floorplanPage, ROOM_FILE_KIND.photo, ROOM_FILE_KIND.video, ROOM_FILE_KIND.model];

export type PublicRoomFile = {
  kind: string;
  storageKey: string;
  thumbKey: string | null;
  mimeType: string;
  fileName: string;
  fileSize: number;
};

/** その物件の、公開してよいファイル1つ。USDZ・読めない 3D は null。 */
export async function findPublicRoomFile(propertyId: string, fileId: string): Promise<PublicRoomFile | null> {
  if (!isUuid(fileId)) return null;
  const file = await prisma.propertyRoomFile.findFirst({
    where: { id: fileId.toLowerCase(), propertyId, kind: { in: PUBLIC_FILE_KINDS } },
    select: { kind: true, storageKey: true, thumbKey: true, mimeType: true, fileName: true, fileSize: true },
  });
  if (!file) return null;
  if (file.kind === ROOM_FILE_KIND.model) {
    const format = roomModelFormatFromName(file.fileName);
    if (!format || format === "usdz") return null;
  }
  return file;
}

/** 開かれた回数を1つ増やす(数えられなくても表示は止めない)。 */
export async function countRoomShareView(shareId: string): Promise<void> {
  await prisma.propertyRoomShare.update({ where: { id: shareId }, data: { viewCount: { increment: 1 } } }).catch(() => undefined);
}
