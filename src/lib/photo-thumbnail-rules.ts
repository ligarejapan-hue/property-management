/**
 * 一覧用の小さな写真(サムネイル)の決まり(2026-12-03 発注者 案A)。
 * 端末(ブラウザ)・サーバーの両方から使う純関数だけを置く。
 *
 * - 写真を上げるとき、ブラウザで長い辺 480px の JPEG を作って一緒に送る(依存を足さない)。
 * - サーバーは自分で名前を付けて元の写真の隣に置き、thumbnail_url に `/uploads/<key>` を入れる。
 * - 一覧はサムネイル、拡大表示・販売図面・PDF・送付は元の写真のまま。
 */

/** サムネイルの長い辺(px)。 */
export const PHOTO_THUMBNAIL_MAX_EDGE = 480;
/** サムネイルの JPEG 品質。 */
export const PHOTO_THUMBNAIL_JPEG_QUALITY = 0.8;
/** サーバーが受け取るサムネイルの大きさの上限(480px の JPEG ならふつう 30〜60KB)。 */
export const PHOTO_THUMBNAIL_MAX_BYTES = 512 * 1024;
/** multipart で送るときの欄の名前。 */
export const PHOTO_THUMBNAIL_FIELD = "thumbnail";

/** 元の写真の保存名から、サムネイルの保存名を決める(例 a/b/123-uuid.jpg → a/b/123-uuid-thumb.jpg)。 */
export function thumbnailKeyFor(originalKey: string): string {
  const slash = originalKey.lastIndexOf("/");
  const dot = originalKey.lastIndexOf(".");
  const base = dot > slash ? originalKey.slice(0, dot) : originalKey;
  return `${base}-thumb.jpg`;
}

/**
 * 表示に使ってよいサムネイルか。自分たちの置き場(/uploads/…)にあり、サーバーが付けた名前(…-thumb.jpg)のものだけ
 * (外の URL・古いモック・昔の入口で入った関係のない URL は出さない)。
 */
export function usableThumbnailUrl(thumbnailUrl: string | null | undefined): string | null {
  if (typeof thumbnailUrl !== "string") return null;
  const t = thumbnailUrl.trim();
  if (!t.startsWith("/uploads/") || t.includes("..") || !t.endsWith("-thumb.jpg")) return null;
  return t;
}

/** 一覧に出す写真の URL。サムネイルがあればそれ、無ければ元の写真。 */
export function listPhotoSrc(photo: { fileUrl: string; thumbnailUrl?: string | null }): string {
  return usableThumbnailUrl(photo.thumbnailUrl) ?? photo.fileUrl;
}

/** 写真の種類ごとの、自分の写真の置き場(上げる入口がこの下にだけ保存する)。 */
export type PhotoOwnerKind = "property" | "building" | "pin";
export function ownPhotoKeyPrefix(kind: PhotoOwnerKind, parentId: string): string {
  if (kind === "property") return `properties/${parentId}/photos/`;
  if (kind === "building") return `buildings/${parentId}/photos/`;
  return `field-survey/pins/${parentId}/photos/`;
}
/**
 * 元の写真の key が、その写真の行自身の置き場にあるか。
 * ⚠昔の「URL だけで登録する」入口では他人のファイルの URL も登録できたため、置き場の外を指す行の
 *   サムネイルは作らない・認めない(作ると、守られた画像の縮小コピーが「見てはいけない」判定を通らずに出てしまう)。
 */
export function isUnderOwnPhotoPrefix(kind: PhotoOwnerKind, parentId: string, key: string): boolean {
  if (!parentId) return false;
  const prefix = ownPhotoKeyPrefix(kind, parentId);
  if (!key.startsWith(prefix)) return false;
  // ⚠置き場の直下の、英数字・ハイフン・点だけの名前に限る(上げる入口が作る名前は必ずこの形)。
  //   「%2e%2e」「%2f」などの符号化や「..」「\」を含む名前は、確かめた場所と実際に読まれる場所が
  //   食い違うおそれがあるので認めない(セキュリティ点検)。
  return SAFE_PHOTO_FILE_NAME.test(key.slice(prefix.length));
}
const SAFE_PHOTO_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$/;

/** JPEG の先頭のしるし(FF D8 FF)か。 */
export function looksLikeJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
