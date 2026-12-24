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
  /** 3D(Polycam・Scaniverse など)。置き場には 8MB ずつに分けて置く(下の ROOM_UPLOAD_CHUNK_BYTES)。 */
  model: "model",
  /** 3D を送っている途中(全部届いたら model に変える・1日たったら掃除する)。 */
  modelUpload: "model_upload",
  /** 部屋の写真(第3弾)。1枚で置く・縮小画像は thumbKey。 */
  photo: "photo",
  /** 部屋の動画(第3弾)。3D と同じく 8MB ずつ分けて置く。 */
  video: "video",
  /** 動画を送っている途中。 */
  videoUpload: "video_upload",
  /** 動画を送り終え、撮った場所を消している途中(新しい部分は受け付けない)。 */
  videoFinalizing: "video_finalizing",
} as const;

// ---------------------------------------------------------------
// 3D(第2弾・2026-12-18 発注者)
// ---------------------------------------------------------------

/** 3D のファイルの上限(1つ)。 */
export const MAX_ROOM_MODEL_BYTES = 300 * 1024 * 1024;
/** 1物件の部屋のファイルの合計の上限(間取り図・3D・写真・動画を合わせて)。 */
export const MAX_PROPERTY_ROOM_BYTES = 3 * 1024 * 1024 * 1024;
/** 1部屋の 3D の数の上限。 */
export const MAX_MODELS_PER_ROOM = 10;
/**
 * 大きなファイルは、この大きさに分けて1つずつ送り、そのまま分けて置く。
 * nginx(12MB)と proxy(10MB)の上限の内側=どちらの設定も変えずに済む。⚠置いたあとで変えない(分け方が変わると読めなくなる)。
 */
export const ROOM_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
/** 送っている途中のまま、この時間がたったものは掃除する。 */
export const ROOM_UPLOAD_STALE_MS = 24 * 60 * 60 * 1000;

export const ROOM_MODEL_FORMATS = {
  glb: { label: "GLB", mimeType: "model/gltf-binary" },
  usdz: { label: "USDZ", mimeType: "model/vnd.usdz+zip" },
  ply: { label: "PLY", mimeType: "application/octet-stream" },
  spz: { label: "SPZ", mimeType: "application/octet-stream" },
} as const;
export type RoomModelFormat = keyof typeof ROOM_MODEL_FORMATS;
export const ROOM_MODEL_ACCEPT = ".glb,.usdz,.ply,.spz";
export const ROOM_MODEL_FORMATS_LABEL = "GLB・USDZ・PLY・SPZ";

/** ファイル名の拡張子から 3D の形式(対応していなければ null)。 */
export function roomModelFormatFromName(fileName: string): RoomModelFormat | null {
  const m = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  const ext = m ? m[1].toLowerCase() : "";
  return Object.prototype.hasOwnProperty.call(ROOM_MODEL_FORMATS, ext) ? (ext as RoomModelFormat) : null;
}

/** 分けた数。 */
export function chunkCountFor(fileSize: number): number {
  return Math.ceil(fileSize / ROOM_UPLOAD_CHUNK_BYTES);
}

/** index 番目(0から)の大きさ。範囲の外なら null。 */
export function expectedChunkLength(fileSize: number, index: number): number | null {
  const count = chunkCountFor(fileSize);
  if (!Number.isInteger(index) || index < 0 || index >= count) return null;
  return index < count - 1 ? ROOM_UPLOAD_CHUNK_BYTES : fileSize - ROOM_UPLOAD_CHUNK_BYTES * (count - 1);
}

/** 大きさの表示(12.3MB など)。 */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(1)}GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1024))}KB`;
}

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

// ---------------------------------------------------------------
// 写真・動画(第3弾・2026-12-18 発注者)
// ---------------------------------------------------------------

/** 部屋の写真の上限(1枚・今の写真と同じ 8MB)。 */
export const MAX_ROOM_PHOTO_BYTES = 8 * 1024 * 1024;
/** 部屋の動画の上限(1つ)。 */
export const MAX_ROOM_VIDEO_BYTES = 500 * 1024 * 1024;
/** 1部屋の写真と動画を合わせた数の上限。 */
export const MAX_MEDIA_PER_ROOM = 60;
/** 撮った場所を探す箱(moov)の大きさの上限(これより大きい動画の入れ物は読まない)。 */
export const MAX_VIDEO_MOOV_BYTES = 64 * 1024 * 1024;

export const ROOM_PHOTO_MIMES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;
export const ROOM_PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp,.heic,.heif";

export const ROOM_VIDEO_FORMATS = {
  mp4: { label: "MP4", mimeType: "video/mp4" },
  mov: { label: "MOV", mimeType: "video/quicktime" },
  m4v: { label: "M4V", mimeType: "video/mp4" },
} as const;
export type RoomVideoFormat = keyof typeof ROOM_VIDEO_FORMATS;
export const ROOM_VIDEO_ACCEPT = "video/mp4,video/quicktime,.mp4,.mov,.m4v";
export const ROOM_VIDEO_FORMATS_LABEL = "MP4・MOV";

/** ファイル名の拡張子から動画の形式(対応していなければ null)。 */
export function roomVideoFormatFromName(fileName: string): RoomVideoFormat | null {
  const m = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  const ext = m ? m[1].toLowerCase() : "";
  return Object.prototype.hasOwnProperty.call(ROOM_VIDEO_FORMATS, ext) ? (ext as RoomVideoFormat) : null;
}

// ---------------------------------------------------------------
// 公開リンク(第4弾・2026-12-19 発注者)
// ---------------------------------------------------------------

/** 住所の出し方。town=町名まで / none=出さない。 */
export const ROOM_SHARE_ADDRESS_MODES = ["town", "none"] as const;
export type RoomShareAddressMode = (typeof ROOM_SHARE_ADDRESS_MODES)[number];
export const ROOM_SHARE_ADDRESS_LABELS: Record<RoomShareAddressMode, string> = {
  town: "町名まで出す",
  none: "住所を出さない",
};
export const toAddressMode = (v: string): RoomShareAddressMode => (v === "none" ? "none" : "town");
