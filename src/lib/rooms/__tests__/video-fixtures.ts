/** 動画の箱(MP4/QuickTime)を合成する、テスト用の部品(撮った場所の入った iPhone・Android の形)。 */
const COORD = "+35.6812+139.7671+040.000/";

export function box(type: string | Buffer, ...children: Buffer[]): Buffer {
  const t = typeof type === "string" ? Buffer.from(type, "latin1") : type;
  const body = Buffer.concat(children);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  t.copy(head, 4);
  return Buffer.concat([head, body]);
}
export const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
export const s = (v: string) => Buffer.from(v, "latin1");

function keys(names: string[]): Buffer {
  const entries = names.map((n) => Buffer.concat([u32(8 + n.length), s("mdta"), s(n)]));
  return box("keys", u32(0), u32(names.length), ...entries);
}
function ilstItem(index: number, value: string): Buffer {
  return box(u32(index), box("data", u32(1), u32(0), s(value)));
}
/** iPhone の形(QuickTime の meta=版なし)。 */
export function iphoneMoov(): Buffer {
  const meta = box(
    "meta",
    box("hdlr", u32(0), u32(0), s("mdta"), Buffer.alloc(12)),
    keys(["com.apple.quicktime.make", "com.apple.quicktime.location.ISO6709", "com.apple.quicktime.location.accuracy.horizontal"]),
    box("ilst", ilstItem(1, "Apple"), ilstItem(2, COORD), ilstItem(3, "4.7")),
  );
  const udta = box("udta", box("©xyz", Buffer.from([0, COORD.length, 0x15, 0xc7]), s(COORD)));
  const trak = box("trak", box("tkhd", Buffer.alloc(84)), box("mdia", box("mdhd", Buffer.alloc(24))));
  return box("moov", box("mvhd", Buffer.alloc(100)), trak, meta, udta);
}
/** Android/MP4 の形(udta の中に版の付いた meta・©xyz)。 */
export function androidMoov(): Buffer {
  const meta = box("meta", u32(0), box("hdlr", u32(0), u32(0), s("mdir"), Buffer.alloc(12)), box("ilst"));
  const udta = box("udta", meta, box("©xyz", s(`\u0000\u0011${COORD}`)), box("loci", s("location data")));
  return box("moov", box("mvhd", Buffer.alloc(100)), udta);
}
