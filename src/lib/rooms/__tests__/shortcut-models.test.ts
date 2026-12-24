import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

// iPhone のショートカットから 3D を送る(2026-12-25 発注者)。
// 部屋の一覧(GET /api/shortcut/rooms)・3D を受け取る(POST /api/shortcut/models)・別の部屋へ移す(PATCH)。
// ⚠DB と置き場は、メモリの中の小さな写しで代える(取引は失敗したら元に戻す)=「ゴミが残らない」を確かめるため。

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
    Response.json(
      { error: { message: e?.status ? e.message : "サーバーエラーが発生しました", code: e?.code ?? "INTERNAL_ERROR" } },
      { status: e?.status ?? 500 },
    ),
  ),
}));
vi.mock("@/lib/permissions", () => ({
  hasPermission: (perms: { resource: string; action: string }[], r: string, a: string) =>
    perms.some((p) => p.resource === r && p.action === a),
}));
vi.mock("@/lib/property-access", () => ({ canAccessPropertyRecord: vi.fn(() => true) }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRecordForWrite: vi.fn() }));
vi.mock("@/lib/mail/mail-config", () => ({ MAIL_CONFIG_ID: "singleton" }));

/** テスト用のトークン(本物ではない)。これ以外は 401。 */
const GOOD = "pmt_test-token-value";
const USER = { id: "0b6f6c1e-0000-4000-8000-0000000000aa", email: "a@example.com", name: "甲", role: "office_staff" };
vi.mock("@/lib/api-token/server", async () => {
  const { ApiError } = await import("@/lib/api-helpers");
  return {
    resolveApiTokenSession: vi.fn(async (headers: Headers) => {
      if (headers.get("authorization") !== `Bearer ${GOOD}`) {
        throw new ApiError(401, "トークンが正しくないか、無効になっています", "UNAUTHORIZED");
      }
      return USER;
    }),
  };
});

/** メモリの中の DB と置き場。 */
const world = vi.hoisted(() => {
  const state = {
    rooms: new Map<string, Record<string, unknown>>(),
    files: new Map<string, Record<string, unknown>>(),
    store: new Map<string, Buffer>(),
    seq: 0,
  };
  const matches = (row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean =>
    Object.entries(where).every(([k, cond]) => {
      if (k === "files") return ![...state.files.values()].some((f) => f.roomId === row.id); // { none: {} }
      const v = row[k];
      if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
        const c = cond as { in?: unknown[]; notIn?: unknown[]; lt?: Date };
        if (c.in) return c.in.includes(v);
        if (c.notIn) return !c.notIn.includes(v);
        if (c.lt) return (v as Date) < c.lt;
        return true;
      }
      return v === cond;
    });
  const table = (map: Map<string, Record<string, unknown>>) => ({
    findMany: async ({ where }: { where?: Record<string, unknown> } = {}) =>
      [...map.values()].filter((r) => matches(r, where)).sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0)),
    findFirst: async ({ where }: { where?: Record<string, unknown> } = {}) =>
      [...map.values()].find((r) => matches(r, where)) ?? null,
    count: async ({ where }: { where?: Record<string, unknown> } = {}) => [...map.values()].filter((r) => matches(r, where)).length,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const id = (data.id as string | undefined) ?? `0b6f6c1e-0000-4000-8000-${String(++state.seq).padStart(12, "0")}`;
      const row = { thumbKey: null, sortOrder: 0, createdAt: new Date(), updatedAt: new Date(0), ...data, id };
      map.set(id, row);
      return row;
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = map.get(where.id);
      if (!row) throw new Error("P2025");
      Object.assign(row, data);
      return row;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hit = [...map.values()].filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      const hit = [...map.values()].filter((r) => matches(r, where));
      hit.forEach((r) => map.delete(r.id as string));
      return { count: hit.length };
    },
  });
  const rooms = table(state.rooms);
  const files = table(state.files);
  const db = {
    property: { findUnique: vi.fn() },
    mailConfig: { findUnique: vi.fn() },
    propertyRoom: {
      ...rooms,
      findUnique: async ({ where }: { where: { id: string } }) => {
        const room = state.rooms.get(where.id);
        if (!room) return null;
        return { ...room, areaSqm: null, areaSource: null, files: [...state.files.values()].filter((f) => f.roomId === room.id) };
      },
      aggregate: async ({ where }: { where: Record<string, unknown> }) => {
        const orders = [...state.rooms.values()].filter((r) => matches(r, where)).map((r) => Number(r.sortOrder));
        return { _max: { sortOrder: orders.length > 0 ? Math.max(...orders) : null } };
      },
    },
    propertyRoomFile: {
      ...files,
      aggregate: async ({ where }: { where: Record<string, unknown> }) => ({
        _sum: { fileSize: [...state.files.values()].filter((f) => matches(f, where)).reduce((n, f) => n + Number(f.fileSize), 0) },
      }),
    },
    /** 取引: 失敗したら、部屋と行を始める前に戻す。 */
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const snap = { rooms: new Map([...state.rooms].map(([k, v]) => [k, { ...v }])), files: new Map([...state.files].map(([k, v]) => [k, { ...v }])) };
      try {
        return await fn(db);
      } catch (e) {
        state.rooms.clear();
        snap.rooms.forEach((v, k) => state.rooms.set(k, v));
        state.files.clear();
        snap.files.forEach((v, k) => state.files.set(k, v));
        throw e;
      }
    },
  };
  const storage = {
    upload: vi.fn(async (buf: Buffer, o: { key: string }) => {
      state.store.set(o.key, Buffer.from(buf));
      return { key: o.key };
    }),
    delete: vi.fn(async (key: string) => {
      state.store.delete(key);
    }),
    read: vi.fn(async (key: string) => {
      const body = state.store.get(key);
      return body ? { body, contentType: "", size: body.length } : null;
    }),
  };
  return { state, db, storage };
});
vi.mock("@/lib/storage", () => ({ getStorage: () => world.storage }));
vi.mock("@/lib/prisma", () => ({ default: world.db }));

