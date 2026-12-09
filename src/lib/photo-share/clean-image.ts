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
import { crc32 } from "./zip";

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

const PNG_SIG_LENGTH = 8;

/** PNG の chunk を順に読む(長さ・型・中身・CRC が合わないものがあれば null)。 */
function pngChunks(buf: Buffer): { type: string; data: Buffer; start: number }[] | null {
  const out: { type: string; data: Buffer; start: number }[] = [];
  let p = PNG_SIG_LENGTH;
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p);
    if (p + 12 + len > buf.length) return null;
    const type = buf.toString("latin1", p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (crc32(buf.subarray(p + 4, p + 8 + len)) !== buf.readUInt32BE(p + 8 + len)) return null;
    out.push({ type, data, start: p });
    p += 12 + len;
    if (type === "IEND") break;
  }
  return out;
}

/**
 * PNG の透過(tRNS)を戻す(@codex #823 P2)。広告用ページの外し方は tRNS を落とす(あちらは JPEG に変えてから使う前提)が、
 * 物件の写真は PNG のまま保存しているので、落とすと透明な部分が不透明になる(図面などが隠れる)。
 * tRNS は色ごとの透明度だけで、文字や位置は入らない。仕様どおりの長さのときだけ戻す:
 *   グレー(0)=2バイト・RGB(2)=6バイト・パレット(3)=1〜パレットの色数。アルファ付き(4・6)には無い。
 * 元の tRNS が形どおりでなければ、透過は戻さない(写真は配る)。
 */
export function restorePngTransparency(original: Buffer, stripped: Buffer): Buffer {
  const src = pngChunks(original);
  const out = pngChunks(stripped);
  if (!src || !out) return stripped;
  const trns = src.find((c) => c.type === "tRNS");
  const ihdr = out.find((c) => c.type === "IHDR");
  if (!trns || !ihdr || ihdr.data.length !== 13 || out.some((c) => c.type === "tRNS")) return stripped;
  const colourType = ihdr.data[9];
  const plte = out.find((c) => c.type === "PLTE");
  const ok =
    (colourType === 0 && trns.data.length === 2) ||
    (colourType === 2 && trns.data.length === 6) ||
    (colourType === 3 && !!plte && trns.data.length >= 1 && trns.data.length <= plte.data.length / 3);
  if (!ok) return stripped;
  // 仕様: tRNS は PLTE の後・最初の IDAT の前。
  const firstIdat = out.find((c) => c.type === "IDAT");
  if (!firstIdat) return stripped;
  const head = Buffer.alloc(8);
  head.writeUInt32BE(trns.data.length, 0);
  head.write("tRNS", 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), trns.data])));
  const chunk = Buffer.concat([head, trns.data, crc]);
  return Buffer.concat([stripped.subarray(0, firstIdat.start), chunk, stripped.subarray(firstIdat.start)]);
}

/** 社外に渡す形にした写真。外せなければ null。 */
export function cleanPhotoForShare(input: Buffer, mimeType: string): Buffer | null {
  const mime = mimeType.toLowerCase();
  const stripped = stripLpAssetMetadata(input, mime);
  if (!stripped.ok) return null;
  if (mime === "image/png") return restorePngTransparency(input, stripped.buffer);
  if (mime !== "image/jpeg") return stripped.buffer;
  const orientation = jpegOrientationOf(input);
  // 1(そのまま)は戻さなくても同じ見え方。
  if (orientation === null || orientation === 1) return stripped.buffer;
  const out = stripped.buffer;
  if (out.length < 2 || out[0] !== 0xff || out[1] !== 0xd8) return null;
  return Buffer.concat([out.subarray(0, 2), buildMinimalOrientationApp1(orientation), out.subarray(2)]);
}
