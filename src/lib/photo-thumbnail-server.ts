/**
 * ブラウザが作って送ってきたサムネイルを、元の写真の隣に保存する(2026-12-03 発注者 案A・サーバー専用)。
 *
 * - 受け取るのは JPEG(先頭のしるし FF D8 FF)・512KB まで。それ以外は黙って使わない(元の写真だけで保存)。
 * - 位置情報などの付随情報は、現地調査の写真と同じ仕組みで除去してから保存する(端末を信用しない)。
 * - 保存名はサーバーが決める(thumbnailKeyFor)。呼び出し側の URL は受け取らない。
 * - 返すのは `/uploads/<key>`(認可つきの道)。失敗したら null(写真の保存は止めない)。
 * - ファイル名・中身・key は記録に出さない。
 */
import { stripFieldSurveyPhotoMetadata } from "@/lib/field-survey/exif-strip";
import { extractStorageKeyFromUrl } from "@/lib/storage/url-to-key";
import type { StorageAdapter } from "@/lib/storage/types";
import {
  PHOTO_THUMBNAIL_FIELD,
  PHOTO_THUMBNAIL_MAX_BYTES,
  looksLikeJpeg,
  thumbnailKeyFor,
} from "@/lib/photo-thumbnail-rules";

type ThumbnailStorage = Pick<StorageAdapter, "upload">;

/** 受け取ったサムネイルが使えるなら、付随情報を落とした中身を返す。使えなければ null。 */
export async function readUploadedThumbnail(value: FormDataEntryValue | Blob | null): Promise<Buffer | null> {
  if (!value || typeof value === "string") return null;
  if (value.size <= 0 || value.size > PHOTO_THUMBNAIL_MAX_BYTES) return null;
  if (value.type && value.type !== "image/jpeg") return null;
  const buffer = Buffer.from(await value.arrayBuffer());
  if (!looksLikeJpeg(buffer)) return null;
  const stripped = stripFieldSurveyPhotoMetadata(buffer, "image/jpeg");
  return stripped.ok ? stripped.buffer : null;
}

/** サムネイルを保存して `/uploads/<key>` を返す。無い・使えない・保存に失敗したら null。 */
export async function storeThumbnailBuffer(
  buffer: Buffer,
  originalKey: string,
  storage: ThumbnailStorage,
  logRoute: string,
): Promise<string | null> {
  try {
    const key = thumbnailKeyFor(originalKey);
    const result = await storage.upload(buffer, { key, mimeType: "image/jpeg", fileName: "thumbnail.jpg" });
    return `/uploads/${result.key || key}`;
  } catch (err) {
    console.error("[photo_thumbnail] store failed", { route: logRoute, errorName: err instanceof Error ? err.name : "Unknown" });
    return null;
  }
}

/** multipart の thumbnail 欄から保存まで。 */
export async function storeUploadedThumbnail(
  formData: FormData,
  originalKey: string,
  storage: ThumbnailStorage,
  logRoute: string,
): Promise<string | null> {
  const buffer = await readUploadedThumbnail(formData.get(PHOTO_THUMBNAIL_FIELD));
  if (!buffer) return null;
  return storeThumbnailBuffer(buffer, originalKey, storage, logRoute);
}

/**
 * 写真の行から、消すべき保存名(元の写真とサムネイル)を集める。
 * ⚠サムネイルは「サーバーが決めた名前(元の写真名-thumb.jpg)」のときだけ消す。昔の入口で呼び出し側が
 *   好きな URL を thumbnail_url に入れられたため、他の写真のファイルを指していても消さない。
 */
export function photoStorageKeys(photo: { fileUrl: string | null; thumbnailUrl?: string | null }): string[] {
  const keys: string[] = [];
  const fileKey = extractStorageKeyFromUrl(photo.fileUrl);
  if (fileKey) keys.push(fileKey);
  const thumbKey = ownThumbnailKey(photo);
  if (thumbKey && thumbKey !== fileKey) keys.push(thumbKey);
  return keys;
}

/** thumbnail_url がこの写真のためにサーバーが作ったサムネイルなら、その保存名。違えば null。 */
export function ownThumbnailKey(photo: { fileUrl: string | null; thumbnailUrl?: string | null }): string | null {
  const fileKey = extractStorageKeyFromUrl(photo.fileUrl);
  const thumbKey = extractStorageKeyFromUrl(photo.thumbnailUrl ?? null);
  if (!fileKey || !thumbKey) return null;
  return thumbKey === thumbnailKeyFor(fileKey) ? thumbKey : null;
}