import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import * as fileRoute from "@/app/api/properties/[id]/rooms/files/[fileId]/route";
import * as modelRoute from "@/app/api/properties/[id]/rooms/[roomId]/models/[fileId]/route";
import * as models from "@/app/api/shortcut/models/route";
import * as roomsRoute from "@/app/api/shortcut/rooms/route";
import { MAX_MODELS_PER_ROOM, MAX_PROPERTY_ROOM_BYTES, MAX_ROOM_MODEL_BYTES, ROOM_UPLOAD_CHUNK_BYTES as CHUNK } from "../constants";
import { chunkKey, toRoomDto } from "../server";
import { SHORTCUT_NEW_ROOM, SHORTCUT_NEW_ROOM_LABEL } from "../shortcut";
import { decideModelFile, declaredModelSize, parseShortcutRoomTarget } from "../shortcut-model";

const { state, storage, db } = world;
const P = "0b6f6c1e-0000-4000-8000-000000000001";
const P2 = "0b6f6c1e-0000-4000-8000-000000000009";
const R1 = "0b6f6c1e-0000-4000-8000-0000000000b1";
const R2 = "0b6f6c1e-0000-4000-8000-0000000000b2";
const OTHER = "0b6f6c1e-0000-4000-8000-0000000000c1";
const READ = [{ resource: "property", action: "read" }];
const WRITE = [...READ, { resource: "property", action: "write" }];
const MB = 1024 * 1024;

/** GLB の先頭("glTF")で始まる、決まった中身のバイト列。 */
function glb(size: number): Buffer {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i += 4096) buf[i] = (i / 4096) % 251;
  buf.write("glTF", 0, "latin1");
  buf[4] = 2;
  return buf;
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** 本文を、半端な大きさ(1MB+7)ずつ流す。failAt=そこまで流したら切れる。 */
function streamOf(data: Buffer, opts: { failAt?: number; piece?: number } = {}) {
  const piece = opts.piece ?? MB + 7;
  let offset = 0;
  const touched = { read: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (opts.failAt !== undefined && offset >= opts.failAt) {
        controller.error(new Error("aborted"));
        return;
      }
      if (offset >= data.length) {
        controller.close();
        return;
      }
      const end = Math.min(data.length, offset + piece, opts.failAt ?? Infinity);
      controller.enqueue(new Uint8Array(data.subarray(offset, end)));
      offset = end;
    },
  });
  // 本文に触ったか=読み手を取ったか(流れは作った時点で1回先読みされるので、pull では測れない)。
  const body = {
    getReader: () => {
      touched.read = true;
      return stream.getReader();
    },
  };
  return { stream: body, touched };
}

type PostOpts = {
  token?: string | null;
  length?: string | null;
  propertyId?: string;
  roomId?: string | null;
  roomName?: string;
  fileName?: string | null;
  failAt?: number;
};
function post(data: Buffer, opts: PostOpts = {}) {
  const headers = new Headers();
  const token = opts.token === undefined ? GOOD : opts.token;
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  const length = opts.length === undefined ? String(data.length) : opts.length;
  if (length !== null) headers.set("content-length", length);
  const nextUrl = new URL("http://x/api/shortcut/models");
  nextUrl.searchParams.set("propertyId", opts.propertyId ?? P);
  if (opts.roomId !== null) nextUrl.searchParams.set("roomId", opts.roomId ?? R1);
  if (opts.roomName !== undefined) nextUrl.searchParams.set("roomName", opts.roomName);
  if (opts.fileName !== null) nextUrl.searchParams.set("fileName", opts.fileName ?? "LDK.glb");
  const { stream, touched } = streamOf(data, { failAt: opts.failAt });
  return { req: { headers, nextUrl, body: stream } as unknown as Parameters<typeof models.POST>[0], touched };
}

