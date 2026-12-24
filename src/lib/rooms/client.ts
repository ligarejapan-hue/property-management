/**
 * 「間取り・3D」タブの画面から呼ぶ API(2026-12-18 発注者)。
 */
import type { RoomDto, RoomMediaDto, RoomModelDto, RoomPageDto, RoomsResponse } from "./server";
import type { RoomShareResponse, RoomShareView } from "./share-staff";
import {
  MAX_FLOORPLAN_PDF_BYTES,
  MAX_ROOM_MODEL_BYTES,
  MAX_ROOM_PHOTO_BYTES,
  MAX_ROOM_VIDEO_BYTES,
  ROOM_MODEL_FORMATS_LABEL,
  ROOM_VIDEO_FORMATS_LABEL,
  roomFileUrl,
  roomModelFormatFromName,
  roomVideoFormatFromName,
  type RoomShareAddressMode,
} from "./constants";
import { prepareHeifPhotoForUpload } from "@/lib/field-survey-photo-prepare";
import { isPhotoCandidate } from "@/lib/heic-photo-rules";
import { appendPhotoThumbnail } from "@/lib/photo-thumbnail";
import { renderPdfPages } from "./pdf-render-client";

export type { RoomDto, RoomMediaDto, RoomModelDto, RoomPageDto, RoomsResponse };
export type { RoomShareResponse, RoomShareView };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      body?.error?.message ??
      (res.status === 413 ? "ファイルが大きすぎます" : `うまくいきませんでした(${res.status})`);
    throw Object.assign(new Error(message), { status: res.status, code: body?.error?.code ?? null });
  }
  return (body as { data: T }).data;
}

const base = (propertyId: string) => `/api/properties/${encodeURIComponent(propertyId)}/rooms`;
const json = (method: string, data: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(data),
});

export function fetchRooms(propertyId: string): Promise<RoomsResponse> {
  return call(base(propertyId));
}

export function createRoom(propertyId: string, data: { name?: string; areaSqm?: string | null }): Promise<RoomDto> {
  return call(base(propertyId), json("POST", data));
}

export function updateRoom(
  propertyId: string,
  roomId: string,
  data: { name?: string; areaSqm?: string | null; areaFromPdf?: string },
): Promise<RoomDto> {
  return call(`${base(propertyId)}/${encodeURIComponent(roomId)}`, json("PATCH", data));
}

export function deleteRoom(propertyId: string, roomId: string): Promise<unknown> {
  return call(`${base(propertyId)}/${encodeURIComponent(roomId)}`, { method: "DELETE" });
}

export function reorderRooms(propertyId: string, roomIds: string[]): Promise<RoomsResponse> {
  return call(`${base(propertyId)}/reorder`, json("PUT", { roomIds }));
}

export function deleteFloorplan(propertyId: string, roomId: string): Promise<RoomDto> {
  return call(`${base(propertyId)}/${encodeURIComponent(roomId)}/floorplan`, { method: "DELETE" });
}

/** 画面で先に確かめる(サーバーも同じ確かめをする)。 */
export function floorplanFileError(file: File): string | null {
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf) return "PDF ではありません。PanoRoom で書き出した PDF を選んでください";
  if (file.size === 0) return "空のファイルです";
  if (file.size > MAX_FLOORPLAN_PDF_BYTES) {
    return `間取り図の PDF は ${MAX_FLOORPLAN_PDF_BYTES / 1024 / 1024}MB までです`;
  }
  return null;
}

export type FloorplanUploadResult = { room: RoomDto; failedPages: number[] };

/** ページの画像を作って送る(足りないページだけ)。pdfData を渡さなければ、保存した PDF を読み直す。 */
export async function ensureFloorplanPages(
  propertyId: string,
  room: RoomDto,
  pdfData?: ArrayBuffer,
): Promise<number[]> {
  const fp = room.floorplan;
  if (!fp) return [];
  const have = new Set(fp.pages.map((p) => p.pageNo));
  const missing = Array.from({ length: fp.pageCount }, (_, i) => i + 1).filter((n) => !have.has(n));
  if (missing.length === 0) return [];
  let data = pdfData;
  if (!data) {
    const res = await fetch(roomFileUrl(propertyId, fp.id));
    if (!res.ok) return missing;
    data = await res.arrayBuffer();
  }
  const failedUploads: number[] = [];
  const { failed } = await renderPdfPages(
    data,
    async (page) => {
      const form = new FormData();
      form.append("floorplanId", fp.id);
      form.append("pageNo", String(page.pageNo));
      form.append("image", page.image, `page-${page.pageNo}.png`);
      if (page.thumb) form.append("thumb", page.thumb, `page-${page.pageNo}-thumb.jpg`);
      try {
        await call<RoomPageDto>(`${base(propertyId)}/${encodeURIComponent(room.id)}/floorplan/pages`, {
          method: "POST",
          body: form,
        });
      } catch (e) {
        // 同じページがもう入っている(409)は成功とみなす。
        if ((e as { status?: number }).status !== 409) failedUploads.push(page.pageNo);
      }
    },
    { pages: missing },
  );
  return [...new Set([...failed, ...failedUploads])].sort((a, b) => a - b);
}

