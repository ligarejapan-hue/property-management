import { describe, expect, it } from "vitest";
import zlib from "zlib";
import { readFileSync } from "fs";
import path from "path";
import {
  batchLimitError, isValidShareDays, normalizeShareMemo, normalizeShareTitle, parseIdsParam, PHOTO_BATCH_MAX_BYTES, PHOTO_BATCH_MAX_COUNT,
  PHOTO_SHARE_DAY_CHOICES, PHOTO_SHARE_DEFAULT_DAYS, PHOTO_SHARE_MAX_DAYS, photoExtensionOf, photoSerial, photoShareExpiresAt,
  photoShareExpiresOn, photoShareMessage, photoShareStateOf,
} from "../constants";
import { buildPhotoShareToken, buildPhotoShareUrl, newPhotoSharePublicId, photoShareKey, PHOTO_SHARE_TOKEN_SOURCE, verifyPhotoShareToken } from "../token";
import { buildDocLinkToken } from "@/lib/deals/doc-links/token";
import { crc32, dosDateTime, zipStream, type ZipEntry } from "../zip";
import { attachmentDisposition, internalPhotoBaseName, jstDateStamp, photoEntryName } from "../names";
import { cleanPhotoForShare, jpegOrientationOf } from "../clean-image";
import { photoFileHeaders, photoPageHeaders, renderPhotoShareMessage, renderPhotoSharePage } from "../public-page";
import { photoPositionOf } from "../public-route";
import { createSlotPool, withRelease } from "../slots";
import { DIRTY_PNG, GPS_MARK, jpegWithGps, PERSON_MARK, transparentPng } from "./fixtures";

const SECRET = "p".repeat(40);
const KEY = Buffer.from(SECRET);

describe("決まった数(12-09 発注者 OK)", () => {
  it("1回100枚・合計300MB・日数は 3/7/14/30・初め7日・最長30日", () => {
    expect(PHOTO_BATCH_MAX_COUNT).toBe(100);
    expect(PHOTO_BATCH_MAX_BYTES).toBe(300 * 1024 * 1024);
    expect([...PHOTO_SHARE_DAY_CHOICES]).toEqual([3, 7, 14, 30]);
    expect(PHOTO_SHARE_DEFAULT_DAYS).toBe(7);
    expect(PHOTO_SHARE_MAX_DAYS).toBe(30);
  });
  it("上限を超えたら理由を返す", () => {
    expect(batchLimitError(0, 0)).toBe("写真を選んでください");
    expect(batchLimitError(100, PHOTO_BATCH_MAX_BYTES)).toBeNull();
    expect(batchLimitError(101, 1)).toContain("100枚まで");
    expect(batchLimitError(2, PHOTO_BATCH_MAX_BYTES + 1)).toContain("300MB");
  });
  it("日数は 1〜30 の整数だけ", () => {
    expect(isValidShareDays(1)).toBe(true);
    expect(isValidShareDays(30)).toBe(true);
    expect(isValidShareDays(31)).toBe(false);
    expect(isValidShareDays(0)).toBe(false);
    expect(isValidShareDays(7.5)).toBe(false);
    expect(isValidShareDays("7")).toBe(false);
  });
  it("?ids= は空を除き重複を1つに", () => {
    expect(parseIdsParam(" a, b,,a ")).toEqual(["a", "b"]);
    expect(parseIdsParam(null)).toEqual([]);
  });
});

describe("題名・メモの検査", () => {
  it("題名: 空は null・30文字まで・改行不可", () => {
    expect(normalizeShareTitle("  ")).toEqual({ ok: true, value: null });
    expect(normalizeShareTitle(null)).toEqual({ ok: true, value: null });
    expect(normalizeShareTitle(" 物件の写真 ")).toEqual({ ok: true, value: "物件の写真" });
    expect(normalizeShareTitle("あ".repeat(30)).ok).toBe(true);
    expect(normalizeShareTitle("あ".repeat(31)).ok).toBe(false);
    expect(normalizeShareTitle("一行目\n二行目").ok).toBe(false);
    expect(normalizeShareTitle(3).ok).toBe(false);
  });
  it("メモ: 改行はよい・200文字まで", () => {
    expect(normalizeShareMemo("A社\nご担当者へ")).toEqual({ ok: true, value: "A社\nご担当者へ" });
    expect(normalizeShareMemo("あ".repeat(201)).ok).toBe(false);
  });
});