function roomsReq(propertyId: string | null = P, token: string | null = GOOD) {
  const headers = new Headers();
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  const nextUrl = new URL("http://x/api/shortcut/rooms");
  if (propertyId !== null) nextUrl.searchParams.set("propertyId", propertyId);
  return { headers, nextUrl } as unknown as Parameters<typeof roomsRoute.GET>[0];
}

function addRoom(id: string, name: string, sortOrder: number, propertyId = P) {
  state.rooms.set(id, { id, propertyId, name, sortOrder, updatedAt: new Date(0), createdAt: new Date(0) });
}
function addModel(id: string, roomId: string, fileSize = 100, kind = "model", propertyId = P) {
  state.files.set(id, {
    id, roomId, propertyId, kind, storageKey: `property-rooms/${propertyId}/${roomId}/${id}.glb`, thumbKey: null,
    fileName: `${id}.glb`, fileSize, mimeType: "model/gltf-binary", sortOrder: 0, pageNo: null, createdAt: new Date(), width: null, height: null,
  });
}
const filesOf = (roomId: string) => [...state.files.values()].filter((f) => f.roomId === roomId);
const auditActions = () => vi.mocked(writeAuditLog).mock.calls.map((c) => c[0].action);
/** 何も残っていない(行・置いたもの・新しい部屋)。 */
function expectNoLeftovers(roomCount = 3) {
  expect(state.files.size).toBe(0);
  expect(state.store.size).toBe(0);
  expect(state.rooms.size).toBe(roomCount);
  expect(auditActions()).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.rooms.clear();
  state.files.clear();
  state.store.clear();
  state.seq = 100;
  addRoom(R1, "LDK", 0);
  addRoom(R2, "洋室", 1);
  addRoom(OTHER, "別の物件の部屋", 0, P2);
  vi.mocked(getUserPermissions).mockResolvedValue(WRITE as never);
  vi.mocked(getApiSession).mockResolvedValue(USER as never);
  vi.mocked(canAccessPropertyRecord).mockReturnValue(true);
  db.property.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === P || where.id === P2 ? { id: where.id, createdBy: null, assignedTo: null } : null,
  );
  db.mailConfig.findUnique.mockResolvedValue({ appBaseUrl: "https://app.example.test/" });
});

