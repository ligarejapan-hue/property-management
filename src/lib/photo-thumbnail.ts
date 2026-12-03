/**
 * 一覧用の小さな写真(サムネイル)をブラウザで作る(2026-12-03 発注者 案A)。
 * - 長い辺 480px・JPEG。向きは画素に焼き込み(createImageBitmap の from-image)、透過は白で敷く。
 * - canvas を通すので EXIF(位置情報を含む)は残らない。サーバーでも念のため除去する。
 * - 作れなかったら null(元の写真だけで保存する=一覧は今までどおり元の写真で出る)。
 * - 画像の中身・ファイル名を console に出さない。
 */
import { fitWithinMaxEdge } from "@/lib/field-survey-photo-prepare";
import {
  PHOTO_THUMBNAIL_FIELD,
  PHOTO_THUMBNAIL_JPEG_QUALITY,
  PHOTO_THUMBNAIL_MAX_BYTES,
  PHOTO_THUMBNAIL_MAX_EDGE,
} from "@/lib/photo-thumbnail-rules";

export async function makePhotoThumbnail(source: Blob): Promise<Blob | null> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return null;
  if (source.type && !source.type.startsWith("image/")) return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  } catch {
    return null;
  }
  try {
    const { width, height } = fitWithinMaxEdge(bitmap.width, bitmap.height, PHOTO_THUMBNAIL_MAX_EDGE);
    if (width <= 0 || height <= 0) return null;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", PHOTO_THUMBNAIL_JPEG_QUALITY));
    if (!blob || blob.size === 0 || blob.size > PHOTO_THUMBNAIL_MAX_BYTES) return null;
    return blob;
  } catch {
    return null;
  } finally {
    bitmap.close?.();
  }
}

/** 送る FormData にサムネイルを足す(作れなければ何もしない)。 */
export async function appendPhotoThumbnail(formData: FormData, source: Blob): Promise<void> {
  const thumb = await makePhotoThumbnail(source);
  if (thumb) formData.append(PHOTO_THUMBNAIL_FIELD, thumb, "thumbnail.jpg");
}
