/**
 * 「間取り・3D」タブの画面から呼ぶ API(2026-12-18 発注者)。
 */
import type { RoomDto, RoomPageDto, RoomsResponse } from "./server";
import { roomFileUrl, MAX_FLOORPLAN_PDF_BYTES } from "./constants";
import { renderPdfPages } from "./pdf-render-client";

export type { RoomDto, RoomPageDto, RoomsResponse };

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