describe("POST /api/shortcut/models(3D を送る)", () => {
  it("★10MB を超える GLB(20MB)が最後まで保存され、8MB ずつ置かれ、画面と同じ道で開ける", async () => {
    const data = glb(20 * MB + 123);
    const res = await models.POST(post(data).req);
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = await res.json();
    // 一番上に message と url(ショートカットが読む)
    expect(json.message).toBe("「LDK」に 3D(GLB・20.0MB)を登録しました");
    expect(json.url).toBe(`https://app.example.test/properties/${P}?tab=rooms`);
    expect(json.data).toMatchObject({ propertyId: P, roomId: R1, roomName: "LDK", createdRoom: false, format: "glb", fileSize: data.length });

    // 行は完成(model)で、画面から入れたときと同じ形
    const [row] = filesOf(R1);
    expect(row).toMatchObject({ kind: "model", fileName: "LDK.glb", fileSize: data.length, mimeType: "model/gltf-binary", createdById: USER.id });
    expect(json.data.fileId).toBe(row.id);
    // 8MB・8MB・残り の3つ
    const key = row.storageKey as string;
    expect([...state.store.keys()].sort()).toEqual([chunkKey(key, 0), chunkKey(key, 1), chunkKey(key, 2)]);
    expect(state.store.get(chunkKey(key, 0))!.length).toBe(CHUNK);
    expect(state.store.get(chunkKey(key, 1))!.length).toBe(CHUNK);
    expect(state.store.get(chunkKey(key, 2))!.length).toBe(data.length - 2 * CHUNK);
    // 一度にメモリへ載せない: 置く1回は 8MB まで
    for (const call of storage.upload.mock.calls) expect((call[0] as Buffer).length).toBeLessThanOrEqual(CHUNK);

    // 画面の道(部屋の一覧の形・ファイルを配る道)でそのまま出る
    const dto = toRoomDto((await db.propertyRoom.findUnique({ where: { id: R1 } })) as never);
    expect(dto.models).toEqual([expect.objectContaining({ id: row.id, format: "glb", fileName: "LDK.glb", fileSize: data.length })]);
    const served = await fileRoute.GET(
      { nextUrl: new URL("http://x/api"), headers: { get: () => null } } as never,
      { params: Promise.resolve({ id: P, fileId: row.id as string }) },
    );
    expect(served.status).toBe(200);
    expect(sha(Buffer.from(await served.arrayBuffer()))).toBe(sha(data));

    // 監査: 番号・形式・大きさ・ショートカットから。ファイル名・部屋名は残さない
    expect(vi.mocked(writeAuditLog).mock.calls.map((c) => c[0])).toEqual([
      {
        userId: USER.id,
        action: "room_model_upload",
        targetTable: "property_rooms",
        targetId: R1,
        detail: { propertyId: P, fileId: row.id, format: "glb", fileSize: data.length, viaApiToken: true },
      },
    ]);
  });

  it("新しい部屋(roomId=new)は、roomName で部屋を作って入れる(並びは最後)", async () => {
    const data = glb(3000);
    const res = await models.POST(post(data, { roomId: SHORTCUT_NEW_ROOM, roomName: " 寝室 " }).req);
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.message).toBe("新しい部屋「寝室」を足して、3D(GLB・3KB)を登録しました");
    const room = state.rooms.get(json.data.roomId)!;
    expect(room).toMatchObject({ propertyId: P, name: "寝室", sortOrder: 2, createdById: USER.id });
    expect(filesOf(json.data.roomId)).toHaveLength(1);
    expect(json.data.createdRoom).toBe(true);
    expect(auditActions()).toEqual(["room_create", "room_model_upload"]);
    expect(vi.mocked(writeAuditLog).mock.calls[0][0].detail).toEqual({ propertyId: P, hasArea: false, viaApiToken: true });
    expect(JSON.stringify(vi.mocked(writeAuditLog).mock.calls)).not.toContain("寝室");
  });

  it("ファイル名に拡張子が無い・名前が無い → 中身の先頭から形式を決めて、拡張子を足す", async () => {
    expect((await models.POST(post(glb(2000), { fileName: "Scan 12.25" }).req)).status).toBe(201);
    expect((await models.POST(post(glb(2000), { fileName: null }).req)).status).toBe(201);
    const ply = Buffer.concat([Buffer.from("ply\nformat binary_little_endian 1.0\n", "latin1"), Buffer.alloc(500)]);
    expect((await models.POST(post(ply, { fileName: "room" }).req)).status).toBe(201);
    expect(filesOf(R1).map((f) => f.fileName)).toEqual(["Scan 12.25.glb", "3D.glb", "room.ply"]);
    expect(filesOf(R1).map((f) => f.mimeType)).toEqual(["model/gltf-binary", "model/gltf-binary", "application/octet-stream"]);
  });

  it("トークンが無い・違う → 401(本文を読まない・何も作らない)", async () => {
    for (const token of [null, "pmt_wrong"]) {
      const { req, touched } = post(glb(2000), { token });
      const res = await models.POST(req);
      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.message).toBe("トークンが正しくないか、無効になっています");
      expect(json.url).toBe("");
      expect(touched.read).toBe(false);
    }
    expectNoLeftovers();
    expect(getUserPermissions).not.toHaveBeenCalled();
  });

  it("編集の権限が無い・担当外・無い物件 → 本文を読まずに断る", async () => {
    vi.mocked(getUserPermissions).mockResolvedValue(READ as never);
    let r = post(glb(2000));
    expect((await models.POST(r.req)).status).toBe(403);
    expect(r.touched.read).toBe(false);
    vi.mocked(getUserPermissions).mockResolvedValue(WRITE as never);
    vi.mocked(canAccessPropertyRecord).mockReturnValue(false);
    r = post(glb(2000));
    expect((await models.POST(r.req)).status).toBe(403);
    expect(r.touched.read).toBe(false);
    vi.mocked(canAccessPropertyRecord).mockReturnValue(true);
    r = post(glb(2000), { propertyId: "0b6f6c1e-0000-4000-8000-00000000dead" });
    expect((await models.POST(r.req)).status).toBe(404);
    r = post(glb(2000), { propertyId: "" });
    const res = await models.POST(r.req);
    expect(res.status).toBe(422);
    expect((await res.json()).message).toContain("物件が選ばれていません");
    expectNoLeftovers();
  });

  it("別の物件の部屋・無い部屋・部屋の指定なし → 入れない", async () => {
    const other = post(glb(2000), { roomId: OTHER });
    expect((await models.POST(other.req)).status).toBe(404);
    // 別の物件の部屋は、本文を読む前に断る
    expect(other.touched.read).toBe(false);
    expect((await models.POST(post(glb(2000), { roomId: "0b6f6c1e-0000-4000-8000-00000000dead" }).req)).status).toBe(404);
    expect((await models.POST(post(glb(2000), { roomId: "abc" }).req)).status).toBe(404);
    const none = post(glb(2000), { roomId: null });
    expect((await models.POST(none.req)).status).toBe(422);
    expect(none.touched.read).toBe(false);
    // 新しい部屋なのに名前が無い・長すぎる
    const noName = post(glb(2000), { roomId: SHORTCUT_NEW_ROOM });
    expect((await models.POST(noName.req)).status).toBe(422);
    expect(noName.touched.read).toBe(false);
    expect((await models.POST(post(glb(2000), { roomId: SHORTCUT_NEW_ROOM, roomName: "あ".repeat(41) }).req)).status).toBe(422);
    expectNoLeftovers();
  });

  it("対応していない形式 → 422(何も置かない・新しい部屋も作らない)", async () => {
    const zip = Buffer.concat([Buffer.from("PK\u0003\u0004", "latin1"), Buffer.alloc(500)]);
    const cases: Array<[Buffer, string | null]> = [
      [Buffer.from("v 0 0 0\nv 1 0 0\n"), "room.obj"], // OBJ
      [zip, "room.zip"], // zip に固めたもの(中身の先頭は USDZ と同じでも入れない)
      [zip, "room.glb"], // 拡張子と中身が合わない
      [Buffer.from("%PDF-1.7 ..."), "plan.pdf"],
      [Buffer.from("just some text, long enough"), null], // 名前なし・中身からも決められない
      [Buffer.from("just some text, long enough"), "scan"],
    ];
    for (const [data, fileName] of cases) {
      const res = await models.POST(post(data, { fileName, roomId: SHORTCUT_NEW_ROOM, roomName: "寝室" }).req);
      expect(res.status, String(fileName)).toBe(422);
      const json = await res.json();
      expect(json.message).toMatch(/形式/);
      expect(json.url).toBe("");
    }
    expectNoLeftovers();
  });

  it("大きさ: Content-Length が無い=411・300MB 超=413・空=422(どれも本文を読まない)", async () => {
    for (const [length, status] of [[null, 411], ["abc", 411], [String(MAX_ROOM_MODEL_BYTES + 1), 413], ["0", 422]] as const) {
      const { req, touched } = post(glb(2000), { length });
      const res = await models.POST(req);
      expect(res.status, String(length)).toBe(status);
      expect((await res.json()).message).not.toBe("");
      expect(touched.read).toBe(false);
    }
    // 大きさの確認は、権限・物件より先
    expect(getUserPermissions).not.toHaveBeenCalled();
    expectNoLeftovers();
  });

  it("1部屋 10個・物件の合計 3GB を超えるなら 422(新しい部屋も残さない)", async () => {
    for (let i = 0; i < MAX_MODELS_PER_ROOM; i++) addModel(`m${i}`, R1);
    let res = await models.POST(post(glb(2000)).req);
    expect(res.status).toBe(422);
    expect((await res.json()).message).toBe("3D は 1部屋 10個までです");
    expect(state.files.size).toBe(MAX_MODELS_PER_ROOM);

    state.files.clear();
    addModel("big", R2, MAX_PROPERTY_ROOM_BYTES - 1000);
    res = await models.POST(post(glb(2000), { roomId: SHORTCUT_NEW_ROOM, roomName: "寝室" }).req);
    expect(res.status).toBe(422);
    expect((await res.json()).message).toContain("合計");
    expect(state.files.size).toBe(1);
    expect(state.rooms.size).toBe(3);
    expect(state.store.size).toBe(0);
    expect(auditActions()).toEqual([]);
  });

  it("★途中で切れた(20MB のうち 9MB で切断)→ 400・置いた分も行も新しい部屋も残らない", async () => {
    const data = glb(20 * MB);
    for (const opts of [{}, { roomId: SHORTCUT_NEW_ROOM, roomName: "寝室" }] as PostOpts[]) {
      const res = await models.POST(post(data, { ...opts, failAt: 9 * MB }).req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.message).toContain("途中で切れました");
      expect(json.url).toBe("");
      // 1つ目(8MB)は置いたあとで消している
      expect(storage.upload).toHaveBeenCalled();
      expectNoLeftovers();
    }
  });

  it("申告した大きさより短い・長い本文 → 断って片付ける", async () => {
    const data = glb(9 * MB);
    let res = await models.POST(post(data, { length: String(10 * MB) }).req);
    expect(res.status).toBe(400);
    expectNoLeftovers();
    res = await models.POST(post(data, { length: String(9 * MB - 5) }).req);
    expect(res.status).toBe(422);
    expect((await res.json()).message).toContain("大きさが合いません");
    expectNoLeftovers();
    // 先頭の1つ分にも届かない
    res = await models.POST(post(glb(1000), { length: "5000" }).req);
    expect(res.status).toBe(400);
    expectNoLeftovers();
  });

  it("置き場が途中で失敗 → 500・片付ける(中の理由は返さない)", async () => {
    storage.upload.mockImplementationOnce(storage.upload.getMockImplementation()!).mockRejectedValueOnce(new Error("disk /var/secret full"));
    const res = await models.POST(post(glb(20 * MB), { roomId: SHORTCUT_NEW_ROOM, roomName: "寝室" }).req);
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json.message).not.toContain("secret");
    expect(json.url).toBe("");
    expectNoLeftovers();
  });

  it("送っている間に、新しい部屋へほかの人が何か入れていたら、部屋は残す(行と置いた分だけ消す)", async () => {
    const real = storage.upload.getMockImplementation()!;
    storage.upload.mockImplementationOnce(async (buf: Buffer, o: { key: string }) => {
      const newRoom = [...state.rooms.values()].find((r) => r.name === "寝室")!;
      addModel("someone-else", newRoom.id as string);
      return real(buf, o);
    });
    const res = await models.POST(post(glb(20 * MB), { roomId: SHORTCUT_NEW_ROOM, roomName: "寝室", failAt: 9 * MB }).req);
    expect(res.status).toBe(400);
    expect(state.rooms.size).toBe(4);
    expect([...state.files.keys()]).toEqual(["someone-else"]);
    expect(state.store.size).toBe(0);
  });

  it("送っている間に、新しい部屋の名前・面積をほかの人が直していたら、部屋は残す(@codex #917 P2)", async () => {
    const real = storage.upload.getMockImplementation()!;
    storage.upload.mockImplementationOnce(async (buf: Buffer, o: { key: string }) => {
      const newRoom = [...state.rooms.values()].find((r) => r.name === "寝室")!;
      // 画面からの PATCH(部屋名を直す)= 行の更新日時が変わる。ファイルの行は増えない。
      await db.propertyRoom.update({ where: { id: newRoom.id as string }, data: { name: "主寝室", updatedAt: new Date() } });
      return real(buf, o);
    });
    const res = await models.POST(post(glb(20 * MB), { roomId: SHORTCUT_NEW_ROOM, roomName: "寝室", failAt: 9 * MB }).req);
    expect(res.status).toBe(400);
    expect([...state.rooms.values()].map((r) => r.name)).toContain("主寝室");
    expect(state.rooms.size).toBe(4);
    // 送りかけの行と置いた分は消える
    expect(state.files.size).toBe(0);
    expect(state.store.size).toBe(0);
  });

  it("送っている間に部屋が消されていたら 404・置いた分を片付ける", async () => {
    const real = storage.upload.getMockImplementation()!;
    storage.upload.mockImplementationOnce(async (buf: Buffer, o: { key: string }) => {
      state.files.clear(); // 部屋ごと消された(行も消える)
      state.rooms.delete(R1);
      return real(buf, o);
    });
    const res = await models.POST(post(glb(3000)).req);
    expect(res.status).toBe(404);
    expect(state.files.size).toBe(0);
    expect(state.store.size).toBe(0);
    expect(auditActions()).toEqual([]);
  });
});

