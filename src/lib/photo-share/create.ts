/**
 * 共有リンクに入れる写真を確かめる(サーバー)。
 * - その物件の写真で、置き場が正しいものだけ(写真タブの並び順にそろえる)。
 * - 位置情報を外せる写真だけ(外せない写真は渡さない=数を返して画面で知らせる)。
 */
import prisma from "@/lib/prisma";
import { cleanPhotoForShare } from "./clean-image";
import { photoKeysOf, readStoredBytes, STORED_PHOTO_SELECT } from "./store";

export async function shareablePhotoIds(
  propertyId: string, wanted: string[],
): Promise<{ ids: string[]; skipped: number; totalBytes: number }> {
  const unique = [...new Set(wanted)];
  const rows = await prisma.propertyPhoto.findMany({
    where: { propertyId, id: { in: unique } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: STORED_PHOTO_SELECT,
  });
  const ids: string[] = [];
  let totalBytes = 0;
  // 1枚ずつ読んで確かめる(メモリに載るのは1枚分)。
  for (const p of rows) {
    const keys = photoKeysOf(propertyId, p);
    if (!keys) continue;
    let bytes: Buffer | null = null;
    try {
      bytes = await readStoredBytes(keys.fileKey);
    } catch {
      bytes = null;
    }
    if (!bytes || !cleanPhotoForShare(bytes, p.mimeType)) continue;
    ids.push(p.id);
    totalBytes += bytes.length;
  }
  return { ids, skipped: unique.length - ids.length, totalBytes };
}
