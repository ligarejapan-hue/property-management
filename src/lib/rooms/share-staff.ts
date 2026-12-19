/**
 * 「間取り・3D」タブの公開リンク(社内・2026-12-19 発注者)。1物件に1本だけ・期限なし。
 * 作る(作り直す)=新しい publicId にする(前のリンクは使えなくなる)・止める=revokedAt・住所の出し方を変える。
 * ⚠URL はリンクを扱える人(物件の編集)にだけ・使えるリンクだけ返す。
 */
import prisma from "@/lib/prisma";
import { photoShareBaseUrl } from "@/lib/photo-share/staff-store";
import { buildRoomShareToken, buildRoomShareUrl, roomShareKey } from "./share-token";
import { toAddressMode, type RoomShareAddressMode } from "./share-store";

export type RoomShareView = {
  state: "active" | "stopped";
  /** 物件をアーカイブしている=相手は開けない(URL も返さない)。アーカイブを外すと、止めていなければまた開ける。 */
  archived: boolean;
  addressMode: RoomShareAddressMode;
  viewCount: number;
  createdByName: string | null;
  updatedAt: string;
  /** リンクを扱える人にだけ・使えるリンクで設定が済んでいるときだけ。 */
  url: string | null;
};

export type RoomShareResponse = {
  share: RoomShareView | null;
  /** 作る・止める・作り直す・住所の出し方を変えるができるか(物件の編集)。 */
  canManage: boolean;
  /** 署名の鍵と公開の URL が設定済みか(無ければ作れない)。 */
  configured: boolean;
};

export const ROOM_SHARE_VIEW_SELECT = {
  publicId: true, addressMode: true, revokedAt: true, viewCount: true, updatedAt: true, createdBy: { select: { name: true } },
  property: { select: { isArchived: true } },
} as const;

type ShareRow = {
  publicId: string; addressMode: string; revokedAt: Date | null; viewCount: number; updatedAt: Date;
  createdBy: { name: string | null } | null;
  property: { isArchived: boolean };
};

export async function roomShareContext() {
  const baseUrl = await photoShareBaseUrl();
  const key = roomShareKey();
  return { key, baseUrl, configured: !!key && !!baseUrl };
}

export function toRoomShareView(
  row: ShareRow, opts: { canManage: boolean; key: Buffer | null; baseUrl: string | null },
): RoomShareView {
  const state = row.revokedAt ? "stopped" : "active";
  const archived = row.property.isArchived;
  const url = opts.canManage && state === "active" && !archived && opts.key && opts.baseUrl
    ? buildRoomShareUrl(opts.baseUrl, buildRoomShareToken(row.publicId, opts.key)) : null;
  return {
    state, archived, addressMode: toAddressMode(row.addressMode), viewCount: row.viewCount, createdByName: row.createdBy?.name ?? null,
    updatedAt: row.updatedAt.toISOString(), url,
  };
}

export async function loadRoomShareResponse(propertyId: string, canManage: boolean): Promise<RoomShareResponse> {
  const [row, ctx] = await Promise.all([
    prisma.propertyRoomShare.findUnique({ where: { propertyId }, select: ROOM_SHARE_VIEW_SELECT }),
    roomShareContext(),
  ]);
  return { share: row ? toRoomShareView(row, { ...ctx, canManage }) : null, canManage, configured: ctx.configured };
}