describe("POST /api/shortcut/models: 送っている間に物件が消された(@codex #917 P2)", () => {
  it("物件ごと消されても、あとから置いた分を残さない", async () => {
    const real = storage.upload.getMockImplementation()!;
    // 1つ目を置いたところで物件が消される(行・部屋は物件と一緒に消え、それまでの分は物件の削除が消す)。
    storage.upload.mockImplementationOnce(async (buf: Buffer, o: { key: string }) => {
      state.files.clear();
      state.rooms.clear();
      vi.mocked(lockPropertyRecordForWrite).mockRejectedValue(Object.assign(new Error("物件が見つかりません"), { status: 404 }));
      return real(buf, o);
    });
    const res = await models.POST(post(glb(20 * MB)).req);
    expect(res.status).toBe(404);
    // 2つ目・3つ目もいったん置かれたが、片付けで全部消えている
    expect(storage.upload).toHaveBeenCalledTimes(3);
    expect(state.store.size).toBe(0);
    expect(auditActions()).toEqual([]);
    vi.mocked(lockPropertyRecordForWrite).mockReset();
  });

  it("片付けの取引が失敗して行が残っているときは、置いた分を消さない(1日後の掃除に任せる)", async () => {
    const real = storage.upload.getMockImplementation()!;
    storage.upload.mockImplementationOnce(async (buf: Buffer, o: { key: string }) => {
      vi.mocked(lockPropertyRecordForWrite).mockRejectedValue(new Error("db down"));
      return real(buf, o);
    });
    const res = await models.POST(post(glb(20 * MB), { failAt: 9 * MB }).req);
    expect(res.status).toBe(400);
    expect(filesOf(R1).map((f) => f.kind)).toEqual(["model_upload"]);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(state.store.size).toBe(1);
    vi.mocked(lockPropertyRecordForWrite).mockReset();
  });
});

