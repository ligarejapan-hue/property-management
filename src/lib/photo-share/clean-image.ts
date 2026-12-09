/**
 * 社外に渡す写真から、位置情報(GPS)などの写真の中の記録を外す(2026-12-09 発注者)。
 *
 * ⚠物件の写真は保存するときに位置情報を外していない(写真タブ・添付から写真へ・販売図面の写真は元のまま保存)。
 *   そこで配るときに毎回外す。外し方は広告用ページ(LP)の写真と同じ許可リスト(stripLpAssetMetadata)
 *   =決まった安全な部分だけを組み立て直す(EXIF・XMP・IPTC・コメント・PNG の文字の欄もすべて落ちる)。
 * - JPEG だけは、向きの情報(Orientation)を戻す。戻さないとスマホで縦に撮った写真が横倒しになる。
 *   戻すのは向き1つだけの固定の器(buildMinimalOrientationApp1)なので、ほかの記録は入らない。
 * - 外せない写真(形が壊れている・扱えない種類)は配らない(null)。元のまま出す道は作らない。
 */
import { buildMinimalOrientationApp1, stripFieldSurveyPhotoMetadata } from "@/lib/field-survey/exif-strip";
import { stripLpAssetMetadata } from "@/lib/lp-asset-metadata-strip";

/** 向き1つだけの器の長さ(FF E1 + 長さ2 + "Exif\0\0" 6 + TIFF 26)。 */
const ORIENTATION_APP1_LENGTH = 36;
/** 器の中の向きの値の位置(FF E1・長さ・Exif\0\0 の後の TIFF の 18 バイト目)。 */
const ORIENTATION_VALUE_OFFSET = 4 + 6 + 18;

/** JPEG の向き(1〜8)。読めなければ null(=向きを戻さない)。 */
export function jpegOrientationOf(input: Buffer): number | null {
  // 位置情報を外す部品は、向きが読めたときだけ SOI の直後に向き1つの器を置く。それを読む。
  const r = stripFieldSurveyPhotoMetadata(input, "image/jpeg");
  if (!r.ok) return null;
  const b = r.buffer;
  if (b.length < 2 + ORIENTATION_APP1_LENGTH || b[2] !== 0xff || b[3] !== 0xe1) return null;
  if (b.readUInt16BE(4) !== ORIENTATION_APP1_LENGTH - 2) return null;
  const v = b.readUInt16LE(2 + ORIENTATION_VALUE_OFFSET);
  if (v < 1 || v > 8) return null;
  // 置かれた器が向き1つだけの決まった形か(同じ値で作り直したものと一致するか)。
  if (!b.subarray(2, 2 + ORIENTATION_APP1_LENGTH).equals(buildMinimalOrientationApp1(v))) return null;
  return v;
}

/** 社外に渡す形にした写真。外せなければ null。 */
export function cleanPhotoForShare(input: Buffer, mimeType: string): Buffer | null {
  const mime = mimeType.toLowerCase();
  const stripped = stripLpAssetMetadata(input, mime);
  if (!stripped.ok) return null;
  if (mime !== "image/jpeg") return stripped.buffer;
  const orientation = jpegOrientationOf(input);
  // 1(そのまま)は戻さなくても同じ見え方。
  if (orientation === null || orientation === 1) return stripped.buffer;
  const out = stripped.buffer;
  if (out.length < 2 || out[0] !== 0xff || out[1] !== 0xd8) return null;
  return Buffer.concat([out.subarray(0, 2), buildMinimalOrientationApp1(orientation), out.subarray(2)]);
}
