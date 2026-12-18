/**
 * 部屋のファイルを開く(社内の画面用・2026-12-18 発注者)。
 * GET ?thumb=1(ページのサムネイル。無ければページの画像)・?download=1(ダウンロードとして保存させる)
 * 権限=物件の閲覧+現地担当は自分の物件だけ。部屋のファイルは /uploads からは開けない(uploads-authorization.ts)。
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError } from "@/lib/api-helpers";
import { getStorage } from "@/lib/storage";
import { isUuid, requireRoomProperty } from "@/lib/rooms/server";

type Ctx = { params: Promise<{ id: string; fileId: string }> };

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export async function GET(request: NextRequest, { params }: Ctx) {
  try {
    const { id, fileId } = await params;
    await requireRoomProperty(id, "read");
    if (!isUuid(fileId)) throw new ApiError(404, "ファイルが見つかりません", "NOT_FOUND");
    const file = await prisma.propertyRoomFile.findFirst({
      where: { id: fileId, propertyId: id },
      select: { storageKey: true, thumbKey: true, mimeType: true, fileName: true },
    });
    if (!file) throw new ApiError(404, "ファイルが見つかりません", "NOT_FOUND");

    const wantThumb = request.nextUrl.searchParams.get("thumb") === "1";
    const download = request.nextUrl.searchParams.get("download") === "1";
    const useThumb = wantThumb && !!file.thumbKey;
    const key = useThumb ? (file.thumbKey as string) : file.storageKey;
    const read = await getStorage().read(key);
    if (!read) throw new ApiError(404, "ファイルが見つかりません", "NOT_FOUND");

    const contentType = useThumb ? "image/jpeg" : file.mimeType;
    const ext = contentType === "application/pdf" ? "pdf" : contentType === "image/png" ? "png" : "jpg";
    const headers = new Headers({
      "Content-Type": contentType,
      "Content-Length": String(read.body.length),
      // 置き場の名前は使い回さない=中身は変わらない。権限を外された人がキャッシュで読める時間を短くする。
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": [
        download ? "attachment" : "inline",
        `filename="room-file.${ext}"`,
        `filename*=UTF-8''${encodeRfc5987(download ? file.fileName : `room-file.${ext}`)}`,
      ].join("; "),
    });
    return new NextResponse(new Uint8Array(read.body), { status: 200, headers });
  } catch (error) {
    return handleApiError(error);
  }
}