describe("期限と状態", () => {
  it("今日(日本時間)から7日後の日の終わりまで", () => {
    const now = new Date("2026-12-09T05:00:00Z"); // 12/9 14:00 JST
    const at = photoShareExpiresAt(now, 7);
    expect(at.toISOString()).toBe("2026-12-16T15:00:00.000Z"); // 12/17 0:00 JST
    expect(photoShareExpiresOn(at)).toBe("2026-12-16");
  });
  it("無効 > 期限切れ > 使える。期限ちょうどは切れた扱い", () => {
    const now = new Date("2026-12-09T00:00:00Z");
    expect(photoShareStateOf({ revokedAt: now, expiresAt: new Date("2027-01-01") }, now)).toBe("revoked");
    expect(photoShareStateOf({ revokedAt: null, expiresAt: now }, now)).toBe("expired");
    expect(photoShareStateOf({ revokedAt: null, expiresAt: new Date(now.getTime() + 1) }, now)).toBe("active");
  });
  it("案内文は会社名・期限・URL だけ", () => {
    const text = photoShareMessage({ companyName: "テスト不動産", url: "https://x.example/photos/T", expiresOn: "2026-12-16" });
    expect(text).toBe("お世話になっております。テスト不動産です。\n写真をお送りします。下のリンクから見て保存できます(12月16日まで)。\nhttps://x.example/photos/T");
  });
});

describe("トークン(お客様の書類提出と同じ形・別の鍵)", () => {
  it("鍵は32文字以上だけ(無ければ動かない)", () => {
    expect(photoShareKey(undefined)).toBeNull();
    expect(photoShareKey("short")).toBeNull();
    expect(photoShareKey(SECRET)).toEqual(KEY);
  });
  it("作ったトークンは確かめられ、形は nginx の見本と同じ", () => {
    const id = newPhotoSharePublicId();
    const token = buildPhotoShareToken(id, KEY);
    expect(new RegExp(`^${PHOTO_SHARE_TOKEN_SOURCE}$`).test(token)).toBe(true);
    expect(verifyPhotoShareToken(token, KEY)).toBe(id);
    expect(buildPhotoShareUrl("https://x.example/", token)).toBe(`https://x.example/photos/${token}`);
  });
  it("違う鍵・書き換え・お客様の書類提出のトークンは通らない", () => {
    const id = "A".repeat(22);
    const token = buildPhotoShareToken(id, KEY);
    expect(verifyPhotoShareToken(token, Buffer.from("q".repeat(40)))).toBeNull();
    expect(verifyPhotoShareToken(`B${token.slice(1)}`, KEY)).toBeNull();
    expect(verifyPhotoShareToken(`${token}x`, KEY)).toBeNull();
    // 同じ鍵の値でも、用途の札が違うので書類提出のトークンは写真には使えない。
    expect(verifyPhotoShareToken(buildDocLinkToken(id, KEY), KEY)).toBeNull();
  });
});

/** ZIP を読み直す(中央の一覧から名前・大きさ・CRC・中身)。 */
function readZip(buf: Buffer): { name: string; data: Buffer; crc: number; flags: number }[] {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(eocd).toBeGreaterThanOrEqual(0);
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const flags = buf.readUInt16LE(p + 8);
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    const localNameLen = buf.readUInt16LE(local + 26);
    const data = buf.subarray(local + 30 + localNameLen, local + 30 + localNameLen + size);
    out.push({ name, data, crc, flags });
    p += 46 + nameLen;
  }
  return out;
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

