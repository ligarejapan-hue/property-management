/**
 * HEIC / HEIF の見分け方(純関数・サーバーとブラウザの両方で使う)。
 * 変換の本体(heic-to を読む)は heic-photo.ts。サーバーはこちらだけを読む。
 */

const HEIF_MIMES = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"]);
const HEIF_EXT = /\.(heic|heif|hif)$/i;
/** ISO BMFF の ftyp に入る HEIF 系のしるし(AVIF はブラウザで読めるので含めない)。 */
const HEIF_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "msf1"]);

/** 型や名前から HEIC / HEIF らしいか(ブラウザが型を空で渡すこともあるので名前も見る)。 */
export function looksLikeHeifByTypeOrName(input: { type?: string; name?: string }): boolean {
  const t = (input.type || "").toLowerCase();
  if (HEIF_MIMES.has(t)) return true;
  return HEIF_EXT.test(input.name || "");
}

/** 先頭のバイトが HEIF の入れ物か(`....ftyp<brand>` の brand を見る)。 */
export function looksLikeHeifBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (ascii(4, 8) !== "ftyp") return false;
  return HEIF_BRANDS.has(ascii(8, 12).toLowerCase());
}

/** 変換後の名前(拡張子を .jpg に)。 */
export function heifConvertedFileName(name: string): string {
  const base = (name || "").replace(/\.[^.]*$/, "");
  return `${base || "photo"}.jpg`;
}

/**
 * 写真の選択欄に足す拡張子。Windows では image/heic を知らないブラウザがあり、
 * 型だけだと選択の画面に .heic が出ないため、拡張子でも並べる。
 */
export const HEIF_ACCEPT_EXTENSIONS = ".heic,.heif";

/** 写真として受け取ってよいファイルか(画像の型、または HEIC/HEIF の名前)。 */
export function isPhotoCandidate(file: { type?: string; name?: string }): boolean {
  return (file.type || "").toLowerCase().startsWith("image/") || looksLikeHeifByTypeOrName(file);
}

/**
 * 物件・棟の写真の入口に HEIC/HEIF がそのまま届いたときの文(画面は送る前に JPEG に変えるので、
 * ここに来るのは古い画面を開いたままのときなど)。
 */
export const HEIF_UPLOAD_REJECTED_MESSAGE =
  "iPhone の写真(HEIC)は、画面で JPEG に変えてから保存します。画面を開き直して、もう一度写真を選んでください。";

/** サーバーで: 届いた写真が HEIC/HEIF か(型・名前・中身のどれか)。 */
export function isHeifUpload(input: { type?: string; name?: string; head: Uint8Array }): boolean {
  return looksLikeHeifByTypeOrName(input) || looksLikeHeifBytes(input.head);
}
