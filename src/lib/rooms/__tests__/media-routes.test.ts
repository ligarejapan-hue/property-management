import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// 「間取り・3D」タブ 第3弾=部屋の写真・動画(2026-12-18 発注者)。
// 動画は 8MB ずつ分けて置き、できあがりにする前に撮った場所を消す。写真は今の写真と同じ決まり。

vi.mock("@/lib/api-helpers", () => ({
  ApiError: class extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  getApiSession: vi.fn(),
  getUserPermissions: vi.fn(),
  apiResponse: vi.fn((body: unknown, status = 200) => Response.json(body as object, { status })),
  handleApiError: vi.fn((e: { status?: number; message?: string; code?: string }) =>
    Response.json({ error: { message: e?.message, code: e?.code } }, { status: e?.status ?? 500 }),
  ),
}));
vi.mock("@/lib/permissions", () => ({
  hasPermission: (perms: { resource: string; action: string }[], r: string, a: string) =>
    perms.some((p) => p.resource === r && p.action === a),
}));
vi.mock("@/lib/property-access", () => ({ canAccessPropertyRecord: vi.fn(() => true) }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRecordForWrite: vi.fn() }));

/** 置き場の偽物(中身を覚える)。 */
const blobs = vi.hoisted(() => new Map<string, Buffer>());
const storage = vi.hoisted(() => ({
  upload: vi.fn(async (b: Buffer, o: { key: string }) => {
    blobs.set(o.key, Buffer.from(b));
    return { url: "", key: o.key };
  }),
  delete: vi.fn(async (key: string) => {
    blobs.delete(key);
  }),
  read: vi.fn(async (key: string) => {
    const b = blobs.get(key);
    return b ? { body: b, contentType: "", size: b.length } : null;
  }),
}));
vi.mock("@/lib/storage", () => ({ getStorage: () => storage }));

const db = vi.hoisted(() => ({
  property: { findUnique: vi.fn() },
  propertyRoom: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  propertyRoomFile: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    aggregate: vi.fn(),
    create: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ default: db }));

import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { ROOM_UPLOAD_CHUNK_BYTES as CHUNK } from "@/lib/rooms/constants";
import { VideoUnreadableError, scrubChunkedVideoLocation } from "@/lib/rooms/chunked";
import { chunkKey, photoFormatOf, storageKeysOfFiles, toRoomDto } from "@/lib/rooms/server";
import * as videoStart from "@/app/api/properties/[id]/rooms/[roomId]/videos/route";
import * as videoChunk from "@/app/api/properties/[id]/rooms/[roomId]/videos/[fileId]/chunks/[index]/route";
import * as videoComplete from "@/app/api/properties/[id]/rooms/[roomId]/videos/[fileId]/complete/route";
import * as photoRoute from "@/app/api/properties/[id]/rooms/[roomId]/photos/route";
import * as photoDelete from "@/app/api/properties/[id]/rooms/[roomId]/photos/[fileId]/route";
import * as orderRoute from "@/app/api/properties/[id]/rooms/[roomId]/media/order/route";
import * as fileRoute from "@/app/api/properties/[id]/rooms/files/[fileId]/route";
import { box, iphoneMoov } from "./video-fixtures";

const P = "0b6f6c1e-0000-4000-8000-000000000001";
const R = "0b6f6c1e-0000-4000-8000-000000000002";
const F = "0b6f6c1e-0000-4000-8000-000000000003";
const F2 = "0b6f6c1e-0000-4000-8000-000000000004";
const BASE = `property-rooms/${P}/${R}/1-x.mov`;
const READ = [{ resource: "property", action: "read" }];
const WRITE = [...READ, { resource: "property", action: "write" }];
// 読める最小の JPEG(SOI・APP0 JFIF・SOS・EOI)=付随情報を落とす処理が通る形。
const JPEG = Buffer.from("ffd8ffe000104a46494600010100000100010000ffda000801010000003f0000ffd9", "hex");

const roomCtx = { params: Promise.resolve({ id: P, roomId: R }) };
const fileCtx = { params: Promise.resolve({ id: P, roomId: R, fileId: F }) };