describe("ZIP(依存なし・流しながら・無圧縮)", () => {
  it("CRC-32 は Node の標準と同じ", () => {
    const b = Buffer.from("写真のテスト 0123456789".repeat(50));
    expect(crc32(b)).toBe(zlib.crc32(b));
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });
  it("日本語の名前の写真を入れて、読み直すと同じ中身・UTF-8 の印", async () => {
    const entries: ZipEntry[] = [
      { name: "写真_テスト101_20261209_01.jpg", data: Buffer.from("one"), modifiedAt: new Date("2026-12-09T03:04:06Z") },
      { name: "写真_テスト101_20261209_02.png", data: Buffer.alloc(70_000, 7), modifiedAt: new Date("2026-12-09T03:04:06Z") },
    ];
    async function* gen() { for (const e of entries) yield e; }
    const zip = await collect(zipStream(gen()));
    const files = readZip(zip);
    expect(files.map((f) => f.name)).toEqual(entries.map((e) => e.name));
    files.forEach((f, i) => {
      expect(f.data.equals(entries[i].data)).toBe(true);
      expect(f.crc).toBe(zlib.crc32(entries[i].data));
      expect(f.flags & 0x0800).toBe(0x0800);
    });
  });
  it("1枚ずつ読む(次を求められるまで次の写真を読まない)", async () => {
    let read = 0;
    async function* gen() {
      for (let i = 0; i < 3; i++) {
        read += 1;
        yield { name: `p${i}.jpg`, data: Buffer.alloc(10), modifiedAt: new Date() };
      }
    }
    const reader = zipStream(gen()).getReader();
    await reader.read();
    expect(read).toBe(1);
    await reader.cancel();
  });
  it("0枚でも壊れていない ZIP", async () => {
    async function* gen(): AsyncGenerator<ZipEntry> { /* なし */ }
    expect(readZip(await collect(zipStream(gen())))).toEqual([]);
  });
  it("日時は日本時間の DOS 形式", () => {
    const { time, date } = dosDateTime(new Date("2026-12-09T03:04:06Z")); // 12:04:06 JST
    expect(date).toBe(((2026 - 1980) << 9) | (12 << 5) | 9);
    expect(time).toBe((12 << 11) | (4 << 5) | 3);
  });
});

describe("ファイル名(個人名を入れない)", () => {
  const now = new Date("2026-12-09T05:00:00Z");
  it("社内: 写真_物件名号室_日付_連番", () => {
    const base = internalPhotoBaseName({ buildingName: "テストマンション", roomNo: "101号室", address: "東京都テスト区1-1" }, now);
    expect(base).toBe("写真_テストマンション101_20261209");
    expect(photoEntryName(base, 0, 12, "jpg")).toBe("写真_テストマンション101_20261209_01.jpg");
    expect(photoEntryName(base, 99, 100, "jpg")).toBe("写真_テストマンション101_20261209_100.jpg");
    expect(photoSerial(0, 100)).toBe("001");
  });
  it("物件名が無ければ所在地・どちらも無ければ日付だけ・使えない文字は _", () => {
    expect(internalPhotoBaseName({ buildingName: null, roomNo: null, address: "〒100-0001 東京都テスト区1-1" }, now)).toBe("写真_東京都テスト区1-1_20261209");
    expect(internalPhotoBaseName({ buildingName: null, roomNo: null, address: null }, now)).toBe("写真_20261209");
    expect(internalPhotoBaseName({ buildingName: "A/B:C", roomNo: null, address: null }, now)).toBe("写真_A_B_C_20261209");
  });
  it("日付は日本時間", () => {
    expect(jstDateStamp(new Date("2026-12-09T16:00:00Z"))).toBe("20261210");
  });
  it("Content-Disposition は英数字の予備+UTF-8", () => {
    expect(attachmentDisposition("写真.zip", "photos.zip")).toBe("attachment; filename=\"photos.zip\"; filename*=UTF-8''%E5%86%99%E7%9C%9F.zip");
  });
  it("写真の種類 → 拡張子(3つだけ)", () => {
    expect(photoExtensionOf("image/JPEG")).toBe("jpg");
    expect(photoExtensionOf("image/png")).toBe("png");
    expect(photoExtensionOf("image/webp")).toBe("webp");
    expect(photoExtensionOf("image/heic")).toBeNull();
    expect(photoExtensionOf("application/pdf")).toBeNull();
  });
});

