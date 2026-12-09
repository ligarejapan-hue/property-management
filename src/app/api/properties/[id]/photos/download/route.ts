import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requirePropertyPhotos } from "@/lib/photo-share/guard";
import { batchLimitError, parseIdsParam, PHOTO_BATCH_MAX_COUNT } from "@/lib/photo-share/constants";
import { attachmentDisposition, internalPhotoBaseName, photoEntryName } from "@/lib/photo-share/names";
import { photoKeysOf, photoZipEntries, readStoredBytes, STORED_PHOTO_SELECT } from "@/lib/photo-share/store";
import { zipStream } from "@/lib/photo-share/zip";
import { internalZipSlots, withRelease } from "@/lib/photo-share/slots";

type Ctx = { params: Promise<{ id: string }> };

const MIME_OF: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const idsSchema = z.array(z.string().uuid()).min(1, "写真を選んでください").max(PHOTO_BATCH_MAX_COUNT, `一度に扱えるのは${PHOTO_BATCH_MAX_COUNT}枚までです`);

/**
 * 写真タブで選んだ写真をまとめてダウンロード(社内の人向け・2026-12-09 発注者)。
 * 1枚なら写真そのもの、2枚以上は ZIP 1つ(流しながら作る)。元の大きさのまま(社内は位置情報も元のまま=発注者決定)。
 * 権限は写真タブを見られる人と同じ(物件の閲覧+その物件を扱えること)。
 */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const propertyId = z.string().uuid().parse((await ctx.params).id);
    const { session, property } = await requirePropertyPhotos(propertyId, "read");
    const parsed = idsSchema.safeParse(parseIdsParam(new URL(request.url).searchParams.get("ids")));
    if (!parsed.success) throw new ApiError(422, parsed.error.issues[0]?.message ?? "写真の選び方が正しくありません", "VALIDATION_ERROR");
    const rows = await prisma.propertyPhoto.findMany({
      where: { propertyId, id: { in: parsed.data } },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: STORED_PHOTO_SELECT,
    });
    const photos = rows.filter((p) => photoKeysOf(propertyId, p) !== null);
    if (photos.length === 0) throw new ApiError(404, "ダウンロードできる写真がありません", "NOT_FOUND");
    const limit = batchLimitError(photos.length, photos.reduce((s, p) => s + Math.max(0, p.fileSize), 0));
    if (limit) throw new ApiError(413, limit, "PHOTO_BATCH_TOO_LARGE");

    const now = new Date();
    const base = internalPhotoBaseName(property, now);
    await writeAuditLog({
      userId: session.id, action: "photo_download", targetTable: "properties", targetId: propertyId,
      detail: { count: photos.length },
    });

    if (photos.length === 1) {
      const keys = photoKeysOf(propertyId, photos[0])!;
      const bytes = await readStoredBytes(keys.fileKey);
      if (!bytes) throw new ApiError(404, "写真のファイルが見つかりません", "NOT_FOUND");
      const name = photoEntryName(base, 0, 1, keys.ext);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "Content-Type": MIME_OF[keys.ext], "Content-Length": String(bytes.length), "Cache-Control": "private, no-store",
          "Content-Disposition": attachmentDisposition(name, `photo_01.${keys.ext}`), "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const release = internalZipSlots.acquire();
    if (!release) throw new ApiError(429, "ほかのダウンロードが終わるまで、少し待ってからもう一度お試しください", "BUSY");
    const total = photos.length;
    const entries = photoZipEntries(propertyId, photos, (i, ext) => photoEntryName(base, i, total, ext), (b) => b);
    return new Response(withRelease(zipStream(entries), release), {
      status: 200,
      headers: {
        "Content-Type": "application/zip", "Cache-Control": "private, no-store",
        "Content-Disposition": attachmentDisposition(`${base}.zip`, "photos.zip"), "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
