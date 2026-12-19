import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// 「間取り・3D」タブ 第2弾=3D(2026-12-18 発注者)。8MB ずつ分けて送る・分けて置く・つなげて配る(Range も)。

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

const storage = vi.hoisted(() => ({ upload: vi.fn(), delete: vi.fn(), read: vi.fn() }));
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
    delete: vi.fn(),
  },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ default: db }));

import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import {
  MAX_PROPERTY_ROOM_BYTES,
  MAX_ROOM_MODEL_BYTES,
  ROOM_UPLOAD_CHUNK_BYTES as CHUNK,
  chunkCountFor,
  expectedChunkLength,
  roomModelFormatFromName,
} from "@/lib/rooms/constants";
import { startUploadSchemaFor } from "@/lib/rooms/chunked";
const startModelUploadSchema = startUploadSchemaFor("model");
import {
  chunkKey,
  isModelHeader,
  parseByteRange,
  planChunkSlices,
  storageKeysOfFiles,
  toRoomDto,
} from "@/lib/rooms/server";
import * as startRoute from "@/app/api/properties/[id]/rooms/[roomId]/models/route";
import * as chunkRoute from "@/app/api/properties/[id]/rooms/[roomId]/models/[fileId]/chunks/[index]/route";
import * as completeRoute from "@/app/api/properties/[id]/rooms/[roomId]/models/[fileId]/complete/route";
import * as modelRoute from "@/app/api/properties/[id]/rooms/[roomId]/models/[fileId]/route";
import * as fileRoute from "@/app/api/properties/[id]/rooms/files/[fileId]/route";

const P = "0b6f6c1e-0000-4000-8000-000000000001";
const R = "0b6f6c1e-0000-4000-8000-000000000002";
const F = "0b6f6c1e-0000-4000-8000-000000000003";
const BASE = `property-rooms/${P}/${R}/1-x.glb`;
const READ = [{ resource: "property", action: "read" }];
const WRITE = [...READ, { resource: "property", action: "write" }];
const GLB_HEAD = Buffer.from("glTF\u0002\u0000\u0000\u0000", "latin1");

function jsonReq(body: unknown) {
  return new Request("http://x/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof startRoute.POST>[0];
}

function chunkReq(body: Buffer, length: string | null = String(body.length)) {
  const arrayBuffer = vi.fn(async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length));
  return {
    req: {
      headers: { get: (n: string) => (n.toLowerCase() === "content-length" ? length : null) },
      arrayBuffer,
    } as unknown as Parameters<typeof chunkRoute.PUT>[0],
    arrayBuffer,
  };
}

function getReq(range?: string, query = "") {
  const url = new URL(`http://x/api${query}`);
  return {
    nextUrl: url,
    headers: { get: (n: string) => (n.toLowerCase() === "range" ? (range ?? null) : null) },
  } as unknown as Parameters<typeof fileRoute.GET>[0];
}

const roomCtx = { params: Promise.resolve({ id: P, roomId: R }) };
const fileCtx = { params: Promise.resolve({ id: P, roomId: R, fileId: F }) };
const chunkCtx = (index: string) => ({ params: Promise.resolve({ id: P, roomId: R, fileId: F, index }) });

beforeEach(() => {
  vi.clearAllMocks();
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
  db.propertyRoomFile.aggregate.mockResolvedValue({ _sum: { fileSize: 0 } });
  db.propertyRoomFile.create.mockResolvedValue({ id: F });
  db.propertyRoomFile.updateMany.mockResolvedValue({ count: 1 });
  storage.upload.mockImplementation(async (_b: Buffer, o: { key: string }) => ({ url: "", key: o.key }));
});