describe("社外へ渡す写真から位置情報などを外す", () => {
  it("JPEG: 位置情報・XMP・IPTC・コメントは消え、向きだけ戻る", () => {
    const input = jpegWithGps(6);
    expect(input.includes(Buffer.from(GPS_MARK, "latin1"))).toBe(true);
    const out = cleanPhotoForShare(input, "image/jpeg")!;
    expect(out).not.toBeNull();
    expect(out.includes(Buffer.from(GPS_MARK, "latin1"))).toBe(false);
    expect(out.includes(Buffer.from(PERSON_MARK, "utf8"))).toBe(false);
    expect(out.includes(Buffer.from("xmpmeta", "latin1"))).toBe(false);
    expect(out.includes(Buffer.from("Photoshop", "latin1"))).toBe(false);
    expect(jpegOrientationOf(out)).toBe(6);
    // もう一度外しても同じ(向きの器は1つだけ)。
    expect(cleanPhotoForShare(out, "image/jpeg")!.equals(out)).toBe(true);
  });
  it("向きが1(そのまま)なら向きの器も付けない", () => {
    const out = cleanPhotoForShare(jpegWithGps(1), "image/jpeg")!;
    expect(out.includes(Buffer.from("Exif", "latin1"))).toBe(false);
  });
  it("PNG: 文字の欄・eXIf は消える", () => {
    const out = cleanPhotoForShare(DIRTY_PNG, "image/png");
    expect(out).not.toBeNull();
    for (const t of ["tEXt", "iTXt", "zTXt", "eXIf"]) expect(out!.includes(Buffer.from(t, "latin1"))).toBe(false);
  });
  it("透過のある PNG は透過(tRNS)を戻す・位置情報の文字は消える(@codex #823 P2)", () => {
    for (const [type, trns] of [[3, Buffer.from([0])], [3, Buffer.from([0, 128])], [2, Buffer.from([0, 0, 0, 0, 0, 0])]] as const) {
      const out = cleanPhotoForShare(transparentPng(type, trns), "image/png")!;
      expect(out, `type ${type}`).not.toBeNull();
      expect(out.includes(Buffer.from(GPS_MARK, "latin1"))).toBe(false);
      const t = out.indexOf(Buffer.from("tRNS", "latin1"));
      expect(t, `type ${type}`).toBeGreaterThan(0);
      expect(out.subarray(t + 4, t + 4 + trns.length).equals(trns)).toBe(true);
      // 位置は PLTE の後・IDAT の前。CRC も合っている(もう一度通しても同じ)。
      expect(t).toBeLessThan(out.indexOf(Buffer.from("IDAT", "latin1")));
      if (type === 3) expect(t).toBeGreaterThan(out.indexOf(Buffer.from("PLTE", "latin1")));
      expect(cleanPhotoForShare(out, "image/png")!.equals(out)).toBe(true);
    }
  });
  it("形の違う tRNS は戻さない(パレットの色数より長い・RGB で6バイトでない)", () => {
    for (const [type, trns] of [[3, Buffer.from([0, 0, 0])], [2, Buffer.from([0, 0])]] as const) {
      const out = cleanPhotoForShare(transparentPng(type, trns), "image/png")!;
      expect(out).not.toBeNull();
      expect(out.includes(Buffer.from("tRNS", "latin1")), `type ${type}`).toBe(false);
    }
  });
  it("壊れた写真・扱えない種類は渡さない(元のまま出さない)", () => {
    expect(cleanPhotoForShare(Buffer.from("not a jpeg"), "image/jpeg")).toBeNull();
    expect(cleanPhotoForShare(jpegWithGps(6), "image/heic")).toBeNull();
    expect(cleanPhotoForShare(jpegWithGps(6), "application/pdf")).toBeNull();
  });
});