/** 間取り図の PDF を入れる(差し替える)→ ページの画像を作って送る。 */
export async function uploadFloorplan(propertyId: string, roomId: string, file: File): Promise<FloorplanUploadResult> {
  const err = floorplanFileError(file);
  if (err) throw new Error(err);
  const form = new FormData();
  form.append("file", file);
  const room = await call<RoomDto>(`${base(propertyId)}/${encodeURIComponent(roomId)}/floorplan`, {
    method: "PUT",
    body: form,
  });
  let failedPages: number[];
  try {
    failedPages = await ensureFloorplanPages(propertyId, room, await file.arrayBuffer());
  } catch {
    failedPages = Array.from({ length: room.floorplan?.pageCount ?? 0 }, (_, i) => i + 1);
  }
  return { room, failedPages };
}

// ---------------------------------------------------------------
// 3D(第2弾)
// ---------------------------------------------------------------

/** 画面で先に確かめる(サーバーも同じ確かめをする)。 */
export function modelFileError(file: File): string | null {
  if (!roomModelFormatFromName(file.name)) {
    return `「${file.name}」は入れられません。対応している形式: ${ROOM_MODEL_FORMATS_LABEL}`;
  }
  if (file.size === 0) return "空のファイルです";
  if (file.size > MAX_ROOM_MODEL_BYTES) return `3D のファイルは 1つ ${MAX_ROOM_MODEL_BYTES / 1024 / 1024}MB までです`;
  return null;
}

const CHUNK_RETRIES = 3;

export type ChunkedUploadOptions = { onProgress?: (sentBytes: number, totalBytes: number) => void; signal?: AbortSignal };

/** 3D を入れる(分けて送る)。 */
export async function uploadModel(propertyId: string, roomId: string, file: File, opts: ChunkedUploadOptions = {}): Promise<RoomDto> {
  const err = modelFileError(file);
  if (err) throw new Error(err);
  return uploadChunked(`${base(propertyId)}/${encodeURIComponent(roomId)}/models`, file, opts);
}

/**
 * 大きなファイルを入れる: 送り始める → 8MB ずつ送る(失敗したら3回まで送り直す)→ 送り終える。
 * 途中で失敗・中止したら、送っている途中のものを取り消す(サーバーに残さない)。
 */
async function uploadChunked(roomBase: string, file: File, opts: ChunkedUploadOptions): Promise<RoomDto> {
  const started = await call<{ id: string; chunkSize: number; chunkCount: number }>(
    roomBase,
    json("POST", { fileName: file.name, fileSize: file.size }),
  );
  const fileBase = `${roomBase}/${encodeURIComponent(started.id)}`;
  try {
    let sent = 0;
    opts.onProgress?.(0, file.size);
    for (let i = 0; i < started.chunkCount; i++) {
      const part = file.slice(i * started.chunkSize, Math.min(file.size, (i + 1) * started.chunkSize));
      for (let attempt = 1; ; attempt++) {
        if (opts.signal?.aborted) throw new Error("取り消しました");
        try {
          await call(`${fileBase}/chunks/${i}`, {
            method: "PUT",
            headers: { "Content-Type": "application/octet-stream" },
            body: part,
            signal: opts.signal,
          });
          break;
        } catch (e) {
          const status = (e as { status?: number }).status;
          // 中身の間違い(422)・見つからない(404)は送り直しても直らない。
          if (attempt >= CHUNK_RETRIES || status === 422 || status === 404 || opts.signal?.aborted) throw e;
        }
      }
      sent += part.size;
      opts.onProgress?.(sent, file.size);
    }
    return await call<RoomDto>(`${fileBase}/complete`, { method: "POST" });
  } catch (e) {
    // 送っている途中のものだけ取り消す(「送り終える」が届いていて返事だけ消えたときに、できあがった 3D を消さない)。
    await call(`${fileBase}?upload=1`, { method: "DELETE" }).catch(() => undefined);
    throw e;
  }
}