describe("分け方(純関数)", () => {
  it("8MB ちょうどは1つ・1バイト超えると2つ(最後は余りの大きさ)", () => {
    expect(chunkCountFor(CHUNK)).toBe(1);
    expect(expectedChunkLength(CHUNK, 0)).toBe(CHUNK);
    expect(chunkCountFor(CHUNK + 1)).toBe(2);
    expect(expectedChunkLength(CHUNK + 1, 0)).toBe(CHUNK);
    expect(expectedChunkLength(CHUNK + 1, 1)).toBe(1);
    expect(expectedChunkLength(CHUNK + 1, 2)).toBeNull();
    expect(expectedChunkLength(CHUNK + 1, -1)).toBeNull();
    expect(expectedChunkLength(CHUNK + 1, 0.5)).toBeNull();
  });
  it("8MB は nginx(12MB)と proxy(10MB)の上限の内側", () => {
    expect(CHUNK).toBeLessThan(10 * 1000 * 1000);
  });
  it("形式は拡張子で決める(大文字も)・対応していないものは null", () => {
    expect(roomModelFormatFromName("LDK.GLB")).toBe("glb");
    expect(roomModelFormatFromName("scan.spz")).toBe("spz");
    expect(roomModelFormatFromName("scan.ply")).toBe("ply");
    expect(roomModelFormatFromName("room.usdz")).toBe("usdz");
    expect(roomModelFormatFromName("sample.obj")).toBeNull();
    expect(roomModelFormatFromName("glb")).toBeNull();
    expect(roomModelFormatFromName("a.constructor")).toBeNull();
  });
  it("消すときは、分けて置いたもの全部と縮小画像を拾う(分けない種類は1つ)", () => {
    expect(
      storageKeysOfFiles([
        { storageKey: BASE, thumbKey: null, kind: "model", fileSize: CHUNK * 2 + 5 },
        { storageKey: "a.pdf", thumbKey: "t.jpg", kind: "floorplan_page", fileSize: 10 },
        { storageKey: "u.ply", thumbKey: null, kind: "model_upload", fileSize: 3 },
      ]),
    ).toEqual([chunkKey(BASE, 0), chunkKey(BASE, 1), chunkKey(BASE, 2), "a.pdf", "t.jpg", chunkKey("u.ply", 0)]);
    expect(chunkKey(BASE, 12)).toBe(`${BASE}.part0012`);
  });
  it("先頭の印で形式を確かめる", () => {
    expect(isModelHeader("glb", GLB_HEAD)).toBe(true);
    expect(isModelHeader("glb", Buffer.from("<html>"))).toBe(false);
    expect(isModelHeader("usdz", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]))).toBe(true);
    expect(isModelHeader("ply", Buffer.from("ply\nformat"))).toBe(true);
    expect(isModelHeader("ply", Buffer.from("ply\r\nformat"))).toBe(true);
    expect(isModelHeader("ply", Buffer.from("plyx"))).toBe(false);
    expect(isModelHeader("spz", Buffer.from([0x1f, 0x8b, 8]))).toBe(true);
    expect(isModelHeader("spz", Buffer.from("NGSP"))).toBe(true);
    expect(isModelHeader("spz", Buffer.from("glTF"))).toBe(false);
  });
  it("範囲を、分けたどこからどこまでに直す(境目をまたぐ)", () => {
    expect(planChunkSlices(CHUNK * 2, CHUNK - 2, CHUNK + 1)).toEqual([
      { index: 0, from: CHUNK - 2, to: CHUNK },
      { index: 1, from: 0, to: 2 },
    ]);
    expect(planChunkSlices(10, 0, 9)).toEqual([{ index: 0, from: 0, to: 10 }]);
    expect(planChunkSlices(10, 0, 10)).toEqual([]);
  });
  it("Range を読む(1つの範囲だけ)", () => {
    expect(parseByteRange(null, 100)).toBeNull();
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=50-500", 100)).toEqual({ start: 50, end: 99 });
    expect(parseByteRange("bytes=100-", 100)).toBe("invalid");
    expect(parseByteRange("bytes=-0", 100)).toBe("invalid");
    // 書き方が読めないものは無視して全部を返す(RFC 9110)
    expect(parseByteRange("bytes=9-0", 100)).toBeNull();
    expect(parseByteRange("bytes=0-1,3-4", 100)).toBeNull();
    expect(parseByteRange("items=0-1", 100)).toBeNull();
    expect(parseByteRange("bytes=-", 100)).toBeNull();
  });
  it("送り始めの入力: 形式・大きさ", () => {
    expect(startModelUploadSchema.safeParse({ fileName: "a.glb", fileSize: 10 }).success).toBe(true);
    expect(startModelUploadSchema.safeParse({ fileName: "a.obj", fileSize: 10 }).success).toBe(false);
    expect(startModelUploadSchema.safeParse({ fileName: "a.glb", fileSize: 0 }).success).toBe(false);
    expect(startModelUploadSchema.safeParse({ fileName: "a.glb", fileSize: MAX_ROOM_MODEL_BYTES + 1 }).success).toBe(false);
    expect(startModelUploadSchema.safeParse({ fileName: "a.glb", fileSize: 1.5 }).success).toBe(false);
    expect(startModelUploadSchema.safeParse({ fileName: "a.glb", fileSize: 1, extra: 1 }).success).toBe(false);
  });
  it("部屋の 3D はできあがったものだけ出す(送っている途中は出さない)", () => {
    const at = new Date("2026-12-18T00:00:00Z");
    const file = (id: string, kind: string, fileName: string) => ({
      id,
      kind,
      fileName,
      fileSize: 5,
      mimeType: "application/octet-stream",
      sortOrder: 0,
      pageCount: null,
      pageNo: null,
      parentId: null,
      width: null,
      height: null,
      thumbKey: null,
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
      files: [file("m1", "model", "LDK.glb"), file("m2", "model_upload", "b.spz"), file("m3", "model", "c.spz")],
    });
    expect(dto.models.map((m) => [m.id, m.format])).toEqual([
      ["m1", "glb"],
      ["m3", "spz"],
    ]);
  });
});