describe("3D を送る: 純関数", () => {
  it("declaredModelSize", () => {
    const h = (v: string | null) => ({ get: () => v });
    expect(declaredModelSize(h("12345"))).toBe(12345);
    expect(declaredModelSize(h(String(MAX_ROOM_MODEL_BYTES)))).toBe(MAX_ROOM_MODEL_BYTES);
    expect(() => declaredModelSize(h(null))).toThrow(/Content-Length/);
    expect(() => declaredModelSize(h("-1"))).toThrow(/Content-Length/);
    expect(() => declaredModelSize(h("99999999999999999999999"))).toThrow(/大きすぎ/);
  });

  it("parseShortcutRoomTarget", () => {
    expect(parseShortcutRoomTarget(R1, null)).toEqual({ kind: "existing", roomId: R1 });
    expect(parseShortcutRoomTarget(R1, "無視される")).toEqual({ kind: "existing", roomId: R1 });
    expect(parseShortcutRoomTarget("new", " LDK ")).toEqual({ kind: "new", roomName: "LDK" });
    expect(() => parseShortcutRoomTarget("new", "  ")).toThrow(/名前/);
    expect(() => parseShortcutRoomTarget("new", "a\nb")).toThrow(/改行/);
    expect(() => parseShortcutRoomTarget("", "LDK")).toThrow(/部屋が選ばれていません/);
    expect(() => parseShortcutRoomTarget(null, null)).toThrow(/部屋が選ばれていません/);
  });

  it("decideModelFile: 拡張子と中身の両方で確かめる・無ければ中身から", () => {
    const head = (s: string) => Buffer.from(s, "latin1");
    expect(decideModelFile("a/b/LDK.GLB", head("glTF...."))).toEqual({ format: "glb", fileName: "LDK.GLB" });
    expect(decideModelFile("room.usdz", head("PK\u0003\u0004"))).toEqual({ format: "usdz", fileName: "room.usdz" });
    expect(decideModelFile("room", head("PK\u0003\u0004"))).toEqual({ format: "usdz", fileName: "room.usdz" });
    expect(decideModelFile("", head("ply\r\nformat"))).toEqual({ format: "ply", fileName: "3D.ply" });
    expect(decideModelFile(null, Buffer.from([0x1f, 0x8b, 8, 0]))).toEqual({ format: "spz", fileName: "3D.spz" });
    expect(decideModelFile("x".repeat(200), head("glTF")).fileName.endsWith(".glb")).toBe(true);
    expect([...decideModelFile("x".repeat(200), head("glTF")).fileName].length).toBeLessThanOrEqual(120);
    expect(() => decideModelFile("room.glb", head("PK\u0003\u0004"))).toThrow(/中身が形式と合いません/);
    expect(() => decideModelFile("room.gltf", head("glTF"))).toThrow(/入れられない形式/);
    expect(() => decideModelFile("room", head("hello"))).toThrow(/入れられない形式/);
  });
});

