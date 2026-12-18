import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

// 物件の「間取り・3D」タブの API(2026-12-18 発注者)。権限・入力の確かめ・面積の決め方・ファイルの後始末。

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
vi.mock("@/lib/rooms/pdf-read", () => ({ readFloorplanPdf: vi.fn() }));
const storage = vi.hoisted(() => ({ upload: vi.fn(), delete: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/storage", () => ({ getStorage: () => storage }));

const db = vi.hoisted(() => ({
  property: { findUnique: vi.fn() },
  propertyRoom: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    count: vi.fn(),
    aggregate: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
  propertyRoomFile: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    deleteMany: vi.fn(),
    aggregate: vi.fn(),
  },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ default: db }));

import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { readFloorplanPdf } from "@/lib/rooms/pdf-read";
import * as roomsRoute from "@/app/api/properties/[id]/rooms/route";
import * as roomRoute from "@/app/api/properties/[id]/rooms/[roomId]/route";
import * as reorderRoute from "@/app/api/properties/[id]/rooms/reorder/route";
import * as floorplanRoute from "@/app/api/properties/[id]/rooms/[roomId]/floorplan/route";
import * as pagesRoute from "@/app/api/properties/[id]/rooms/[roomId]/floorplan/pages/route";
import * as fileRoute from "@/app/api/properties/[id]/rooms/files/[fileId]/route";

const P = "0b6f6c1e-0000-4000-8000-000000000001";
const R = "0b6f6c1e-0000-4000-8000-000000000002";
const F = "0b6f6c1e-0000-4000-8000-000000000003";
const dec = (s: string) => ({ toFixed: () => s });

const READ = [{ resource: "property", action: "read" }];
const WRITE = [...READ, { resource: "property", action: "write" }];

function roomRow(over: Record<string, unknown> = {}) {
  return {
    id: R,
    name: "LDK",
    areaSqm: null,
    areaSource: null,
    sortOrder: 0,
    updatedAt: new Date("2026-12-18T00:00:00Z"),
    files: [],
    ...over,
  };
}

function jsonReq(body: unknown, method = "POST") {
  return new Request("http://x/api", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof roomsRoute.POST>[0];
}

function formReq(form: FormData, method = "PUT", lengthOverride?: string) {
  const req = new Request("http://x/api", { method, body: form });
  const headers = new Headers(req.headers);
  return {
    headers: { get: (n: string) => (n.toLowerCase() === "content-length" ? (lengthOverride ?? "1000") : headers.get(n)) },
    formData: () => req.formData(),
  } as unknown as Parameters<typeof floorplanRoute.PUT>[0];
}

const PDF_BYTES = Buffer.from("%PDF-1.4\n%sample\n");
function pngBytes(w = 800, h = 600): Buffer {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as Mock).mockResolvedValue({ id: "u1", role: "admin" });
  (getUserPermissions as Mock).mockResolvedValue(WRITE);
  (canAccessPropertyRecord as Mock).mockReturnValue(true);
  db.property.findUnique.mockResolvedValue({ id: P, createdBy: "u1", assignedTo: null });
  db.$transaction.mockImplementation(async (cb: (tx: typeof db) => unknown) => cb(db));
  db.propertyRoom.findUnique.mockResolvedValue(roomRow());
  db.propertyRoom.findFirst.mockResolvedValue({ id: R, areaSource: null });
  db.propertyRoomFile.findMany.mockResolvedValue([]);
  db.propertyRoomFile.aggregate.mockResolvedValue({ _sum: { fileSize: 0 } });
  storage.upload.mockImplementation(async (_b: Buffer, o: { key: string }) => ({ url: "", key: o.key }));
});

describe("一覧(GET)", () => {
  it("物件の閲覧の権限が無ければ 403", async () => {
    (getUserPermissions as Mock).mockResolvedValue([]);
    const res = await roomsRoute.GET({} as never, { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(403);
  });
  it("担当でない現地担当は 403", async () => {
    (canAccessPropertyRecord as Mock).mockReturnValue(false);
    const res = await roomsRoute.GET({} as never, { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(403);
  });
  it("形の違う物件 id は 404(DB に問い合わせない)", async () => {
    const res = await roomsRoute.GET({} as never, { params: Promise.resolve({ id: "abc" }) });
    expect(res.status).toBe(404);
    expect(db.property.findUnique).not.toHaveBeenCalled();
  });
  it("合計の面積・帖数と、面積の無い部屋の数", async () => {
    db.propertyRoom.findMany.mockResolvedValue([
      roomRow({ id: "a", areaSqm: dec("22.95"), areaSource: "pdf" }),
      roomRow({ id: "b", areaSqm: dec("12.48"), areaSource: "manual" }),
      roomRow({ id: "c" }),
    ]);
    const res = await roomsRoute.GET({} as never, { params: Promise.resolve({ id: P }) });
    const body = (await res.json()) as { data: { totalAreaSqm: string; totalTatami: string; roomsWithoutArea: number } };
    expect(body.data).toMatchObject({ totalAreaSqm: "35.43", totalTatami: "21.8", roomsWithoutArea: 1 });
  });
});

describe("部屋を足す・直す", () => {
  it("編集の権限が無ければ 403", async () => {
    (getUserPermissions as Mock).mockResolvedValue(READ);
    const res = await roomsRoute.POST(jsonReq({ name: "LDK" }), { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(403);
    expect(db.propertyRoom.create).not.toHaveBeenCalled();
  });
  it("部屋名に改行は入れられない", async () => {
    const res = await roomsRoute.POST(jsonReq({ name: "L\nDK" }), { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(422);
  });
  it("手で入れた面積は「手で入力」で保存・物件の行を先に押さえる", async () => {
    db.propertyRoom.count.mockResolvedValue(0);
    db.propertyRoom.aggregate.mockResolvedValue({ _max: { sortOrder: 2 } });
    db.propertyRoom.create.mockResolvedValue({ id: R });
    const res = await roomsRoute.POST(jsonReq({ name: " 洋室1 ", areaSqm: "12.48" }), { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(201);
    expect(lockPropertyRecordForWrite).toHaveBeenCalled();
    expect(db.propertyRoom.create.mock.calls[0][0].data).toMatchObject({
      name: "洋室1",
      areaSqm: "12.48",
      areaSource: "manual",
      sortOrder: 3,
    });
  });
  it("PDF から読み取った値に戻すときは、読み取った値の中から選ぶ", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue({ areaCandidates: [dec("22.95"), dec("12.00")] });
    const bad = await roomRoute.PATCH(jsonReq({ areaFromPdf: "30.00" }, "PATCH"), { params: Promise.resolve({ id: P, roomId: R }) });
    expect(bad.status).toBe(422);
    const ok = await roomRoute.PATCH(jsonReq({ areaFromPdf: "12" }, "PATCH"), { params: Promise.resolve({ id: P, roomId: R }) });
    expect(ok.status).toBe(200);
    expect(db.propertyRoom.update.mock.calls[0][0].data).toEqual({ areaSqm: "12.00", areaSource: "pdf" });
  });
  it("面積を空にすると「面積なし」", async () => {
    await roomRoute.PATCH(jsonReq({ areaSqm: null }, "PATCH"), { params: Promise.resolve({ id: P, roomId: R }) });
    expect(db.propertyRoom.update.mock.calls[0][0].data).toEqual({ areaSqm: null, areaSource: null });
  });
  it("ほかの物件の部屋は 404", async () => {
    db.propertyRoom.findFirst.mockResolvedValue(null);
    const res = await roomRoute.PATCH(jsonReq({ name: "x" }, "PATCH"), { params: Promise.resolve({ id: P, roomId: R }) });
    expect(res.status).toBe(404);
    expect(db.propertyRoom.update).not.toHaveBeenCalled();
  });
  it("部屋を消すと、その部屋のファイルも置き場から消す", async () => {
    db.propertyRoomFile.findMany.mockResolvedValue([
      { storageKey: "property-rooms/p/r/a.pdf", thumbKey: null },
      { storageKey: "property-rooms/p/r/b.png", thumbKey: "property-rooms/p/r/b.jpg" },
    ]);
    const res = await roomRoute.DELETE({} as never, { params: Promise.resolve({ id: P, roomId: R }) });
    expect(res.status).toBe(200);
    expect(db.propertyRoom.delete).toHaveBeenCalledWith({ where: { id: R } });
    expect(storage.delete.mock.calls.map((c) => c[0])).toEqual([
      "property-rooms/p/r/a.pdf",
      "property-rooms/p/r/b.png",
      "property-rooms/p/r/b.jpg",
    ]);
  });
});

describe("並び順", () => {
  it("部屋が増えた・減ったあとの並び順は 409", async () => {
    db.propertyRoom.findMany.mockResolvedValue([{ id: R }, { id: F }]);
    const res = await reorderRoute.PUT(jsonReq({ roomIds: [R] }, "PUT"), { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(409);
    expect(db.propertyRoom.update).not.toHaveBeenCalled();
  });
  it("大文字小文字だけが違う同じ部屋を2回入れても通さない", async () => {
    db.propertyRoom.findMany.mockResolvedValue([{ id: R }, { id: F }]);
    const res = await reorderRoute.PUT(jsonReq({ roomIds: [R, R.toUpperCase()] }, "PUT"), { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(422);
  });
  it("全部そろっていれば上から 0,1,…", async () => {
    db.propertyRoom.findMany.mockResolvedValueOnce([{ id: R }, { id: F }]).mockResolvedValue([]);
    const res = await reorderRoute.PUT(jsonReq({ roomIds: [F, R] }, "PUT"), { params: Promise.resolve({ id: P }) });
    expect(res.status).toBe(200);
    expect(db.propertyRoom.update.mock.calls.map((c) => [c[0].where.id, c[0].data.sortOrder])).toEqual([
      [F, 0],
      [R, 1],
    ]);
  });
});

describe("間取り図の PDF(PUT)", () => {
  const put = (form: FormData, len?: string) =>
    floorplanRoute.PUT(formReq(form, "PUT", len), { params: Promise.resolve({ id: P, roomId: R }) });
  const pdfForm = (bytes: Buffer = PDF_BYTES, name = "LDK.pdf") => {
    const f = new FormData();
    f.append("file", new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
    return f;
  };

  it("大きすぎる送信は本文を読む前に 413", async () => {
    const res = await put(pdfForm(), String(60 * 1024 * 1024));
    expect(res.status).toBe(413);
    expect(readFloorplanPdf).not.toHaveBeenCalled();
  });
  it("PDF でないファイルは 422(保存しない)", async () => {
    const res = await put(pdfForm(Buffer.from("PK\u0003\u0004zip"), "x.zip"));
    expect(res.status).toBe(422);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("読めない PDF は 422(保存しない)", async () => {
    (readFloorplanPdf as Mock).mockRejectedValue(new Error("x"));
    const res = await put(pdfForm());
    expect(res.status).toBe(422);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("ページが多すぎる PDF は 422", async () => {
    (readFloorplanPdf as Mock).mockResolvedValue({ text: "", pageCount: 31 });
    expect((await put(pdfForm())).status).toBe(422);
  });
  it("読み取った面積のいちばん大きい値を部屋の面積に(手で入力でないとき)・前の間取り図は消す", async () => {
    (readFloorplanPdf as Mock).mockResolvedValue({ text: "LDK 22.95 m2 収納 1.20 m2", pageCount: 2 });
    db.propertyRoomFile.findMany.mockResolvedValue([{ id: "old", storageKey: "property-rooms/old.pdf", thumbKey: null }]);
    const res = await put(pdfForm());
    expect(res.status).toBe(201);
    const created = db.propertyRoomFile.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ kind: "floorplan_pdf", pageCount: 2, areaCandidates: ["22.95", "1.20"], fileName: "LDK.pdf" });
    expect(created.storageKey).toMatch(new RegExp(`^property-rooms/${P}/${R}/\\d+-[0-9a-f-]+\\.pdf$`));
    expect(db.propertyRoom.update.mock.calls[0][0].data).toEqual({ areaSqm: "22.95", areaSource: "pdf" });
    expect(db.propertyRoomFile.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["old"] } } });
    expect(storage.delete).toHaveBeenCalledWith("property-rooms/old.pdf");
  });
  it("手で入れた面積は PDF を入れても変えない", async () => {
    (readFloorplanPdf as Mock).mockResolvedValue({ text: "22.95 m2", pageCount: 1 });
    db.propertyRoom.findFirst.mockResolvedValue({ id: R, areaSource: "manual" });
    await put(pdfForm());
    expect(db.propertyRoom.update.mock.calls[0][0].data).not.toHaveProperty("areaSqm");
  });
  it("面積を読み取れなければ、PDF から読んだ面積は空に", async () => {
    (readFloorplanPdf as Mock).mockResolvedValue({ text: "PanoRoom", pageCount: 1 });
    db.propertyRoom.findFirst.mockResolvedValue({ id: R, areaSource: "pdf" });
    await put(pdfForm());
    expect(db.propertyRoom.update.mock.calls[0][0].data).toEqual({ areaSqm: null, areaSource: null });
  });
  it("物件の部屋のファイルの合計(3D と合わせて)3GB を超えるなら 422・入れた PDF は置き場から消す(@codex #853)", async () => {
    (readFloorplanPdf as Mock).mockResolvedValue({ text: "", pageCount: 1 });
    db.propertyRoomFile.aggregate.mockResolvedValue({ _sum: { fileSize: 3 * 1024 * 1024 * 1024 - 5 } });
    const res = await put(pdfForm());
    expect(res.status).toBe(422);
    expect(db.propertyRoomFile.create).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledWith(storage.upload.mock.calls[0][1].key);
  });
  it("合計は、差し替えで消える今の間取り図を数えない", async () => {
    (readFloorplanPdf as Mock).mockResolvedValue({ text: "", pageCount: 1 });
    db.propertyRoomFile.findMany.mockResolvedValue([
      { id: "old", storageKey: "property-rooms/old.pdf", thumbKey: null, kind: "floorplan_pdf", fileSize: 9 },
    ]);
    const res = await put(pdfForm());
    expect(res.status).toBe(201);
    expect(db.propertyRoomFile.aggregate.mock.calls[0][0].where).toEqual({ propertyId: P, id: { notIn: ["old"] } });
  });
  it("保存の途中で部屋が消されていたら、入れた PDF を置き場から消す", async () => {
    (readFloorplanPdf as Mock).mockResolvedValue({ text: "", pageCount: 1 });
    db.propertyRoom.findFirst.mockResolvedValueOnce({ id: R }).mockResolvedValueOnce(null);
    const res = await put(pdfForm());
    expect(res.status).toBe(404);
    const storedKey = storage.upload.mock.calls[0][1].key;
    expect(storage.delete).toHaveBeenCalledWith(storedKey);
  });
});

describe("ページの画像(POST)", () => {
  const post = (form: FormData) =>
    pagesRoute.POST(formReq(form, "POST"), { params: Promise.resolve({ id: P, roomId: R }) });
  const pageForm = (over: { image?: Buffer; pageNo?: string; floorplanId?: string } = {}) => {
    const f = new FormData();
    f.append("floorplanId", over.floorplanId ?? F);
    f.append("pageNo", over.pageNo ?? "1");
    f.append("image", new File([new Uint8Array(over.image ?? pngBytes())], "p.png", { type: "image/png" }));
    return f;
  };

  it("PNG でない画像は 422", async () => {
    const res = await post(pageForm({ image: Buffer.from("GIF89a....................") }));
    expect(res.status).toBe(422);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("大きすぎる辺の画像は 422", async () => {
    expect((await post(pageForm({ image: pngBytes(5000, 100) }))).status).toBe(422);
  });
  it("差し替え・削除のあとに届いたページは 404(保存しない)", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue(null);
    const res = await post(pageForm());
    expect(res.status).toBe(404);
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("PDF のページ数を超える番号は 422", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue({ pageCount: 1 });
    expect((await post(pageForm({ pageNo: "2" }))).status).toBe(422);
  });
  it("同じページが2回届いたら 409・後の画像は置き場から消す", async () => {
    db.propertyRoomFile.findFirst
      .mockResolvedValueOnce({ pageCount: 2 })
      .mockResolvedValueOnce({ id: F })
      .mockResolvedValueOnce({ id: "dup" });
    const res = await post(pageForm());
    expect(res.status).toBe(409);
    expect(storage.delete).toHaveBeenCalledWith(storage.upload.mock.calls[0][1].key);
  });
  it("物件の部屋のファイルの合計 3GB を超えるなら 422・置いた画像は消す(@codex #853)", async () => {
    db.propertyRoomFile.findFirst
      .mockResolvedValueOnce({ pageCount: 2 })
      .mockResolvedValueOnce({ id: F })
      .mockResolvedValueOnce(null);
    db.propertyRoomFile.aggregate.mockResolvedValue({ _sum: { fileSize: 3 * 1024 * 1024 * 1024 } });
    const res = await post(pageForm());
    expect(res.status).toBe(422);
    expect(db.propertyRoomFile.create).not.toHaveBeenCalled();
    expect(storage.delete).toHaveBeenCalledWith(storage.upload.mock.calls[0][1].key);
  });
  it("幅・高さは送られた画像から読む", async () => {
    db.propertyRoomFile.findFirst
      .mockResolvedValueOnce({ pageCount: 2 })
      .mockResolvedValueOnce({ id: F })
      .mockResolvedValueOnce(null);
    db.propertyRoomFile.create.mockResolvedValue({ id: "pg", pageNo: 1, width: 800, height: 600, thumbKey: null });
    const res = await post(pageForm());
    expect(res.status).toBe(201);
    expect(db.propertyRoomFile.create.mock.calls[0][0].data).toMatchObject({
      kind: "floorplan_page",
      parentId: F,
      pageNo: 1,
      width: 800,
      height: 600,
      mimeType: "image/png",
    });
  });
});

describe("部屋のファイルを開く(GET)", () => {
  const get = (q = "") =>
    fileRoute.GET({ nextUrl: new URL(`http://x/api${q}`) } as never, { params: Promise.resolve({ id: P, fileId: F }) });

  it("ほかの物件のファイルは 404(物件で絞って引く)", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue(null);
    const res = await get();
    expect(res.status).toBe(404);
    expect(db.propertyRoomFile.findFirst.mock.calls[0][0].where).toEqual({ id: F, propertyId: P });
  });
  it("閲覧の権限が無ければ 403", async () => {
    (getUserPermissions as Mock).mockResolvedValue([]);
    expect((await get()).status).toBe(403);
  });
  it("サムネイル・ダウンロード", async () => {
    db.propertyRoomFile.findFirst.mockResolvedValue({
      storageKey: "property-rooms/a.png",
      thumbKey: "property-rooms/a.jpg",
      mimeType: "image/png",
      fileName: "page-1.png",
    });
    storage.read.mockResolvedValue({ body: Buffer.from("x"), contentType: "", size: 1 });
    const thumb = await get("?thumb=1");
    expect(storage.read).toHaveBeenLastCalledWith("property-rooms/a.jpg");
    expect(thumb.headers.get("content-type")).toBe("image/jpeg");
    expect(thumb.headers.get("cache-control")).toBe("private, max-age=300");
    const dl = await get("?download=1");
    expect(storage.read).toHaveBeenLastCalledWith("property-rooms/a.png");
    expect(dl.headers.get("content-disposition")).toMatch(/^attachment;/);
  });
});

describe("物件を消すと、部屋のファイルも置き場から消す(2026-12-18)", () => {
  it("collectRoomFileKeys は元のファイルとサムネイルの両方を拾う", async () => {
    const { collectRoomFileKeys } = await import("@/lib/rooms/server");
    const tx = {
      propertyRoomFile: {
        findMany: vi.fn().mockResolvedValue([
          { storageKey: "property-rooms/p/r/a.pdf", thumbKey: null },
          { storageKey: "property-rooms/p/r/b.png", thumbKey: "property-rooms/p/r/b.jpg" },
        ]),
      },
    };
    expect(await collectRoomFileKeys(tx, [P])).toEqual([
      "property-rooms/p/r/a.pdf",
      "property-rooms/p/r/b.png",
      "property-rooms/p/r/b.jpg",
    ]);
    expect(await collectRoomFileKeys(tx, [])).toEqual([]);
  });
  it.each(["src/app/api/properties/[id]/route.ts", "src/app/api/import/jobs/[jobId]/rollback/route.ts"])(
    "%s: 物件の行を消す前に拾い、transaction のあとで消す",
    async (file) => {
      const { readFileSync } = await import("node:fs");
      const src = readFileSync(file, "utf8");
      const collect = src.indexOf("collectRoomFileKeys(tx");
      const del = src.indexOf("tx.property.delete(");
      expect(collect).toBeGreaterThan(-1);
      expect(collect).toBeLessThan(del);
      expect(src.indexOf("deleteStorageKeysBestEffort(roomFileKeys")).toBeGreaterThan(del);
    },
  );
});