describe("送り始める(POST models)", () => {
  it("物件の編集の権限が無ければ 403(DB に書かない)", async () => {
    (getUserPermissions as Mock).mockResolvedValue(READ);
    const res = await startRoute.POST(jsonReq({ fileName: "a.glb", fileSize: 10 }), roomCtx);
    expect(res.status).toBe(403);
    expect(db.propertyRoomFile.create).not.toHaveBeenCalled();
  });
  it("対応していない形式は 422", async () => {
    const res = await startRoute.POST(jsonReq({ fileName: "sample.obj", fileSize: 10 }), roomCtx);
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toContain("GLB・USDZ・PLY・SPZ");
  });
  it("300MB を超えると 422", async () => {
    const res = await startRoute.POST(jsonReq({ fileName: "a.glb", fileSize: MAX_ROOM_MODEL_BYTES + 1 }), roomCtx);
    expect(res.status).toBe(422);
  });
  it("部屋が無ければ 404", async () => {
    db.propertyRoom.findFirst.mockResolvedValue(null);
    const res = await startRoute.POST(jsonReq({ fileName: "a.glb", fileSize: 10 }), roomCtx);
    expect(res.status).toBe(404);
  });
  it("1部屋 10個まで", async () => {
    db.propertyRoomFile.count.mockResolvedValue(10);
    const res = await startRoute.POST(jsonReq({ fileName: "a.glb", fileSize: 10 }), roomCtx);
    expect(res.status).toBe(422);
    expect(db.propertyRoomFile.create).not.toHaveBeenCalled();
  });
  it("物件の合計 3GB を超えるなら 422", async () => {
    db.propertyRoomFile.aggregate.mockResolvedValue({ _sum: { fileSize: MAX_PROPERTY_ROOM_BYTES - 5 } });
    const res = await startRoute.POST(jsonReq({ fileName: "a.glb", fileSize: 10 }), roomCtx);
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toContain("3.0GB");
    expect(db.propertyRoomFile.create).not.toHaveBeenCalled();
  });
  it("行ロックを取ってから、送っている途中の行を作る(置き場は物件と部屋の下)", async () => {
    const res = await startRoute.POST(jsonReq({ fileName: "LDK.glb", fileSize: CHUNK + 1 }), roomCtx);
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ id: F, chunkSize: CHUNK, chunkCount: 2 });
    expect(lockPropertyRecordForWrite).toHaveBeenCalled();
    const data = db.propertyRoomFile.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ kind: "model_upload", fileName: "LDK.glb", fileSize: CHUNK + 1, mimeType: "model/gltf-binary" });
    expect(data.storageKey).toMatch(new RegExp(`^property-rooms/${P}/${R}/\\d+-[0-9a-f-]+\\.glb$`));
  });
  it("1日たった送っている途中のもの(この物件の分)を掃除する", async () => {
    db.propertyRoomFile.findMany.mockResolvedValue([
      { id: "old", storageKey: "s.glb", thumbKey: null, kind: "model_upload", fileSize: CHUNK + 1 },
    ]);
    const res = await startRoute.POST(jsonReq({ fileName: "a.glb", fileSize: 10 }), roomCtx);
    expect(res.status).toBe(201);
    const where = db.propertyRoomFile.findMany.mock.calls[0][0].where;
    // 3D も動画も、送っている途中のまま1日たったものを掃除する(第3弾)
    expect(where).toMatchObject({ propertyId: P, kind: { in: ["model_upload", "video_upload", "video_finalizing"] } });
    expect(where.createdAt.lt).toBeInstanceOf(Date);
    expect(db.propertyRoomFile.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["old"] } } });
    expect(storage.delete.mock.calls.map((c) => c[0])).toEqual([chunkKey("s.glb", 0), chunkKey("s.glb", 1)]);
  });
});

