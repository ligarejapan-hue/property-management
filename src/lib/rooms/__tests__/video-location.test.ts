import { describe, expect, it } from "vitest";
import { LocationScanError, isVideoHeader, listBoxes, scrubMoovLocation, scrubTopLevelBox } from "../video-location";
import { androidMoov, box, iphoneMoov, s, u32 } from "./video-fixtures";

// 動画から撮った場所を消す(第3弾・2026-12-18 発注者)。iPhone(QuickTime の meta/keys/ilst・©xyz)と
// Android/MP4(udta の ©xyz・版の付いた meta)の形を、合成した箱で確かめる。

describe("moov から撮った場所を消す", () => {
  it("iPhone の形: 位置の値を空白に・名前を x に・©xyz を free に。大きさは変えない・ほかの値は残す", () => {
    const moov = iphoneMoov();
    const before = moov.length;
    const n = scrubMoovLocation(moov);
    expect(n).toBe(3); // 位置の値2つ+©xyz
    expect(moov.length).toBe(before);
    const text = moov.toString("latin1");
    expect(text).not.toContain("+35.6812");
    expect(text).not.toContain("location");
    expect(text).not.toContain("©xyz");
    expect(text).toContain("Apple");
    expect(text).toContain("com.apple.quicktime.make");
    // 箱の並びは壊れていない
    const top = listBoxes(moov, 8, moov.length);
    expect(top?.map((b) => b.type)).toEqual(["mvhd", "trak", "meta", "udta"]);
    const udta = top![3];
    expect(listBoxes(moov, udta.start + 8, udta.start + udta.size)?.map((b) => b.type)).toEqual(["free"]);
  });
  it("Android/MP4 の形: udta の ©xyz・loci を free に(版の付いた meta も読める)", () => {
    const moov = androidMoov();
    expect(scrubMoovLocation(moov)).toBe(2);
    const text = moov.toString("latin1");
    expect(text).not.toContain("©xyz");
    expect(text).not.toContain("loci");
    expect(text).not.toContain("+35.6812");
    expect(text).not.toContain("location data");
    expect(listBoxes(moov, 8, moov.length)).not.toBeNull();
  });
  it("撮った場所が無ければ何も変えない", () => {
    const moov = box("moov", box("mvhd", Buffer.alloc(100)), box("udta", box("©nam", s("title"))));
    const copy = Buffer.from(moov);
    expect(scrubMoovLocation(moov)).toBe(0);
    expect(moov.equals(copy)).toBe(true);
  });
  it("壊れた箱は読まない(並べられない=null)", () => {
    const bad = Buffer.concat([u32(9999), s("mvhd"), Buffer.alloc(4)]);
    expect(listBoxes(bad, 0, bad.length)).toBeNull();
    // 黙って 0 を返さない(撮った場所が残ったまま入らないように)
    expect(() => scrubMoovLocation(bad)).toThrow(LocationScanError);
  });
  it("udta の最後の 4バイトの 0(QuickTime の終わりの印)があっても消す", () => {
    const udta = box("udta", box("\u00a9xyz", s("+35.6812+139.7671/")), Buffer.alloc(4));
    const moov = box("moov", box("mvhd", Buffer.alloc(100)), udta);
    expect(scrubMoovLocation(moov)).toBe(1);
    expect(moov.toString("latin1")).not.toContain("+35.6812");
  });
  it("trak の中の meta・iTunes の形(ilst の ©xyz)も消す", () => {
    const ilst = box("ilst", box("\u00a9xyz", box("data", u32(1), u32(0), s("+35.6812+139.7671/"))));
    const meta = box("meta", u32(0), box("hdlr", u32(0), u32(0), s("mdir"), Buffer.alloc(12)), ilst);
    const moov = box("moov", box("trak", box("tkhd", Buffer.alloc(84)), box("udta", meta)));
    expect(scrubMoovLocation(moov)).toBe(1);
    expect(moov.toString("latin1")).not.toContain("+35.6812");
  });
  it("moov・udta の中の XMP の uuid も free にして中身を 0 に", () => {
    const xmp = box("uuid", Buffer.from("be7acfcb97a942e89c71999491e3afac", "hex"), s("<x:xmpmeta>+35.6812</x:xmpmeta>"));
    const moov = box("moov", box("mvhd", Buffer.alloc(100)), xmp, box("udta", xmp));
    expect(scrubMoovLocation(moov)).toBe(2);
    expect(moov.toString("latin1")).not.toContain("+35.6812");
  });
  it("入れ物の中の知らない uuid は受け付けない", () => {
    const moov = box("moov", box("uuid", Buffer.alloc(16, 7), s("+35.6812")));
    expect(() => scrubMoovLocation(moov)).toThrow(LocationScanError);
  });
  it("udta の中が読めなければ受け付けない", () => {
    const udta = box("udta", box("\u00a9xyz", s("+35.6812/")), Buffer.from([0, 0, 0x10, 0, 0x41]));
    const moov = box("moov", udta);
    expect(() => scrubMoovLocation(moov)).toThrow(LocationScanError);
  });
  it("一番外の XMP の uuid は free に・ほかの uuid は変えない", () => {
    const xmp = box("uuid", Buffer.from("be7acfcb97a942e89c71999491e3afac", "hex"), s("<x:xmpmeta GPS/>"));
    expect(scrubTopLevelBox(xmp, { type: "uuid", start: 0, headerSize: 8, size: xmp.length })).toBe(true);
    expect(xmp.toString("latin1", 4, 8)).toBe("free");
    const other = box("uuid", Buffer.alloc(16, 1), s("x"));
    expect(scrubTopLevelBox(other, { type: "uuid", start: 0, headerSize: 8, size: other.length })).toBe(false);
  });
  it("動画の先頭の印", () => {
    expect(isVideoHeader(box("ftyp", s("qt  "), u32(0)))).toBe(true);
    expect(isVideoHeader(box("ftyp", s("isom"), u32(0)))).toBe(true);
    expect(isVideoHeader(Buffer.from("<html><body>....."))).toBe(false);
    expect(isVideoHeader(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(false);
  });
});
