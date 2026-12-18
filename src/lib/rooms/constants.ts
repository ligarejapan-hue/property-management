/**
 * 物件の「間取り・3D」タブの決まり(2026-12-18 発注者)。画面とサーバーの両方で使う。
 */

/** 画面と公開ページに出す注記(発注者の文言のまま)。 */
export const ROOM_AREA_CAUTION =
  "スキャンの数値のため数cmの誤差があります。広告・契約には登記簿・図面の面積を使用してください。";

/** 部屋名の長さの上限。 */
export const ROOM_NAME_MAX = 40;
/** 1物件の部屋の数の上限。 */
export const MAX_ROOMS_PER_PROPERTY = 100;

/** 間取り図の PDF の上限(1つ)。 */
export const MAX_FLOORPLAN_PDF_BYTES = 20 * 1024 * 1024;
/** 間取り図の PDF のページ数の上限。 */
export const MAX_FLOORPLAN_PAGES = 30;
/** ページの画像(PNG)の上限(1枚)。 */
export const MAX_FLOORPLAN_PAGE_BYTES = 8 * 1024 * 1024;
/** ページのサムネイルの上限(1枚)。 */
export const MAX_FLOORPLAN_THUMB_BYTES = 512 * 1024;
/** ページの画像の長い辺(ブラウザで作る大きさ)。 */
export const FLOORPLAN_PAGE_LONG_EDGE = 2400;
/** ページのサムネイルの長い辺。 */
export const FLOORPLAN_THUMB_LONG_EDGE = 480;
/** ページの画像として受け付ける最大の辺(ブラウザが作る大きさ+余裕)。 */
export const MAX_FLOORPLAN_PAGE_EDGE = 4096;

export const ROOM_FILE_KIND = {
  floorplanPdf: "floorplan_pdf",
  floorplanPage: "floorplan_page",
} as const;

export type RoomFileKind = (typeof ROOM_FILE_KIND)[keyof typeof ROOM_FILE_KIND];

export const ROOM_AREA_SOURCE = { pdf: "pdf", manual: "manual" } as const;
export type RoomAreaSource = (typeof ROOM_AREA_SOURCE)[keyof typeof ROOM_AREA_SOURCE];

/** 部屋のファイルの置き場の先頭。`/uploads` からは配らない(部屋の道だけ・uploads-authorization.ts)。 */
export const ROOM_STORAGE_PREFIX = "property-rooms/";

/** 部屋のファイルの置き場か(先頭の「./」「/」や大文字小文字の違いでもすり抜けない)。 */
export function isPropertyRoomStorageKey(key: string): boolean {
  return /^(?:\.?\/+)*property-rooms\//i.test(key);
}

/** 画面から部屋のファイルを開く道。 */
export function roomFileUrl(
  propertyId: string,
  fileId: string,
  opts: { thumb?: boolean; download?: boolean } = {},
): string {
  const q = new URLSearchParams();
  if (opts.thumb) q.set("thumb", "1");
  if (opts.download) q.set("download", "1");
  const qs = q.toString();
  return `/api/properties/${encodeURIComponent(propertyId)}/rooms/files/${encodeURIComponent(fileId)}${qs ? `?${qs}` : ""}`;
}
