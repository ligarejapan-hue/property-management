/** 合成の写真バイト列(実画像は使わない)。作りはお客様の書類提出の fixtures.ts と同じ。 */
import { DIRTY_JPEG, DIRTY_PNG } from "@/lib/deals/doc-links/__tests__/fixtures";

export { DIRTY_JPEG, DIRTY_PNG };

/** 位置情報の目印(出力に残っていたら外せていない)。 */
export const GPS_MARK = "GPS-35.681236-139.767125";
export const PERSON_MARK = "撮影者 山田";

function seg(marker: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** IFD0 に向き(Orientation)1つと、後ろに位置情報の目印の文字を持つ Exif。 */
function exifWithOrientation(orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write("II", 0, "latin1");
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  tiff.writeUInt32LE(0, 22);
  return Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, Buffer.from(GPS_MARK, "latin1")]);
}

/** 向き=6(縦撮り)と位置情報の目印・撮影者のコメント・XMP を持つ JPEG。DIRTY_JPEG の画素部分を使う。 */
export function jpegWithGps(orientation = 6): Buffer {
  // DIRTY_JPEG = SOI + APP1 + COM + 画素の部分。最初の2つの segment を差し替える。
  let pos = 2;
  for (let i = 0; i < 2; i++) pos += 2 + DIRTY_JPEG.readUInt16BE(pos + 2);
  const body = DIRTY_JPEG.subarray(pos);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe1, exifWithOrientation(orientation)),
    seg(0xe1, Buffer.from(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${GPS_MARK}</x:xmpmeta>`, "latin1")),
    seg(0xed, Buffer.from(`Photoshop 3.0\0${GPS_MARK}`, "latin1")),
    seg(0xfe, Buffer.from(PERSON_MARK, "utf8")),
    body,
  ]);
}