/** 動画を分けて置き場に入れる(ftyp + 大きな mdat + 最後に moov=8MB の境目をまたぐ)。 */
function putVideo(moov: Buffer, mdatBody = CHUNK - 40): Buffer {
  const ftyp = box("ftyp", Buffer.from("qt  \u0000\u0000\u0000\u0000qt  ", "latin1"));
  const mdat = box("mdat", Buffer.alloc(mdatBody, 0xab));
  const video = Buffer.concat([ftyp, mdat, moov]);
  for (let i = 0; i * CHUNK < video.length; i++) blobs.set(chunkKey(BASE, i), video.subarray(i * CHUNK, (i + 1) * CHUNK));
  return video;
}
function readVideo(size: number): Buffer {
  const parts: Buffer[] = [];
  for (let i = 0; i * CHUNK < size; i++) parts.push(blobs.get(chunkKey(BASE, i)) as Buffer);
  return Buffer.concat(parts);
}

function formReq(form: FormData, length = "1000") {
  const req = new Request("http://x/api", { method: "POST", body: form });
  return {
    headers: { get: (n: string) => (n.toLowerCase() === "content-length" ? length : req.headers.get(n)) },
    formData: () => req.formData(),
  } as unknown as Parameters<typeof photoRoute.POST>[0];
}
function jsonReq(body: unknown, method = "POST") {
  return new Request("http://x/api", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof videoStart.POST>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  blobs.clear();
  (getApiSession as Mock).mockResolvedValue({ id: "u1", role: "admin" });
  (getUserPermissions as Mock).mockResolvedValue(WRITE);
  db.property.findUnique.mockResolvedValue({ id: P, createdBy: "u1", assignedTo: null });
  db.$transaction.mockImplementation(async (cb: (tx: typeof db) => unknown) => cb(db));
  db.propertyRoom.findFirst.mockResolvedValue({ id: R });
  db.propertyRoom.findUnique.mockResolvedValue({
    id: R,
    name: "LDK",
    areaSqm: null,
    areaSource: null,
    sortOrder: 0,
    updatedAt: new Date("2026-12-18T00:00:00Z"),
    files: [],
  });
  db.propertyRoomFile.findMany.mockResolvedValue([]);
  db.propertyRoomFile.count.mockResolvedValue(0);
  db.propertyRoomFile.aggregate.mockImplementation(async (args: { _sum?: unknown; _max?: unknown }) =>
    args._max ? { _max: { sortOrder: 4 } } : { _sum: { fileSize: 0 } },
  );
  db.propertyRoomFile.create.mockResolvedValue({ id: F });
  db.propertyRoomFile.updateMany.mockResolvedValue({ count: 1 });
  db.propertyRoomFile.deleteMany.mockResolvedValue({ count: 1 });
});

/** できあがりの名前(2回目の updateMany=仕上げ中→動画 の storageKey)。 */
function finalBase(): string {
  return db.propertyRoomFile.updateMany.mock.calls[1][0].data.storageKey;
}
function readAt(base: string, size: number): Buffer {
  const parts: Buffer[] = [];
  for (let i = 0; i * CHUNK < size; i++) parts.push(blobs.get(chunkKey(base, i)) as Buffer);
  return Buffer.concat(parts);
}