describe("相手のページ(住所・名前・トークンを出さない)", () => {
  const html = renderPhotoSharePage({
    companyName: "テスト不動産<株>", companyTel: "03-0000-0000", logo: null, title: "物件の写真<b>", numbers: [1, 2, 3],
    expiresAt: new Date("2026-12-16T15:00:00Z"), nonce: "NONCE",
  });
  it("会社名・題名・枚数・期限を出し、文字は逃がす", () => {
    expect(html).toContain("テスト不動産&lt;株&gt;");
    expect(html).toContain("物件の写真&lt;b&gt;");
    expect(html).toContain("3枚");
    expect(html).toContain("12月16日(水)まで");
    expect(html).toContain("まとめて保存(ZIP・3枚)");
    expect(html).toContain('href="tel:0300000000"');
  });
  it("写真の URL はスクリプトが今の URL から作る(HTML に /photos/ もトークンも無い)", () => {
    expect(html).not.toContain("/photos/");
    expect(html).toContain('data-t="1"');
    expect(html).toContain('data-t="3"');
    expect(html).not.toContain('data-t="4"');
    expect(html).toContain('<script nonce="NONCE">');
  });
  it("題名が空なら「写真」・写真が0枚なら案内", () => {
    const h = renderPhotoSharePage({ companyName: "A", companyTel: null, logo: null, title: null, numbers: [], expiresAt: new Date(), nonce: "N" });
    expect(h).toContain("<h1>写真</h1>");
    expect(h).toContain("お見せできる写真がありません");
    expect(h).not.toContain("tel:");
  });
  it("ロゴは data: の PNG/JPEG だけ", () => {
    const ok = renderPhotoSharePage({ companyName: "A", companyTel: null, logo: "data:image/png;base64,AAAA", title: null, numbers: [1], expiresAt: new Date(), nonce: "N" });
    expect(ok).toContain('<img src="data:image/png;base64,AAAA"');
    const ng = renderPhotoSharePage({ companyName: "A", companyTel: null, logo: "https://evil.example/x.png", title: null, numbers: [1], expiresAt: new Date(), nonce: "N" });
    expect(ng).not.toContain("evil.example");
  });
  it("ヘッダ: 外の部品を読まない・no-referrer・検索に載せない・残さない", () => {
    const h = photoPageHeaders("text/html; charset=utf-8", "N");
    expect(h["Content-Security-Policy"]).toContain("default-src 'none'");
    expect(h["Content-Security-Policy"]).toContain("img-src 'self' data:");
    expect(h["Content-Security-Policy"]).toContain("script-src 'nonce-N'");
    expect(h["Content-Security-Policy"]).not.toContain("connect-src");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
    expect(h["X-Robots-Tag"]).toContain("noindex");
    expect(h["Cache-Control"]).toBe("no-store");
    expect(photoPageHeaders("text/html")["Content-Security-Policy"]).not.toContain("script-src");
    expect(photoFileHeaders("image/jpeg", "inline")["Content-Security-Policy"]).toContain("sandbox");
  });
  it("使えないリンクの画面は会社名も出さない", () => {
    const h = renderPhotoShareMessage("このリンクは使えません。担当者へご連絡ください。");
    expect(h).toContain("このリンクは使えません。担当者へご連絡ください。");
    expect(h).not.toContain("<script");
  });
});

