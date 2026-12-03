/**
 * iPhone などの高効率形式(HEIC / HEIF)の写真を、送る前にブラウザで JPEG に変える。
 *
 * 2026-12-03 発注者「HEIC形式は使えるようにして」→ 案(部品 heic-to を足す・送る前に JPEG に変える)を承認。
 * - Safari 以外(Windows / Android の Chrome・Edge)は HEIC を表示も変換もできないので、
 *   libheif を WebAssembly にした heic-to で読む。
 * - heic-to は約 3MB あるので、HEIC を選んだときだけ読み込む(import() で別の塊にする)。
 * - JPEG にすると撮影情報(GPS を含む)は消える。向きは libheif が画素に反映する。
 * - 見分け方は heic-photo-rules.ts(純関数)。ここはブラウザだけで使う。
 */
import { heifConvertedFileName, looksLikeHeifByTypeOrName, looksLikeHeifBytes } from "@/lib/heic-photo-rules";

export {
  HEIF_ACCEPT_EXTENSIONS,
  heifConvertedFileName,
  isPhotoCandidate,
  looksLikeHeifByTypeOrName,
  looksLikeHeifBytes,
} from "@/lib/heic-photo-rules";

/** 写真が HEIC / HEIF か(型・名前、型が空や汎用なら先頭のバイト)。 */
export async function isHeifPhoto(file: File): Promise<boolean> {
  if (looksLikeHeifByTypeOrName(file)) return true;
  // 型が空・汎用のときだけ中身を見る(JPEG などの普通の写真は読まない)。
  const t = (file.type || "").toLowerCase();
  if (t && t !== "application/octet-stream") return false;
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    return looksLikeHeifBytes(head);
  } catch {
    return false;
  }
}

/** heic-to で JPEG にした写真を返す。読めなければ null。 */
export async function convertHeifToJpegFile(file: Blob & { name?: string }, quality = 0.9): Promise<File | null> {
  try {
    const { heicTo } = await import("heic-to/next");
    const blob = await heicTo({ blob: file, type: "image/jpeg", quality });
    if (!blob || blob.size === 0) return null;
    return new File([blob], heifConvertedFileName(file.name || ""), { type: "image/jpeg" });
  } catch {
    return null;
  }
}