describe("GET /api/shortcut/rooms(部屋の一覧)", () => {
  it("部屋名 → 部屋の番号の辞書。同じ名前は (2)。最後に「新しい部屋を足す」", async () => {
    addRoom("0b6f6c1e-0000-4000-8000-0000000000b3", "LDK", 2);
    addRoom("0b6f6c1e-0000-4000-8000-0000000000b4", "", 3);
    const res = await roomsRoute.GET(roomsReq());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const json = await res.json();
    expect(Object.entries(json.menu)).toEqual([
      ["LDK", R1],
      ["洋室", R2],
      ["LDK (2)", "0b6f6c1e-0000-4000-8000-0000000000b3"],
      ["名前なしの部屋", "0b6f6c1e-0000-4000-8000-0000000000b4"],
      [SHORTCUT_NEW_ROOM_LABEL, SHORTCUT_NEW_ROOM],
    ]);
    expect(json.data).toHaveLength(4);
    expect(json.url).toBe(`https://app.example.test/properties/${P}?tab=rooms`);
    // 別の物件の部屋は出ない
    expect(JSON.stringify(json)).not.toContain(OTHER);
  });

  it("部屋が1つも無くても「新しい部屋を足す」は出る", async () => {
    state.rooms.clear();
    const json = await (await roomsRoute.GET(roomsReq())).json();
    expect(json.menu).toEqual({ [SHORTCUT_NEW_ROOM_LABEL]: SHORTCUT_NEW_ROOM });
  });

  it("失敗のときも menu を返す(理由の文の1行・値は空)", async () => {
    let res = await roomsRoute.GET(roomsReq(P, "pmt_wrong"));
    expect(res.status).toBe(401);
    let json = await res.json();
    expect(json.menu).toEqual({ "トークンが正しくないか、無効になっています": "" });
    expect(json.message).toBe("トークンが正しくないか、無効になっています");

    vi.mocked(getUserPermissions).mockResolvedValue(READ as never);
    res = await roomsRoute.GET(roomsReq());
    expect(res.status).toBe(403);
    expect(Object.values((await res.json()).menu)).toEqual([""]);
    vi.mocked(getUserPermissions).mockResolvedValue(WRITE as never);

    res = await roomsRoute.GET(roomsReq(""));
    expect(res.status).toBe(422);
    json = await res.json();
    expect(Object.keys(json.menu)[0]).toContain("物件が選ばれていません");
    expect((await roomsRoute.GET(roomsReq(null))).status).toBe(422);
    expect((await roomsRoute.GET(roomsReq("0b6f6c1e-0000-4000-8000-00000000dead"))).status).toBe(404);
  });
});

