/**
 * 動画(MP4・MOV)から「撮った場所」を消す(「間取り・3D」タブ 第3弾・2026-12-18 発注者「入れるときにサーバーで位置情報の部分だけ消す」)。
 * 純関数。作り直し(再エンコード)はしない=大きさを変えずに、その場で書き換える(映像・音声には触らない)。
 *
 * 動画の中身は「箱(box/atom)」の入れ子。撮った場所が入る箱:
 *   - udta の「©xyz」(iPhone の古い形・Android)・「loci」(3GPP)・「XMP_」(XMP)→ 箱の種類を「free」(空き)に変え、中身を 0 で塗る
 *   - meta(mdta)の keys に「…location…」がある項目 → 名前を「x」で塗り、ilst の値を空白で塗る
 *   - 一番外の uuid(XMP)→ 箱の種類を「free」に変え、中身を 0 で塗る
 * どれも、読む側は「知らない箱・空き」として読み飛ばす。
 */

// 撮った場所が入る入れ物だけ中を見る(moov・trak の udta と meta)。mdia などは見ない=本物の動画を読めないと誤って断らない。
const CONTAINERS = new Set(["moov", "trak", "udta", "moof", "traf"]);
const LOCATION_UDTA_TYPES = new Set(["©xyz", "loci", "XMP_"]);
const FREE = Buffer.from("free", "latin1");
/** XMP の uuid(BE7ACFCB-97A9-42E8-9C71-999491E3AFAC)。 */
const XMP_UUID = Buffer.from("be7acfcb97a942e89c71999491e3afac", "hex");

export type Box = { type: string; start: number; headerSize: number; size: number };

/** 撮った場所が入りうる入れ物の中が箱として読めない(消せたと言えない)=受け付けない。 */
export class LocationScanError extends Error {}

