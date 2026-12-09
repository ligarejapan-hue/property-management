/**
 * 写真をまとめた ZIP を、流しながら作る(依存を足さない・2026-12-09 発注者)。
 *
 * - 写真はもともと圧縮されているので、縮め直さない(無圧縮=store)。
 * - 1枚ずつ読んでは送る。同時にメモリに載るのは1枚分だけ(保存の仕組みが1枚を丸ごと読む作りのため)。
 * - ファイル名は UTF-8 の印(bit 11)を立てる。Windows・Mac の標準の展開で日本語の名前が読める。
 * - ZIP64 は使わない。上限(constants.ts の PHOTO_BATCH_MAX_BYTES=300MB)が 4GB よりずっと小さいので要らない。
 *   念のため 4GB・65535 件を超えそうなら止める。
 */

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const VERSION = 20;
const FLAG_UTF8 = 0x0800;
const U32_LIMIT = 0xffffffff;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32(ZIP の検査値・多項式 0xEDB88320)。 */
export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 日本時間の日時を ZIP の日付・時刻(DOS 形式)に。 */
export function dosDateTime(date: Date): { time: number; date: number } {
  const jst = new Date(date.getTime() + 9 * 3_600_000);
  const year = Math.min(Math.max(jst.getUTCFullYear(), 1980), 2107);
  return {
    time: (jst.getUTCHours() << 11) | (jst.getUTCMinutes() << 5) | Math.floor(jst.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((jst.getUTCMonth() + 1) << 5) | jst.getUTCDate(),
  };
}

export interface ZipEntry {
  name: string;
  data: Buffer;
  modifiedAt: Date;
}

interface CentralRecord { nameBytes: Buffer; crc: number; size: number; offset: number; time: number; date: number }

function localHeader(r: CentralRecord): Buffer {
  const h = Buffer.alloc(30);
  h.writeUInt32LE(LOCAL_SIG, 0);
  h.writeUInt16LE(VERSION, 4);
  h.writeUInt16LE(FLAG_UTF8, 6);
  h.writeUInt16LE(0, 8); // store
  h.writeUInt16LE(r.time, 10);
  h.writeUInt16LE(r.date, 12);
  h.writeUInt32LE(r.crc, 14);
  h.writeUInt32LE(r.size, 18);
  h.writeUInt32LE(r.size, 22);
  h.writeUInt16LE(r.nameBytes.length, 26);
  h.writeUInt16LE(0, 28);
  return Buffer.concat([h, r.nameBytes]);
}

function centralHeader(r: CentralRecord): Buffer {
  const h = Buffer.alloc(46);
  h.writeUInt32LE(CENTRAL_SIG, 0);
  h.writeUInt16LE(VERSION, 4);
  h.writeUInt16LE(VERSION, 6);
  h.writeUInt16LE(FLAG_UTF8, 8);
  h.writeUInt16LE(0, 10);
  h.writeUInt16LE(r.time, 12);
  h.writeUInt16LE(r.date, 14);
  h.writeUInt32LE(r.crc, 16);
  h.writeUInt32LE(r.size, 20);
  h.writeUInt32LE(r.size, 24);
  h.writeUInt16LE(r.nameBytes.length, 28);
  // extra(30)・comment(32)・disk(34)・内部属性(36)・外部属性(38) は 0
  h.writeUInt32LE(r.offset, 42);
  return Buffer.concat([h, r.nameBytes]);
}

function endRecord(count: number, size: number, offset: number): Buffer {
  const h = Buffer.alloc(22);
  h.writeUInt32LE(END_SIG, 0);
  h.writeUInt16LE(count, 8);
  h.writeUInt16LE(count, 10);
  h.writeUInt32LE(size, 12);
  h.writeUInt32LE(offset, 16);
  return h;
}

/**
 * 写真を1枚ずつ受け取って ZIP の流れにする。entries は呼ばれるたびに次の1枚を読む(先読みしない)。
 * 途中で読めなかった写真は entries 側で飛ばす(ここでは止めない)。
 */
export function zipStream(entries: AsyncIterable<ZipEntry>): ReadableStream<Uint8Array> {
  const iterator = entries[Symbol.asyncIterator]();
  const records: CentralRecord[] = [];
  let offset = 0;
  let finished = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (finished) return;
      const next = await iterator.next();
      if (!next.done) {
        const { name, data, modifiedAt } = next.value;
        const nameBytes = Buffer.from(name, "utf8");
        if (nameBytes.length > 0xffff || records.length >= 0xffff || offset + 30 + nameBytes.length + data.length > U32_LIMIT) {
          throw new Error("zip too large");
        }
        const { time, date } = dosDateTime(modifiedAt);
        const record: CentralRecord = { nameBytes, crc: crc32(data), size: data.length, offset, time, date };
        const head = localHeader(record);
        controller.enqueue(new Uint8Array(head));
        controller.enqueue(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        offset += head.length + data.length;
        records.push(record);
        return;
      }
      finished = true;
      const central = Buffer.concat(records.map(centralHeader));
      if (offset + central.length > U32_LIMIT) throw new Error("zip too large");
      controller.enqueue(new Uint8Array(central));
      controller.enqueue(new Uint8Array(endRecord(records.length, central.length, offset)));
      controller.close();
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}