describe("PATCH models/[fileId](3D を別の部屋へ移す)", () => {
  const patch = (body: unknown, fileId = "m1", roomId = R1) =>
    modelRoute.PATCH(
      new Request("http://x/api", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) as never,
      { params: Promise.resolve({ id: P, roomId, fileId }) },
    );
  const M1 = "0b6f6c1e-0000-4000-8000-0000000000d1";

  beforeEach(() => addModel(M1, R1));

  it("同じ物件の別の部屋へ移す(行の部屋だけ変える・ファイルは動かさない)", async () => {
    const before = { ...state.files.get(M1)! };
    const res = await patch({ roomId: R2 }, M1);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.id).toBe(R1);
    expect(json.data.models).toEqual([]);
    expect(state.files.get(M1)).toMatchObject({ roomId: R2, storageKey: before.storageKey, kind: "model", propertyId: P });
    expect(storage.upload).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect((state.rooms.get(R1)!.updatedAt as Date).getTime()).toBeGreaterThan(0);
    expect((state.rooms.get(R2)!.updatedAt as Date).getTime()).toBeGreaterThan(0);
    expect(vi.mocked(writeAuditLog).mock.calls.map((c) => c[0])).toEqual([
      {
        userId: USER.id,
        action: "room_model_move",
        targetTable: "property_rooms",
        targetId: R2,
        detail: { propertyId: P, fileId: M1, fromRoomId: R1, toRoomId: R2 },
      },
    ]);
  });

  it("別の物件の部屋・無い部屋・同じ部屋・形のおかしい本文 → 移さない", async () => {
    expect((await patch({ roomId: OTHER }, M1)).status).toBe(404);
    expect((await patch({ roomId: "0b6f6c1e-0000-4000-8000-00000000dead" }, M1)).status).toBe(404);
    expect((await patch({ roomId: R1 }, M1)).status).toBe(422);
    expect((await patch({}, M1)).status).toBe(422);
    expect((await patch({ roomId: R2, extra: 1 }, M1)).status).toBe(422);
    expect(state.files.get(M1)!.roomId).toBe(R1);
    expect(auditActions()).toEqual([]);
  });

  it("移し先が 10個でいっぱい → 422", async () => {
    for (let i = 0; i < MAX_MODELS_PER_ROOM; i++) addModel(`t${i}`, R2);
    const res = await patch({ roomId: R2 }, M1);
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toContain("いっぱい");
    expect(state.files.get(M1)!.roomId).toBe(R1);
  });

  it("送っている途中のもの・間取り図・ほかの部屋の 3D は移せない(404)", async () => {
    const UP = "0b6f6c1e-0000-4000-8000-0000000000d2";
    const PDF = "0b6f6c1e-0000-4000-8000-0000000000d3";
    addModel(UP, R1, 100, "model_upload");
    addModel(PDF, R1, 100, "floorplan_pdf");
    expect((await patch({ roomId: R2 }, UP)).status).toBe(404);
    expect((await patch({ roomId: R2 }, PDF)).status).toBe(404);
    // 部屋の番号が合わない(その 3D は R1 にある)
    expect((await patch({ roomId: R1 }, M1, R2)).status).toBe(404);
    expect(filesOf(R2)).toEqual([]);
  });

  it("編集の権限が無ければ 403", async () => {
    vi.mocked(getUserPermissions).mockResolvedValue(READ as never);
    expect((await patch({ roomId: R2 }, M1)).status).toBe(403);
    expect(state.files.get(M1)!.roomId).toBe(R1);
  });
});
