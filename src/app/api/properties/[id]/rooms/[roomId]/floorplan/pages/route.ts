/**
 * 間取り図のページの画像(ブラウザが PDF の1ページを PNG にして送る・2026-12-18 発注者)。
 * POST multipart { floorplanId, pageNo, image: PNG, thumb?: JPEG }
 * - PDF が差し替えられた・消されたあとに届いたページは 404(保存しない)
 * - 同じページが2回届いたら 409(先に届いた方を使う)
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { assertImportMultipartBodySize } from "@/lib/import-body-size";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { getStorage } from "@/lib/storage";
import {
  MAX_FLOORPLAN_PAGE_BYTES,
  MAX_FLOORPLAN_PAGE_EDGE,
  MAX_FLOORPLAN_THUMB_BYTES,
  ROOM_FILE_KIND,
} from "@/lib/rooms/constants";
import {
  assertRoomStorageQuota,
  deleteStorageKeysBestEffort,
  isJpegBuffer,
  isUuid,
  pngSize,
  requireRoomProperty,
  roomNotFound,
  roomStorageKey,
} from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; roomId: string }> };
const ROUTE = "POST /api/properties/[id]/rooms/[roomId]/floorplan/pages";

function floorplanGone(): ApiError {
  return new ApiError(404, "間取り図が差し替えられたか、削除されました。画面を読み込み直してください", "NOT_FOUND");
}

export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { id, roomId } = await params;
    const { session } = await requireRoomProperty(id, "write");
    if (!isUuid(roomId)) throw roomNotFound();
    assertImportMultipartBodySize(request, MAX_FLOORPLAN_PAGE_BYTES + MAX_FLOORPLAN_THUMB_BYTES);

    const form = await request.formData();
    const floorplanId = String(form.get("floorplanId") ?? "");
    const pageNo = Number(form.get("pageNo"));
    const image = form.get("image");
    const thumb = form.get("thumb");
    if (!isUuid(floorplanId)) throw floorplanGone();
    if (!Number.isInteger(pageNo) || pageNo < 1) {
      throw new ApiError(422, "ページの番号が正しくありません", "VALIDATION_ERROR");
    }
    if (!(image instanceof Blob) || image.size === 0 || image.size > MAX_FLOORPLAN_PAGE_BYTES) {
      throw new ApiError(422, "ページの画像が大きすぎるか、空です", "VALIDATION_ERROR");
    }
    const imageBuf = Buffer.from(await image.arrayBuffer());
    const size = pngSize(imageBuf);
    if (!size || size.width < 1 || size.height < 1 || size.width > MAX_FLOORPLAN_PAGE_EDGE || size.height > MAX_FLOORPLAN_PAGE_EDGE) {
      throw new ApiError(422, "ページの画像が PNG ではないか、大きさが正しくありません", "VALIDATION_ERROR");
    }
    let thumbBuf: Buffer | null = null;
    if (thumb instanceof Blob && thumb.size > 0) {
      const buf = Buffer.from(await thumb.arrayBuffer());
      // 使えないサムネイルは捨てる(一覧はページの画像で出る)。
      if (thumb.size <= MAX_FLOORPLAN_THUMB_BYTES && isJpegBuffer(buf)) thumbBuf = buf;
    }

    const pdf = await prisma.propertyRoomFile.findFirst({
      where: { id: floorplanId, roomId, propertyId: id, kind: ROOM_FILE_KIND.floorplanPdf },
      select: { pageCount: true },
    });
    if (!pdf) throw floorplanGone();
    if (pageNo > (pdf.pageCount ?? 0)) {
      throw new ApiError(422, "ページの番号が PDF のページ数を超えています", "VALIDATION_ERROR");
    }

    const storage = getStorage();
    const imageKey = roomStorageKey(id, roomId, "png");
    const storedImage = await storage.upload(imageBuf, { key: imageKey, mimeType: "image/png", fileName: `page-${pageNo}.png` });
    const stored: string[] = [storedImage.key || imageKey];
    let thumbKey: string | null = null;
    try {
      if (thumbBuf) {
        const k = roomStorageKey(id, roomId, "jpg");
        const r = await storage.upload(thumbBuf, { key: k, mimeType: "image/jpeg", fileName: `page-${pageNo}-thumb.jpg` });
        thumbKey = r.key || k;
        stored.push(thumbKey);
      }
      const pageBytes = imageBuf.length + (thumbBuf?.length ?? 0);
      const page = await prisma.$transaction(async (tx) => {
        await lockPropertyRecordForWrite(tx, id, session);
        const current = await tx.propertyRoomFile.findFirst({
          where: { id: floorplanId, roomId, propertyId: id, kind: ROOM_FILE_KIND.floorplanPdf },
          select: { id: true },
        });
        if (!current) throw floorplanGone();
        const dup = await tx.propertyRoomFile.findFirst({ where: { parentId: floorplanId, pageNo }, select: { id: true } });
        if (dup) throw new ApiError(409, "このページの画像はもう登録されています", "CONFLICT");
        // 物件の部屋のファイルの合計 3GB(@codex #853)。
        await assertRoomStorageQuota(tx, id, pageBytes);
        return tx.propertyRoomFile.create({
          data: {
            roomId,
            propertyId: id,
            kind: ROOM_FILE_KIND.floorplanPage,
            storageKey: stored[0],
            thumbKey,
            fileName: `page-${pageNo}.png`,
            // 縮小画像の分も含めた大きさ(合計の上限を数えるため)。
            fileSize: pageBytes,
            mimeType: "image/png",
            parentId: floorplanId,
            pageNo,
            width: size.width,
            height: size.height,
            sortOrder: pageNo,
            createdById: session.id,
          },
          select: { id: true, pageNo: true, width: true, height: true, thumbKey: true },
        });
      });
      return apiResponse(
        { data: { id: page.id, pageNo: page.pageNo, width: page.width, height: page.height, hasThumb: !!page.thumbKey } },
        201,
      );
    } catch (error) {
      await deleteStorageKeysBestEffort(stored, ROUTE);
      throw error;
    }
  } catch (error) {
    return handleApiError(error);
  }
}