/** 3D を、同じ物件の別の部屋へ移す。返るのは、移す前の部屋(3D が1つ減ったもの)。 */
export function moveModel(propertyId: string, roomId: string, fileId: string, toRoomId: string): Promise<RoomDto> {
  return call(`${base(propertyId)}/${encodeURIComponent(roomId)}/models/${encodeURIComponent(fileId)}`, json("PATCH", { roomId: toRoomId }));
}

export function deleteModel(propertyId: string, roomId: string, fileId: string): Promise<RoomDto> {
  return call(`${base(propertyId)}/${encodeURIComponent(roomId)}/models/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------
// 写真・動画(第3弾)
// ---------------------------------------------------------------

/** 写真か動画か(どちらでもなければ null)。HEIC は写真(送る前に JPEG に変える)。 */
export function mediaKindOf(file: File): "photo" | "video" | null {
  if (roomVideoFormatFromName(file.name) || file.type === "video/mp4" || file.type === "video/quicktime") return "video";
  if (isPhotoCandidate(file)) return "photo";
  return null;
}

export function videoFileError(file: File): string | null {
  if (!roomVideoFormatFromName(file.name)) return `「${file.name}」は入れられません。動画の形式: ${ROOM_VIDEO_FORMATS_LABEL}`;
  if (file.size === 0) return "空のファイルです";
  if (file.size > MAX_ROOM_VIDEO_BYTES) return `動画は 1つ ${MAX_ROOM_VIDEO_BYTES / 1024 / 1024}MB までです`;
  return null;
}

/** 部屋の写真を入れる(HEIC は JPEG に変える・縮小画像を作って一緒に送る)。 */
export async function uploadRoomPhoto(propertyId: string, roomId: string, file: File): Promise<RoomDto> {
  const prepared = await prepareHeifPhotoForUpload(file);
  if (!prepared.ok) throw new Error(prepared.error);
  if (prepared.file.size > MAX_ROOM_PHOTO_BYTES) {
    throw new Error(`写真は 1枚 ${MAX_ROOM_PHOTO_BYTES / 1024 / 1024}MB までです`);
  }
  const form = new FormData();
  form.append("file", prepared.file);
  await appendPhotoThumbnail(form, prepared.file);
  return call(`${base(propertyId)}/${encodeURIComponent(roomId)}/photos`, { method: "POST", body: form });
}

/** 部屋の動画を入れる(分けて送る・サーバーが撮った場所を消す)。 */
export async function uploadRoomVideo(propertyId: string, roomId: string, file: File, opts: ChunkedUploadOptions = {}): Promise<RoomDto> {
  const err = videoFileError(file);
  if (err) throw new Error(err);
  return uploadChunked(`${base(propertyId)}/${encodeURIComponent(roomId)}/videos`, file, opts);
}

export function deleteRoomMedia(propertyId: string, roomId: string, media: Pick<RoomMediaDto, "id" | "kind">): Promise<RoomDto> {
  const folder = media.kind === "photo" ? "photos" : "videos";
  return call(`${base(propertyId)}/${encodeURIComponent(roomId)}/${folder}/${encodeURIComponent(media.id)}`, {
    method: "DELETE",
  });
}

export function reorderRoomMedia(propertyId: string, roomId: string, fileIds: string[]): Promise<RoomDto> {
  return call(`${base(propertyId)}/${encodeURIComponent(roomId)}/media/order`, json("PUT", { fileIds }));
}

// ---------------------------------------------------------------
// 公開リンク(第4弾・2026-12-19 発注者)
// ---------------------------------------------------------------

const shareUrl = (propertyId: string) => `${base(propertyId)}/share`;

export function fetchRoomShare(propertyId: string): Promise<RoomShareResponse> {
  return call(shareUrl(propertyId), { cache: "no-store" });
}

/** 作る・作り直す(どちらも新しいリンク=前のリンクは使えなくなる)。 */
export function createRoomShare(propertyId: string, addressMode: RoomShareAddressMode): Promise<RoomShareResponse> {
  return call(shareUrl(propertyId), json("POST", { addressMode }));
}

export function updateRoomShare(propertyId: string, addressMode: RoomShareAddressMode): Promise<RoomShareResponse> {
  return call(shareUrl(propertyId), json("PATCH", { addressMode }));
}

export function stopRoomShare(propertyId: string): Promise<RoomShareResponse> {
  return call(shareUrl(propertyId), { method: "DELETE" });
}