describe("nginx の見本(/photos/ の決まった形だけを通す)", () => {
  const conf = readFileSync(path.join(process.cwd(), "deploy/nginx/property-management.conf.example"), "utf8").replace(/\r\n/g, "\n");
  const https = conf.slice(conf.indexOf("# HTTPS"));
  const m = /location ~ "(\^\/photos\/[^"]+)" \{([\s\S]*?)\n {4}\}\n {4}location \/photos\/ \{([\s\S]*?)\n {4}\}/.exec(https);
  if (!m) throw new Error("/photos/ の location が見本にない");
  const [, locationRe, body, fallback] = m;
  const uriCheck = /if \(\$request_uri !~ "([^"]+)"\)/.exec(body)?.[1];
  const token = buildPhotoShareToken(newPhotoSharePublicId(), KEY);
  const SUB = "(/zip|/[tvd]/[1-9][0-9]{0,2})?";

  it("トークンの形がアプリと同じ", () => {
    expect(locationRe).toBe(`^/photos/${PHOTO_SHARE_TOKEN_SOURCE}${SUB}$`);
    expect(uriCheck).toBe(`^/photos/${PHOTO_SHARE_TOKEN_SOURCE}${SUB}(\\?.*)?$`);
  });
  it("ページ・ZIP・写真の道だけを通す", () => {
    const re = new RegExp(locationRe);
    for (const ok of [`/photos/${token}`, `/photos/${token}/zip`, `/photos/${token}/t/1`, `/photos/${token}/v/100`, `/photos/${token}/d/999`]) {
      expect(re.test(ok), ok).toBe(true);
    }
    for (const bad of ["/photos/", "/photos/abc", `/photos/${token}/`, `/photos/${token}/t/0`, `/photos/${token}/t/1000`, `/photos/${token}/x/1`, `/photos/${token}/zip/x`, "/uploads/x", `/x/photos/${token}`]) {
      expect(re.test(bad), bad).toBe(false);
    }
  });
  it("送られたままの URL に ../ や %2e や %2f があれば通さない", () => {
    const re = new RegExp(uriCheck as string);
    expect(re.test(`/photos/${token}/t/1`)).toBe(true);
    for (const bad of [
      `/api/secret/../../photos/${token}`, `/photos/${token}/../../api/x`, `/photos/${token}/%2e%2e/zip`, `/photos/${token}%2Fzip`, `/photos//${token}`,
    ]) expect(re.test(bad), bad).toBe(false);
  });
  it("正規化した道だけ渡す・ログに残さない・実 IP・ZIP はためずに流す・本文は受け取らない・形に合わない道は 404", () => {
    expect(body).toContain("proxy_pass         http://127.0.0.1:3000$uri;");
    expect(body).toContain("access_log off;");
    expect(body).toContain("proxy_set_header   X-Real-IP         $remote_addr;");
    expect(body).toContain("proxy_buffering    off;");
    expect(body).toContain("client_max_body_size 1k;");
    expect(fallback).toContain("return 404;");
    const http = conf.slice(0, conf.indexOf("# HTTPS"));
    expect(http).toMatch(/location \^~ \/photos\/ \{\n {8}access_log off;\n {8}error_log \/dev\/null crit;\n {8}return 301 https:\/\/\$host\$request_uri;/);
  });
});

describe("写真の番号・同時に作る数", () => {
  it("番号は 1〜999 の形だけ(あるかどうかは作ったときの並びで探す)", () => {
    expect(photoPositionOf("1")).toBe(0);
    expect(photoPositionOf("999")).toBe(998);
    expect(photoPositionOf("1000")).toBeNull();
    expect(photoPositionOf("0")).toBeNull();
    expect(photoPositionOf("01")).toBeNull();
    expect(photoPositionOf("1a")).toBeNull();
  });
  it("枠がいっぱいなら null・戻すと使える・2回戻しても1つだけ", () => {
    const pool = createSlotPool(2);
    const a = pool.acquire()!;
    const b = pool.acquire()!;
    expect(pool.acquire()).toBeNull();
    a();
    a();
    expect(pool.inUse()).toBe(1);
    expect(pool.acquire()).not.toBeNull();
    b();
  });
  it("流れが終わる・途中で切れると枠が戻る", async () => {
    const pool = createSlotPool(1);
    const release = pool.acquire()!;
    await collect(withRelease(new Blob(["abc"]).stream(), release));
    expect(pool.inUse()).toBe(0);
    const r2 = pool.acquire()!;
    const s = withRelease(new Blob(["abc"]).stream(), r2);
    await s.cancel();
    expect(pool.inUse()).toBe(0);
  });
});