describe("中身を送る(PUT chunks/[index])", () => {
  const upload = { id: F, storageKey: BASE, fileSize: CHUNK + 3, fileName: "LDK.glb" };
  beforeEach(() => {
    db.propertyRoomFile.findFirst.mockResolvedValue(upload);
  });

  it("大きさ(Content-Length)が決まった大きさと違えば、本文を読まずに 422", async () => {
    const { req, arrayBuffer } = chunkReq(Buffer.alloc(10), String(CHUNK + 1));
    const res = await chunkRoute.PUT(req, chunkCtx("0"));
    expect(res.status).toBe(422);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("Content-Length が無ければ 411", async () => {
    const { req, arrayBuffer } = chunkReq(Buffer.alloc(3), null);
    const res = await chunkRoute.PUT(req, chunkCtx("1"));
    expect(res.status).toBe(411);
    expect(arrayBuffer).not.toHaveBeenCalled();
  });
  it("範囲の外の番目は 422", async () => {
    const { req } = chunkReq(Buffer.alloc(3));
    expect((await chunkRoute.PUT(req, chunkCtx("2"))).status).toBe(422);
    expect((await chunkRoute.PUT(req, chunkCtx("-1"))).status).toBe(422);
    expect((await chunkRoute.PUT(req, chunkCtx("1e2"))).status).toBe(422);
  });
  it("0番目の先頭の印が形式と合わなければ 422(置かない)", async () => {
    const body = Buffer.alloc(CHUNK);
    body.write("<html>", 0, "latin1");
    const { req } = chunkReq(body);
    const res = await chunkRoute.PUT(req, chunkCtx("0"));
    expect(res.status).toBe(422);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("送っている途中でない(できあがった/無い)ものには送れない=404", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue(null);
    const { req } = chunkReq(Buffer.alloc(3));
    const res = await chunkRoute.PUT(req, chunkCtx("1"));
    expect(res.status).toBe(404);
    expect(db.propertyRoomFile.findFirst.mock.calls[0][0].where).toMatchObject({
      id: F,
      roomId: R,
      propertyId: P,
      kind: "model_upload",
    });
  });
  it("番目ごとの置き場に置く", async () => {
    const { req } = chunkReq(Buffer.from([1, 2, 3]));
    const res = await chunkRoute.PUT(req, chunkCtx("1"));
    expect(res.status).toBe(200);
    expect(storage.upload.mock.calls[0][1].key).toBe(chunkKey(BASE, 1));
    expect(storage.delete).not.toHaveBeenCalled();
  });
  it("置いている間に取り消されたら、置いたものを消して 404", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValueOnce(upload).mockResolvedValueOnce(null);
    const { req } = chunkReq(Buffer.from([1, 2, 3]));
    const res = await chunkRoute.PUT(req, chunkCtx("1"));
    expect(res.status).toBe(404);
    expect(storage.delete).toHaveBeenCalledWith(chunkKey(BASE, 1));
  });
  it("置いている間に「完了」になっても(行は残る)、置いたものは消さない", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValueOnce(upload).mockResolvedValueOnce({ id: F });
    const { req } = chunkReq(Buffer.from([1, 2, 3]));
    const res = await chunkRoute.PUT(req, chunkCtx("1"));
    expect(res.status).toBe(200);
    expect(storage.delete).not.toHaveBeenCalled();
  });
});

describe("送り終える(POST complete)", () => {
  beforeEach(() => {
    db.propertyRoomFile.findFirst.mockResolvedValue({ storageKey: BASE, fileSize: CHUNK + 3, fileName: "LDK.glb" });
  });
  it("届いていない部分があれば 409(できあがりにしない)", async () => {
    storage.read.mockResolvedValueOnce({ body: Buffer.alloc(CHUNK), contentType: "", size: CHUNK }).mockResolvedValueOnce(null);
    const res = await completeRoute.POST({} as never, fileCtx);
    expect(res.status).toBe(409);
    expect(db.propertyRoomFile.updateMany).not.toHaveBeenCalled();
  });
  it("大きさが違う部分があれば 409", async () => {
    storage.read
      .mockResolvedValueOnce({ body: Buffer.alloc(CHUNK), contentType: "", size: CHUNK })
      .mockResolvedValueOnce({ body: Buffer.alloc(2), contentType: "", size: 2 });
    const res = await completeRoute.POST({} as never, fileCtx);
    expect(res.status).toBe(409);
  });
  it("全部そろえば 3D にする・監査にファイル名を入れない", async () => {
    storage.read
      .mockResolvedValueOnce({ body: Buffer.alloc(CHUNK), contentType: "", size: CHUNK })
      .mockResolvedValueOnce({ body: Buffer.alloc(3), contentType: "", size: 3 });
    const res = await completeRoute.POST({} as never, fileCtx);
    expect(res.status).toBe(200);
    expect(storage.read.mock.calls.map((c) => c[0])).toEqual([chunkKey(BASE, 0), chunkKey(BASE, 1)]);
    expect(lockPropertyRecordForWrite).toHaveBeenCalled();
    expect(db.propertyRoomFile.updateMany).toHaveBeenCalledWith({
      where: { id: F, roomId: R, propertyId: P, kind: "model_upload" },
      data: { kind: "model" },
    });
    const audit = (writeAuditLog as Mock).mock.calls[0][0];
    expect(audit.action).toBe("room_model_upload");
    expect(JSON.stringify(audit)).not.toContain("LDK");
    expect(audit.detail).toMatchObject({ format: "glb", fileSize: CHUNK + 3 });
  });
  it("同時に取り消されていたら 404", async () => {
    storage.read
      .mockResolvedValueOnce({ body: Buffer.alloc(CHUNK), contentType: "", size: CHUNK })
      .mockResolvedValueOnce({ body: Buffer.alloc(3), contentType: "", size: 3 });
    db.propertyRoomFile.updateMany.mockResolvedValue({ count: 0 });
    const res = await completeRoute.POST({} as never, fileCtx);
    expect(res.status).toBe(404);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
});

describe("消す(DELETE models/[fileId])", () => {
  const delReq = (query = "") => ({ nextUrl: new URL(`http://x/api${query}`) }) as never;
  it("?upload=1 は送っている途中のものだけ探す(できあがった 3D は消さない)", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue(null);
    const res = await modelRoute.DELETE(delReq("?upload=1"), fileCtx);
    expect(res.status).toBe(404);
    expect(db.propertyRoomFile.findFirst.mock.calls[0][0].where.kind).toEqual({ in: ["model_upload"] });
    expect(db.propertyRoomFile.delete).not.toHaveBeenCalled();
  });
  it("行を消してから、分けて置いたもの全部を消す・監査", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue({ storageKey: BASE, thumbKey: null, kind: "model", fileSize: CHUNK + 3 });
    const res = await modelRoute.DELETE(delReq(), fileCtx);
    expect(res.status).toBe(200);
    expect(db.propertyRoomFile.delete).toHaveBeenCalledWith({ where: { id: F } });
    expect(storage.delete.mock.calls.map((c) => c[0])).toEqual([chunkKey(BASE, 0), chunkKey(BASE, 1)]);
    expect((writeAuditLog as Mock).mock.calls[0][0].action).toBe("room_model_delete");
  });
  it("送っている途中の取り消しは監査に残さない", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue({ storageKey: BASE, thumbKey: null, kind: "model_upload", fileSize: 3 });
    const res = await modelRoute.DELETE(delReq(), fileCtx);
    expect(res.status).toBe(200);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
  it("間取り図などほかの種類は消せない=404", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue(null);
    const res = await modelRoute.DELETE(delReq(), fileCtx);
    expect(res.status).toBe(404);
    expect(db.propertyRoomFile.findFirst.mock.calls[0][0].where.kind).toEqual({ in: ["model", "model_upload"] });
    expect(storage.delete).not.toHaveBeenCalled();
  });
});

describe("配る(GET files/[fileId])", () => {
  const size = CHUNK + 4;
  const chunk0 = Buffer.alloc(CHUNK, 7);
  const chunk1 = Buffer.from([1, 2, 3, 4]);
  beforeEach(() => {
    db.propertyRoomFile.findFirst.mockResolvedValue({
      storageKey: BASE,
      thumbKey: null,
      mimeType: "model/gltf-binary",
      fileName: "LDK.glb",
      kind: "model",
      fileSize: size,
    });
    storage.read.mockImplementation(async (key: string) => {
      if (key === chunkKey(BASE, 0)) return { body: chunk0, contentType: "", size: chunk0.length };
      if (key === chunkKey(BASE, 1)) return { body: chunk1, contentType: "", size: chunk1.length };
      return null;
    });
  });

  it("閲覧の権限が無ければ 403", async () => {
    (getUserPermissions as Mock).mockResolvedValue([]);
    const res = await fileRoute.GET(getReq(), fileCtx);
    expect(res.status).toBe(403);
  });
  it("送っている途中のものは開けない(404)", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue({
      storageKey: BASE,
      thumbKey: null,
      mimeType: "model/gltf-binary",
      fileName: "LDK.glb",
      kind: "model_upload",
      fileSize: size,
    });
    const res = await fileRoute.GET(getReq(), fileCtx);
    expect(res.status).toBe(404);
  });
  it("読めない書き方の Range は無視して全部(200)", async () => {
    const res = await fileRoute.GET(getReq("bytes=0-1,5-6"), fileCtx);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe(String(size));
  });
  it("全部をつなげて流す", async () => {
    const res = await fileRoute.GET(getReq(), fileCtx);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe(String(size));
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-type")).toBe("model/gltf-binary");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBe(size);
    expect(body.subarray(CHUNK)).toEqual(chunk1);
  });
  it("境目をまたぐ範囲は 206 で、その部分だけ", async () => {
    const res = await fileRoute.GET(getReq(`bytes=${CHUNK - 2}-${CHUNK + 1}`), fileCtx);
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes ${CHUNK - 2}-${CHUNK + 1}/${size}`);
    expect(res.headers.get("content-length")).toBe("4");
    expect([...Buffer.from(await res.arrayBuffer())]).toEqual([7, 7, 1, 2]);
  });
  it("範囲の外は 416", async () => {
    const res = await fileRoute.GET(getReq(`bytes=${size}-`), fileCtx);
    expect(res.status).toBe(416);
    expect(res.headers.get("content-range")).toBe(`bytes */${size}`);
  });
  it("ダウンロードのときだけ元の名前で保存させる", async () => {
    const res = await fileRoute.GET(getReq(undefined, "?download=1"), fileCtx);
    const cd = res.headers.get("content-disposition") ?? "";
    expect(cd.startsWith("attachment")).toBe(true);
    expect(cd).toContain("filename*=UTF-8''LDK.glb");
    const inline = await fileRoute.GET(getReq(), fileCtx);
    expect(inline.headers.get("content-disposition")).not.toContain("LDK");
  });
});