describe("分けて置いた動画から撮った場所を消す", () => {
  it("moov が 8MB の境目をまたいでも、撮った場所だけ消す(大きさ・映像の部分は変えない)", async () => {
    const original = putVideo(iphoneMoov());
    expect(original.length).toBeGreaterThan(CHUNK);
    const n = await scrubChunkedVideoLocation(BASE, original.length);
    expect(n).toBe(3);
    const after = readVideo(original.length);
    expect(after.length).toBe(original.length);
    expect(after.toString("latin1")).not.toContain("+35.6812");
    expect(after.toString("latin1")).not.toContain("location");
    // ftyp と mdat(映像)は1バイトも変えない
    const moovAt = original.length - iphoneMoov().length;
    expect(after.subarray(0, moovAt).equals(original.subarray(0, moovAt))).toBe(true);
  });
  it("撮った場所が無い動画は書き戻さない", async () => {
    const moov = box("moov", box("mvhd", Buffer.alloc(100)));
    const original = putVideo(moov, 100);
    const n = await scrubChunkedVideoLocation(BASE, original.length);
    expect(n).toBe(0);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("moov の無いもの・箱の大きさが壊れたものは読めない", async () => {
    const noMoov = Buffer.concat([box("ftyp", Buffer.from("isom")), box("mdat", Buffer.alloc(10))]);
    blobs.set(chunkKey(BASE, 0), noMoov);
    await expect(scrubChunkedVideoLocation(BASE, noMoov.length)).rejects.toBeInstanceOf(VideoUnreadableError);
    const broken = Buffer.concat([box("ftyp", Buffer.from("isom")), Buffer.from([0, 0, 0x99, 0x99]), Buffer.from("mdat")]);
    blobs.set(chunkKey(BASE, 0), broken);
    await expect(scrubChunkedVideoLocation(BASE, broken.length)).rejects.toBeInstanceOf(VideoUnreadableError);
  });
  it("moov の中が読めない動画は断る(撮った場所が残ったまま入れない)", async () => {
    const bad = box("moov", box("udta", Buffer.from([0, 0, 0x10, 0, 0x41])));
    const video = Buffer.concat([box("ftyp", Buffer.from("isom")), bad]);
    blobs.set(chunkKey(BASE, 0), video);
    await expect(scrubChunkedVideoLocation(BASE, video.length)).rejects.toBeInstanceOf(VideoUnreadableError);
  });
  it("一番外の XMP は種類を free に・中身を 0 に", async () => {
    const xmp = box("uuid", Buffer.from("be7acfcb97a942e89c71999491e3afac", "hex"), Buffer.from("<x:xmpmeta>+35.6812</x:xmpmeta>"));
    const video = Buffer.concat([box("ftyp", Buffer.from("isom")), xmp, box("moov", box("mvhd", Buffer.alloc(10)))]);
    blobs.set(chunkKey(BASE, 0), video);
    expect(await scrubChunkedVideoLocation(BASE, video.length)).toBe(1);
    const after = blobs.get(chunkKey(BASE, 0)) as Buffer;
    expect(after.length).toBe(video.length);
    expect(after.toString("latin1")).not.toContain("+35.6812");
    expect(after.toString("latin1")).toContain("free");
  });
});

describe("動画を送る", () => {
  it("写真と合わせて 1部屋 60個まで(写真も数える)", async () => {
    db.propertyRoomFile.count.mockResolvedValue(60);
    const res = await videoStart.POST(jsonReq({ fileName: "walk.mov", fileSize: 10 }), roomCtx);
    expect(res.status).toBe(422);
    expect(db.propertyRoomFile.count.mock.calls[0][0].where.kind).toEqual({ in: ["photo", "video", "video_upload", "video_finalizing"] });
  });
  it("500MB を超える・動画でない名前は 422", async () => {
    expect((await videoStart.POST(jsonReq({ fileName: "a.mov", fileSize: 500 * 1024 * 1024 + 1 }), roomCtx)).status).toBe(422);
    expect((await videoStart.POST(jsonReq({ fileName: "a.avi", fileSize: 10 }), roomCtx)).status).toBe(422);
  });
  it("送っている途中の動画の行を作る(MOV=video/quicktime)", async () => {
    const res = await videoStart.POST(jsonReq({ fileName: "walk.MOV", fileSize: CHUNK + 1 }), roomCtx);
    expect(res.status).toBe(201);
    expect(db.propertyRoomFile.create.mock.calls[0][0].data).toMatchObject({ kind: "video_upload", mimeType: "video/quicktime" });
  });
  it("0番目の中身が動画でなければ 422(置かない)", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue({ id: F, storageKey: BASE, fileSize: 20, fileName: "walk.mov" });
    const body = Buffer.from("<html><body>xxxxxx");
    const req = {
      headers: { get: (n: string) => (n.toLowerCase() === "content-length" ? "20" : null) },
      arrayBuffer: async () => Buffer.concat([body, Buffer.alloc(20 - body.length)]),
    } as unknown as Parameters<typeof videoChunk.PUT>[0];
    const res = await videoChunk.PUT(req, { params: Promise.resolve({ id: P, roomId: R, fileId: F, index: "0" }) });
    expect(res.status).toBe(422);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("送り終えると、仕上げ中にして・別の名前に写して撮った場所を消し・元の部分を消してから動画にする", async () => {
    const video = putVideo(iphoneMoov());
    db.propertyRoomFile.findFirst.mockResolvedValue({ storageKey: BASE, fileSize: video.length, fileName: "LDK walk.mov" });
    const res = await videoComplete.POST({} as never, fileCtx);
    expect(res.status).toBe(200);
    expect(lockPropertyRecordForWrite).toHaveBeenCalled();
    expect(db.propertyRoomFile.updateMany.mock.calls[0][0]).toEqual({
      where: { id: F, roomId: R, propertyId: P, kind: "video_upload" },
      data: { kind: "video_finalizing" },
    });
    const base = finalBase();
    expect(base).not.toBe(BASE);
    expect(db.propertyRoomFile.updateMany.mock.calls[1][0]).toEqual({
      where: { id: F, roomId: R, propertyId: P, kind: "video_finalizing" },
      data: { kind: "video", storageKey: base, sortOrder: 5 },
    });
    expect(readAt(base, video.length).toString("latin1")).not.toContain("+35.6812");
    expect(readAt(base, video.length).length).toBe(video.length);
    // 撮った場所の残った元の部分は消す
    expect(blobs.has(chunkKey(BASE, 0))).toBe(false);
    expect(blobs.has(chunkKey(BASE, 1))).toBe(false);
    const audit = (writeAuditLog as Mock).mock.calls[0][0];
    expect(audit.action).toBe("room_video_upload");
    expect(audit.detail).toMatchObject({ format: "mov", locationRemoved: 3 });
    expect(JSON.stringify(audit)).not.toContain("walk");
  });
  it("動画として読めなければ 422・行と置いたものを全部消す(動画にしない)", async () => {
    const junk = Buffer.concat([box("ftyp", Buffer.from("isom")), box("mdat", Buffer.alloc(10))]);
    blobs.set(chunkKey(BASE, 0), junk);
    db.propertyRoomFile.findFirst.mockResolvedValue({ storageKey: BASE, fileSize: junk.length, fileName: "a.mp4" });
    const res = await videoComplete.POST({} as never, fileCtx);
    expect(res.status).toBe(422);
    expect(db.propertyRoomFile.updateMany).toHaveBeenCalledTimes(1); // 仕上げ中にしただけ
    expect(db.propertyRoomFile.deleteMany.mock.calls.at(-1)![0].where).toEqual({ id: F, propertyId: P, kind: "video_finalizing" });
    expect(blobs.size).toBe(0);
  });
  it("一番外に知らない箱があれば断る", async () => {
    const video = Buffer.concat([box("ftyp", Buffer.from("isom")), box("abcd", Buffer.from("+35.6812")), box("moov", box("mvhd", Buffer.alloc(10)))]);
    blobs.set(chunkKey(BASE, 0), video);
    await expect(scrubChunkedVideoLocation(BASE, video.length)).rejects.toBeInstanceOf(VideoUnreadableError);
  });
  it("一番外の udta・meta の撮った場所も消す", async () => {
    const udta = box("udta", box("\u00a9xyz", Buffer.from("+35.6812+139.7671/")));
    const video = Buffer.concat([box("ftyp", Buffer.from("isom")), udta, box("moov", box("mvhd", Buffer.alloc(10)))]);
    blobs.set(chunkKey(BASE, 0), video);
    expect(await scrubChunkedVideoLocation(BASE, video.length)).toBe(1);
    expect((blobs.get(chunkKey(BASE, 0)) as Buffer).toString("latin1")).not.toContain("+35.6812");
  });
  it("小さな箱がたくさんあっても、同じ部分を何度も読み直さない", async () => {
    const many = Array.from({ length: 200 }, () => box("free", Buffer.alloc(4)));
    const video = Buffer.concat([box("ftyp", Buffer.from("isom")), ...many, box("moov", box("mvhd", Buffer.alloc(10)))]);
    blobs.set(chunkKey(BASE, 0), video);
    await scrubChunkedVideoLocation(BASE, video.length);
    expect(storage.read).toHaveBeenCalledTimes(1);
  });
  it("仕上げ中・できあがったあとに遅れて届いた送り直しは置かない(撮った場所を消したあとを元に戻させない)", async () => {
    const body = Buffer.concat([box("ftyp", Buffer.from("qt  ")), Buffer.alloc(8)]);
    db.propertyRoomFile.findFirst
      .mockResolvedValueOnce({ id: F, storageKey: BASE, fileSize: body.length, fileName: "walk.mov" }) // 受け取る前=送っている途中
      .mockResolvedValueOnce(null); // 置いたあと=もう「送っている途中」ではない
    const req = {
      headers: { get: (n: string) => (n.toLowerCase() === "content-length" ? String(body.length) : null) },
      arrayBuffer: async () => body,
    } as unknown as Parameters<typeof videoChunk.PUT>[0];
    const res = await videoChunk.PUT(req, { params: Promise.resolve({ id: P, roomId: R, fileId: F, index: "0" }) });
    expect(res.status).toBe(404);
    expect(db.propertyRoomFile.findFirst.mock.calls[1][0].where).toEqual({
      id: F,
      propertyId: P,
      kind: { in: ["video_upload", "video_finalizing"] },
      storageKey: BASE,
    });
    expect(blobs.has(chunkKey(BASE, 0))).toBe(false);
  });
});

describe("写真を入れる(POST photos)", () => {
  const photoForm = (bytes: Buffer = JPEG, name = "LDK.jpg", type = "image/jpeg", thumb?: Buffer) => {
    const f = new FormData();
    f.append("file", new File([new Uint8Array(bytes)], name, { type }));
    if (thumb) f.append("thumbnail", new File([new Uint8Array(thumb)], "t.jpg", { type: "image/jpeg" }));
    return f;
  };

  it("物件の編集の権限が無ければ 403", async () => {
    (getUserPermissions as Mock).mockResolvedValue(READ);
    expect((await photoRoute.POST(formReq(photoForm()), roomCtx)).status).toBe(403);
  });
  it("大きすぎる送信は本文を読む前に 413", async () => {
    expect((await photoRoute.POST(formReq(photoForm(), String(20 * 1024 * 1024)), roomCtx)).status).toBe(413);
  });
  it("HEIC はそのまま受け取らない(画面が JPEG に変える)", async () => {
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypheic"), Buffer.alloc(16)]);
    const res = await photoRoute.POST(formReq(photoForm(heic, "a.heic", "image/heic")), roomCtx);
    expect(res.status).toBe(422);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("写真でない中身は 422(送ってきた型は信じない)", async () => {
    const res = await photoRoute.POST(formReq(photoForm(Buffer.from("<svg onload=x>"), "a.jpg", "image/jpeg")), roomCtx);
    expect(res.status).toBe(422);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("形式は中身から決める・縮小画像も置く・並びは最後・監査にファイル名なし", async () => {
    const res = await photoRoute.POST(formReq(photoForm(JPEG, "LDK.png", "image/png", JPEG)), roomCtx);
    expect(res.status).toBe(201);
    const data = db.propertyRoomFile.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ kind: "photo", mimeType: "image/jpeg", sortOrder: 5, fileName: "LDK.png" });
    expect(data.storageKey).toMatch(new RegExp(`^property-rooms/${P}/${R}/\\d+-[0-9a-f-]+\\.jpg$`));
    expect(data.thumbKey).toMatch(/\.jpg$/);
    expect(storage.upload).toHaveBeenCalledTimes(2);
    const audit = (writeAuditLog as Mock).mock.calls[0][0];
    expect(audit.action).toBe("room_photo_upload");
    expect(JSON.stringify(audit)).not.toContain("LDK");
  });
  it("合計 3GB を超えるなら 422・置いた写真と縮小画像を消す", async () => {
    db.propertyRoomFile.aggregate.mockResolvedValue({ _sum: { fileSize: 3 * 1024 * 1024 * 1024 } });
    const res = await photoRoute.POST(formReq(photoForm(JPEG, "a.jpg", "image/jpeg", JPEG)), roomCtx);
    expect(res.status).toBe(422);
    expect(blobs.size).toBe(0);
  });
  it("写真と動画は合わせて 1部屋 60個まで", async () => {
    db.propertyRoomFile.count.mockResolvedValue(60);
    const res = await photoRoute.POST(formReq(photoForm()), roomCtx);
    expect(res.status).toBe(422);
    expect(blobs.size).toBe(0);
  });
  it("写真の形式の見分け", () => {
    expect(photoFormatOf(JPEG)?.mimeType).toBe("image/jpeg");
    expect(photoFormatOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))?.mimeType).toBe("image/png");
    expect(photoFormatOf(Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "))?.mimeType).toBe("image/webp");
    expect(photoFormatOf(Buffer.from("GIF89a....."))).toBeNull();
  });
});

describe("写真を消す・並べ替える", () => {
  it("写真を消すと、写真と縮小画像を置き場から消す", async () => {
    blobs.set("p.jpg", JPEG);
    blobs.set("t.jpg", JPEG);
    db.propertyRoomFile.findFirst.mockResolvedValue({ storageKey: "p.jpg", thumbKey: "t.jpg", kind: "photo", fileSize: 10 });
    const res = await photoDelete.DELETE({} as never, fileCtx);
    expect(res.status).toBe(200);
    expect(db.propertyRoomFile.findFirst.mock.calls[0][0].where).toEqual({ id: F, roomId: R, kind: "photo" });
    expect(blobs.size).toBe(0);
    expect((writeAuditLog as Mock).mock.calls[0][0].action).toBe("room_photo_delete");
  });
  it("並び順: 部屋の写真・動画と数が合わなければ 409", async () => {
    db.propertyRoomFile.findMany.mockResolvedValue([{ id: F }, { id: F2 }]);
    const res = await orderRoute.PUT(jsonReq({ fileIds: [F] }, "PUT"), roomCtx);
    expect(res.status).toBe(409);
    expect(db.propertyRoomFile.update).not.toHaveBeenCalled();
  });
  it("並び順: 上からの順に番号を振る(大文字の id でも)", async () => {
    db.propertyRoomFile.findMany.mockResolvedValue([{ id: F }, { id: F2 }]);
    const res = await orderRoute.PUT(jsonReq({ fileIds: [F2.toUpperCase(), F] }, "PUT"), roomCtx);
    expect(res.status).toBe(200);
    expect(db.propertyRoomFile.update.mock.calls.map((c) => [c[0].where.id, c[0].data.sortOrder])).toEqual([
      [F2, 0],
      [F, 1],
    ]);
    expect(db.propertyRoomFile.findMany.mock.calls[0][0].where).toEqual({ roomId: R, kind: { in: ["photo", "video"] } });
  });
});

describe("配る・後始末・部屋の情報", () => {
  it("送っている途中の動画は開けない・できあがった動画は Range で答える", async () => {
    const video = putVideo(iphoneMoov());
    const row = { storageKey: BASE, thumbKey: null, mimeType: "video/quicktime", fileName: "walk.mov", fileSize: video.length };
    const get = (range?: string) =>
      fileRoute.GET(
        { nextUrl: new URL("http://x/api"), headers: { get: (n: string) => (n === "range" ? (range ?? null) : null) } } as never,
        fileCtx,
      );
    db.propertyRoomFile.findFirst.mockResolvedValue({ ...row, kind: "video_upload" });
    expect((await get()).status).toBe(404);
    db.propertyRoomFile.findFirst.mockResolvedValue({ ...row, kind: "video" });
    const res = await get(`bytes=${CHUNK - 1}-${CHUNK}`);
    expect(res.status).toBe(206);
    expect(res.headers.get("content-type")).toBe("video/quicktime");
    expect([...Buffer.from(await res.arrayBuffer())]).toEqual([...video.subarray(CHUNK - 1, CHUNK + 1)]);
  });
  it("動画は分けて置いた全部を消す対象にする", () => {
    expect(storageKeysOfFiles([{ storageKey: BASE, thumbKey: null, kind: "video", fileSize: CHUNK + 1 }])).toEqual([
      chunkKey(BASE, 0),
      chunkKey(BASE, 1),
    ]);
    expect(storageKeysOfFiles([{ storageKey: BASE, thumbKey: null, kind: "video_upload", fileSize: 1 }])).toEqual([chunkKey(BASE, 0)]);
  });
  it("部屋の情報: 写真・動画は並びのとおり・送っている途中は出さない", () => {
    const at = new Date("2026-12-18T00:00:00Z");
    const f = (id: string, kind: string, sortOrder: number, thumbKey: string | null = null) => ({
      id,
      kind,
      mimeType: kind === "photo" ? "image/jpeg" : "video/mp4",
      sortOrder,
      fileName: `${id}.x`,
      fileSize: 1,
      pageCount: null,
      pageNo: null,
      parentId: null,
      width: null,
      height: null,
      thumbKey,
      areaCandidates: [],
      createdAt: at,
    });
    const dto = toRoomDto({
      id: R,
      name: "LDK",
      areaSqm: null,
      areaSource: null,
      sortOrder: 0,
      updatedAt: at,
      files: [f("a", "photo", 0, "t"), f("b", "video", 1), f("c", "video_upload", 2), f("d", "photo", 3)],
    });
    expect(dto.media.map((m) => [m.id, m.kind, m.hasThumb])).toEqual([
      ["a", "photo", true],
      ["b", "video", false],
      ["d", "photo", false],
    ]);
  });
});

describe("仕上げ中に遅れて届いた送り直し", () => {
  it("仕上げ中(同じ名前)なら元の部分を消さない=仕上げが写している途中でも欠けない", async () => {
    const body = Buffer.concat([box("ftyp", Buffer.from("qt  ")), Buffer.alloc(8)]);
    db.propertyRoomFile.findFirst
      .mockResolvedValueOnce({ id: F, storageKey: BASE, fileSize: body.length, fileName: "walk.mov" })
      .mockResolvedValueOnce({ id: F }); // 置いたあと=仕上げ中(同じ名前)
    const req = {
      headers: { get: (n: string) => (n.toLowerCase() === "content-length" ? String(body.length) : null) },
      arrayBuffer: async () => body,
    } as unknown as Parameters<typeof videoChunk.PUT>[0];
    const res = await videoChunk.PUT(req, { params: Promise.resolve({ id: P, roomId: R, fileId: F, index: "0" }) });
    expect(res.status).toBe(200);
    expect(blobs.has(chunkKey(BASE, 0))).toBe(true);
  });
});

describe("撮った場所を消している間に取り消されたとき", () => {
  it("仕上げの最後で行が無くなっていたら、写した方を消す(元の部分は取り消し側が消す)", async () => {
    const video = putVideo(iphoneMoov());
    db.propertyRoomFile.findFirst.mockResolvedValue({ storageKey: BASE, fileSize: video.length, fileName: "a.mov" });
    db.propertyRoomFile.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    db.propertyRoomFile.deleteMany.mockResolvedValue({ count: 0 });
    const res = await videoComplete.POST({} as never, fileCtx);
    expect(res.status).toBe(404);
    const base = finalBase();
    expect([...blobs.keys()].some((k) => k.startsWith(base))).toBe(false);
  });
  it("先に取り消されていた(仕上げ中にできない)なら何も写さない", async () => {
    const video = putVideo(iphoneMoov());
    db.propertyRoomFile.findFirst.mockResolvedValue({ storageKey: BASE, fileSize: video.length, fileName: "a.mov" });
    db.propertyRoomFile.updateMany.mockResolvedValue({ count: 0 });
    const res = await videoComplete.POST({} as never, fileCtx);
    expect(res.status).toBe(404);
    expect(storage.upload).not.toHaveBeenCalled();
  });
});