/** buf の [from, to) にある箱を並べる。壊れていたら null。 */
export function listBoxes(buf: Buffer, from: number, to: number): Box[] | null {
  const out: Box[] = [];
  let at = from;
  while (at < to) {
    if (to - at < 8) {
      // QuickTime は udta などの最後に 4バイトの 0(終わりの印)を付けることがある=読み飛ばす。
      if (buf.subarray(at, to).every((b) => b === 0)) break;
      return null;
    }
    let size = buf.readUInt32BE(at);
    const type = buf.toString("latin1", at + 4, at + 8);
    let headerSize = 8;
    if (size === 1) {
      if (to - at < 16) return null;
      const big = buf.readBigUInt64BE(at + 8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      size = Number(big);
      headerSize = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < headerSize || at + size > to) return null;
    out.push({ type, start: at, headerSize, size });
    at += size;
  }
  return out;
}

/** 箱を「free」(空き)にして、中身も 0 で塗る(種類を変えるだけでは中の座標が残る)。 */
function rename(buf: Buffer, box: Box): void {
  FREE.copy(buf, box.start + 4);
  buf.fill(0, box.start + box.headerSize, box.start + box.size);
}

/** meta の中身が始まる位置(MP4 の meta は版の4バイトが先に付く・QuickTime の meta は付かない)。 */
function metaChildrenStart(buf: Buffer, box: Box): number {
  const body = box.start + box.headerSize;
  const end = box.start + box.size;
  if (end - body >= 12 && buf.readUInt32BE(body) === 0) {
    const nextType = buf.toString("latin1", body + 8, body + 12);
    if (/^[a-zA-Z©© ]{4}$/.test(nextType)) return body + 4;
  }
  return body;
}

/** keys(mdta)の中の位置情報の項目の番号(1から)を返し、名前を「x」で塗る。 */
function scrubKeys(buf: Buffer, keys: Box): Set<number> {
  const found = new Set<number>();
  const body = keys.start + keys.headerSize;
  const end = keys.start + keys.size;
  if (end - body < 8) return found;
  const count = buf.readUInt32BE(body + 4);
  let at = body + 8;
  for (let i = 1; i <= count && at + 8 <= end; i++) {
    const size = buf.readUInt32BE(at);
    if (size < 8 || at + size > end) break;
    const name = buf.toString("latin1", at + 8, at + size);
    if (/location/i.test(name)) {
      found.add(i);
      buf.fill(0x78, at + 8, at + size); // "x"
    }
    at += size;
  }
  return found;
}

/** ilst の、位置情報の番号の項目の値(data 箱の中身)を空白で塗る。 */
function scrubIlst(buf: Buffer, ilst: Box, indexes: Set<number>): number {
  let n = 0;
  const items = listBoxes(buf, ilst.start + ilst.headerSize, ilst.start + ilst.size);
  if (!items) throw new LocationScanError("bad ilst");
  for (const item of items) {
    // iTunes の形(項目の種類が「©xyz」)は、そのまま free に。
    if (LOCATION_UDTA_TYPES.has(item.type)) {
      rename(buf, item);
      n++;
      continue;
    }
    const index = buf.readUInt32BE(item.start + 4);
    if (!indexes.has(index)) continue;
    const parts = listBoxes(buf, item.start + item.headerSize, item.start + item.size);
    if (!parts) throw new LocationScanError("bad ilst item");
    for (const d of parts) {
      if (d.type !== "data") continue;
      // data = 種類(4)+言語(4)+値
      const valueStart = d.start + d.headerSize + 8;
      const valueEnd = d.start + d.size;
      if (valueEnd > valueStart) buf.fill(0x20, valueStart, valueEnd);
    }
    n++;
  }
  return n;
}

/**
 * 入れ物の中の uuid: XMP なら free にして中身を 0 で塗る(撮った場所が入りうる)。
 * ほかの uuid は中身が分からない=LocationScanError(黙って残さない)。
 */
function scrubNestedUuid(buf: Buffer, box: Box): number {
  const id = buf.subarray(box.start + box.headerSize, box.start + box.headerSize + 16);
  if (id.length === 16 && id.equals(XMP_UUID) && box.size >= box.headerSize + 16) {
    rename(buf, box);
    return 1;
  }
  throw new LocationScanError("unknown nested uuid");
}

/** ⚠入れ物の中が読めなければ LocationScanError(黙って 0 を返すと、撮った場所が残ったまま入ってしまう)。 */
function walk(buf: Buffer, from: number, to: number, depth: number): number {
  if (depth > 12) throw new LocationScanError("too deep");
  const boxes = listBoxes(buf, from, to);
  if (!boxes) throw new LocationScanError("bad boxes");
  let n = 0;
  for (const box of boxes) {
    const end = box.start + box.size;
    if (LOCATION_UDTA_TYPES.has(box.type)) {
      rename(buf, box);
      n++;
    } else if (box.type === "uuid") {
      n += scrubNestedUuid(buf, box);
    } else if (box.type === "meta") {
      const start = metaChildrenStart(buf, box);
      const children = listBoxes(buf, start, end);
      if (!children) throw new LocationScanError("bad meta");
      const keys = children.find((c) => c.type === "keys");
      const ilst = children.find((c) => c.type === "ilst");
      const indexes = keys ? scrubKeys(buf, keys) : new Set<number>();
      if (ilst) n += scrubIlst(buf, ilst, indexes);
      else n += indexes.size;
      // meta の中の udta や XMP_ も見る(ilst はもう見た)
      for (const c of children) {
        if (LOCATION_UDTA_TYPES.has(c.type)) {
          rename(buf, c);
          n++;
        } else if (c.type === "uuid") {
          n += scrubNestedUuid(buf, c);
        } else if (CONTAINERS.has(c.type)) {
          n += walk(buf, c.start + c.headerSize, c.start + c.size, depth + 1);
        }
      }
    } else if (CONTAINERS.has(box.type)) {
      n += walk(buf, box.start + box.headerSize, end, depth + 1);
    }
  }
  return n;
}

/** 箱(moov・一番外の meta/udta/moof)を丸ごと受け取り、撮った場所を消す。書き換えた数を返す。読めなければ LocationScanError。 */
export function scrubBoxLocation(box: Buffer): number {
  return walk(box, 0, box.length, 0);
}

/** moov 箱の中身(箱ごと)から撮った場所を消す。書き換えた数を返す(buf をその場で書き換える)。読めなければ LocationScanError。 */
export function scrubMoovLocation(moov: Buffer): number {
  return walk(moov, 0, moov.length, 0);
}

/** 一番外の uuid 箱が XMP なら「free」に変える(XMP には撮った場所が入ることがある)。 */
export function scrubTopLevelBox(header: Buffer, box: Box): boolean {
  if (box.type !== "uuid") return false;
  const id = header.subarray(box.headerSize, box.headerSize + 16);
  if (id.length === 16 && id.equals(XMP_UUID)) {
    // 中身(XMP)は大きいことがあるので、ここでは種類だけ変える。中身を 0 で塗るのは呼ぶ側(分けて置いた全体)。
    FREE.copy(header, 4);
    return true;
  }
  return false;
}

/** 動画の先頭の印(ISO BMFF / QuickTime の一番外の箱の種類)。 */
export function isVideoHeader(head: Buffer): boolean {
  if (head.length < 12) return false;
  const type = head.toString("latin1", 4, 8);
  return ["ftyp", "wide", "free", "skip", "mdat", "moov"].includes(type);
}
