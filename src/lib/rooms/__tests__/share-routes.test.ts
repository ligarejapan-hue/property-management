/**
 * 「間取り・3D」の公開リンク(第4弾)の入口(社内・公開)のテスト。
 * 写真は合成バイト列だけ(実画像・実座標・実個人情報なし)。住所も架空。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { storage, writeAuditLog, session, reqHeaders } = vi.hoisted(() => ({
  storage: { upload: vi.fn(), delete: vi.fn(), read: vi.fn(), getUrl: vi.fn(), keyFromUrl: vi.fn() },
  writeAuditLog: vi.fn(),
  session: { current: { id: "00000000-0000-4000-8000-000000000001", role: "admin" }, perms: [] as { resource: string; action: string }[] },
  reqHeaders: { current: new Headers() },
}));
vi.mock("@/lib/storage", () => ({ getStorage: () => storage }));
vi.mock("@/lib/audit", () => ({ writeAuditLog }));
vi.mock("@/lib/deals/branding-store", () => ({ loadDealLogo: vi.fn(async () => null) }));
vi.mock("@/lib/sale-dm-letter/config-store", () => ({ loadSaleDmPublicPageConfig: vi.fn(async () => ({ trackingBaseUrl: "https://pub.example" })) }));
vi.mock("next/headers", () => ({ headers: async () => reqHeaders.current }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/components/rooms-public/room-share-page", () => ({
  default: (props: unknown) => ({ kind: "page", props }),
  RoomShareMessage: (props: unknown) => ({ kind: "message", props }),
}));
vi.mock("@/lib/api-helpers", () => {
  class ApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError,
    getApiSession: vi.fn(async () => session.current),
    getUserPermissions: vi.fn(async () => session.perms),
    parseJsonBody: async (req: Request) => {
      const t = await req.text();
      return t ? JSON.parse(t) : {};
    },
    handleApiError: (e: unknown) => {
      if (e instanceof ApiError) return Response.json({ error: { message: e.message, code: e.code } }, { status: e.status });
      return Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
    },
  };
});
vi.mock("@/lib/permissions", () => ({
  hasPermission: (perms: { resource: string; action: string }[], resource: string, action: string) =>
    perms.some((p) => p.resource === resource && p.action === action),
}));
vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    property: { findUnique: vi.fn() },
    propertyRoom: { findMany: vi.fn(async () => []) },
    propertyRoomFile: { findFirst: vi.fn() },
    propertyRoomShare: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(async () => ({ id: "s" })) },
    companyProfile: { findUnique: vi.fn(async () => null) },
    $queryRaw: vi.fn(async () => [{ id: "locked" }]),
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

import prismaMock from "@/lib/prisma";
import { GET as fileGET } from "@/app/rooms/[token]/f/[fileId]/route";
import { GET as thumbGET } from "@/app/rooms/[token]/t/[fileId]/route";
import RoomSharePublicPage from "@/app/rooms/[token]/page";
import RoomSharePageMock from "@/components/rooms-public/room-share-page";
import { DELETE as shareDELETE, GET as shareGET, PATCH as sharePATCH, POST as sharePOST } from "@/app/api/properties/[id]/rooms/share/route";
import { buildPhotoShareToken } from "@/lib/photo-share/token";
import { GPS_MARK, jpegWithGps } from "@/lib/photo-share/__tests__/fixtures";
import { buildRoomShareToken, roomShareKey, verifyRoomShareToken } from "../share-token";
import { loadPublicRoomsView, toPublicRoom } from "../share-store";
import { chunkKey, toRoomDto } from "../server";
import { ROOM_FILE_KIND } from "../constants";

type Fn = ReturnType<typeof vi.fn>;
const pm = prismaMock as never as {
  $queryRaw: Fn;
  property: { findUnique: Fn };
  propertyRoom: { findMany: Fn };
  propertyRoomFile: { findFirst: Fn };
  propertyRoomShare: { findUnique: Fn; create: Fn; update: Fn };
};

const SECRET = "r".repeat(40);
const PUBLIC_ID = "B".repeat(22);
const TOKEN = buildRoomShareToken(PUBLIC_ID, Buffer.from(SECRET));
const PROPERTY_ID = "11111111-1111-4111-8111-111111111111";
const SHARE_ID = "33333333-3333-4333-8333-333333333333";
const FILE_ID = "44444444-4444-4444-8444-444444444444";
const ADDRESS = "東京都テスト区テスト町二丁目3番4号 テストハイツ101";

const openShare = (extra: Record<string, unknown> = {}) => ({
  id: SHARE_ID, propertyId: PROPERTY_ID, addressMode: "town", revokedAt: null, property: { isArchived: false }, ...extra,
});
const propertyRow = { id: PROPERTY_ID, createdBy: "x", assignedTo: null, isArchived: false, buildingName: "テストハイツ", roomNo: "101", address: ADDRESS };
const staffRow = (extra: Record<string, unknown> = {}) => ({
  publicId: PUBLIC_ID, addressMode: "town", revokedAt: null, viewCount: 3, updatedAt: new Date("2026-12-19T00:00:00Z"),
  createdBy: { name: "担当A" }, property: { isArchived: false }, ...extra,
});

let ipSeq = 0;
const nextIp = () => `10.8.${Math.floor(++ipSeq / 200)}.${ipSeq % 200}`;
const req = (headers: Record<string, string> = {}) => new Request("http://x/rooms", { headers: { "x-real-ip": nextIp(), ...headers } });
const fctx = (fileId = FILE_ID, token = TOKEN) => ({ params: Promise.resolve({ token, fileId }) });
const pctx = { params: Promise.resolve({ id: PROPERTY_ID }) };
const json = (method: string, body?: unknown) =>
  new Request("http://x/api", { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } });
const bodyOf = async (res: Response) => Buffer.from(await res.arrayBuffer());

const ORIGINAL = process.env.PROPERTY_ROOM_SHARE_SECRET;
afterAll(() => {
  if (ORIGINAL === undefined) delete process.env.PROPERTY_ROOM_SHARE_SECRET;
  else process.env.PROPERTY_ROOM_SHARE_SECRET = ORIGINAL;
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PROPERTY_ROOM_SHARE_SECRET = SECRET;
  session.current = { id: "00000000-0000-4000-8000-000000000001", role: "admin" };
  session.perms = [{ resource: "property", action: "read" }, { resource: "property", action: "write" }];
  pm.$queryRaw.mockResolvedValue([{ id: "locked" }]);
  pm.property.findUnique.mockResolvedValue(propertyRow);
  pm.propertyRoom.findMany.mockResolvedValue([]);
  pm.propertyRoomShare.findUnique.mockResolvedValue(openShare());
  reqHeaders.current = new Headers({ "x-real-ip": nextIp() });
});

describe("トークン", () => {
  it("正しい署名だけ通す・写真の共有リンクのトークンは通さない・鍵が無ければ作らない", () => {
    const key = Buffer.from(SECRET);
    expect(verifyRoomShareToken(TOKEN, key)).toBe(PUBLIC_ID);
    expect(verifyRoomShareToken(`${PUBLIC_ID}.${"x".repeat(43)}`, key)).toBeNull();
    // 同じ鍵でも、写真の共有リンク用に作ったトークンは使えない(署名の頭の印が違う)。
    expect(verifyRoomShareToken(buildPhotoShareToken(PUBLIC_ID, key), key)).toBeNull();
    expect(roomShareKey("")).toBeNull();
    expect(roomShareKey("short")).toBeNull();
    expect(roomShareKey(SECRET)).not.toBeNull();
  });
});

describe("公開のファイル /rooms/<トークン>/f|t/<ID>", () => {
  const photoFile = (extra: Record<string, unknown> = {}) => ({
    kind: ROOM_FILE_KIND.photo, storageKey: "property-rooms/p/r/1.jpg", thumbKey: "property-rooms/p/r/1.jpg.thumb.jpg",
    mimeType: "image/jpeg", fileName: "IMG_0001 本当の名前.jpg", fileSize: 1000, ...extra,
  });

  it("写真は位置情報を外して出す・元の名前は出さない・no-referrer・保存しない", async () => {
    pm.propertyRoomFile.findFirst.mockResolvedValue(photoFile());
    const dirty = jpegWithGps();
    expect(dirty.includes(Buffer.from(GPS_MARK, "latin1"))).toBe(true);
    storage.read.mockResolvedValue({ body: dirty });
    const res = await fileGET(req(), fctx());
    expect(res.status).toBe(200);
    const out = await bodyOf(res);
    expect(out.includes(Buffer.from(GPS_MARK, "latin1"))).toBe(false);
    expect(res.headers.get("content-disposition")).toBe('inline; filename="room-file.jpg"');
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(storage.read).toHaveBeenCalledWith("property-rooms/p/r/1.jpg");
    // その物件のファイルだけ・出してよい種類だけを探す(元の PDF・送っている途中の動画は入らない)。
    const where = pm.propertyRoomFile.findFirst.mock.calls[0][0].where;
    expect(where.propertyId).toBe(PROPERTY_ID);
    expect(where.kind.in).toEqual(expect.arrayContaining([ROOM_FILE_KIND.photo, ROOM_FILE_KIND.floorplanPage, ROOM_FILE_KIND.video, ROOM_FILE_KIND.model]));
    expect(where.kind.in).not.toContain(ROOM_FILE_KIND.floorplanPdf);
    expect(where.kind.in).not.toContain(ROOM_FILE_KIND.videoUpload);
    expect(where.kind.in).not.toContain(ROOM_FILE_KIND.videoFinalizing);
  });

  it("小さな画像はサムネイルから(これも記録を外す)", async () => {
    pm.propertyRoomFile.findFirst.mockResolvedValue(photoFile());
    storage.read.mockResolvedValue({ body: jpegWithGps() });
    const res = await thumbGET(req(), fctx());
    expect(res.status).toBe(200);
    expect(storage.read).toHaveBeenCalledWith("property-rooms/p/r/1.jpg.thumb.jpg");
    expect((await bodyOf(res)).includes(Buffer.from(GPS_MARK, "latin1"))).toBe(false);
  });

  it("記録を外せない画像は出さない(元のまま出す道は無い)", async () => {
    pm.propertyRoomFile.findFirst.mockResolvedValue(photoFile());
    storage.read.mockResolvedValue({ body: Buffer.from("not an image") });
    expect((await fileGET(req(), fctx())).status).toBe(404);
  });

  it("鍵が無い・署名が違う・止めた・アーカイブした物件は、どれも 404(DB を見る前に落とすものもある)", async () => {
    delete process.env.PROPERTY_ROOM_SHARE_SECRET;
    expect((await fileGET(req(), fctx())).status).toBe(404);
    process.env.PROPERTY_ROOM_SHARE_SECRET = SECRET;

    expect((await fileGET(req(), fctx(FILE_ID, `${PUBLIC_ID}.${"x".repeat(43)}`))).status).toBe(404);
    expect(pm.propertyRoomShare.findUnique).not.toHaveBeenCalled();

    pm.propertyRoomShare.findUnique.mockResolvedValueOnce(openShare({ revokedAt: new Date() }));
    expect((await fileGET(req(), fctx())).status).toBe(404);
    pm.propertyRoomShare.findUnique.mockResolvedValueOnce(openShare({ property: { isArchived: true } }));
    expect((await fileGET(req(), fctx())).status).toBe(404);
    pm.propertyRoomShare.findUnique.mockResolvedValueOnce(null);
    expect((await fileGET(req(), fctx())).status).toBe(404);
    expect(pm.propertyRoomFile.findFirst).not.toHaveBeenCalled();
  });

  it("形の違う ID・USDZ・ほかの物件のファイルは 404", async () => {
    expect((await fileGET(req(), fctx("not-a-uuid"))).status).toBe(404);
    expect(pm.propertyRoomFile.findFirst).not.toHaveBeenCalled();
    pm.propertyRoomFile.findFirst.mockResolvedValueOnce({ ...photoFile(), kind: ROOM_FILE_KIND.model, fileName: "scan.usdz", mimeType: "model/vnd.usdz+zip" });
    expect((await fileGET(req(), fctx())).status).toBe(404);
    pm.propertyRoomFile.findFirst.mockResolvedValueOnce(null);
    expect((await fileGET(req(), fctx())).status).toBe(404);
  });

  it("動画は Range に答えて少しずつ流す・小さな画像は無い", async () => {
    const size = 20;
    pm.propertyRoomFile.findFirst.mockResolvedValue({ kind: ROOM_FILE_KIND.video, storageKey: "property-rooms/p/r/v.mp4", thumbKey: null, mimeType: "video/mp4", fileName: "撮影.mp4", fileSize: size });
    storage.read.mockImplementation(async (key: string) => (key === chunkKey("property-rooms/p/r/v.mp4", 0) ? { body: Buffer.from("abcdefghijklmnopqrst") } : null));
    const res = await fileGET(req({ range: "bytes=5-9" }), fctx());
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 5-9/${size}`);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect((await bodyOf(res)).toString()).toBe("fghij");
    expect((await fileGET(req({ range: "bytes=99-" }), fctx())).status).toBe(416);
    expect((await thumbGET(req(), fctx())).status).toBe(404);
  });

  it("GLB の 3D は流して出す", async () => {
    pm.propertyRoomFile.findFirst.mockResolvedValue({ kind: ROOM_FILE_KIND.model, storageKey: "property-rooms/p/r/m.glb", thumbKey: null, mimeType: "model/gltf-binary", fileName: "部屋.glb", fileSize: 4 });
    storage.read.mockResolvedValue({ body: Buffer.from("glTF") });
    const res = await fileGET(req(), fctx());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe('inline; filename="room-file.glb"');
    expect((await bodyOf(res)).toString()).toBe("glTF");
  });
});

describe("公開ページの中身", () => {
  const fileRow = (extra: Record<string, unknown>) => ({
    id: FILE_ID, kind: ROOM_FILE_KIND.photo, mimeType: "image/jpeg", sortOrder: 0, fileName: "秘密の名前.jpg", fileSize: 10,
    pageCount: null, pageNo: null, parentId: null, width: null, height: null, thumbKey: "t", areaCandidates: [], createdAt: new Date(), ...extra,
  });
  const roomRow = {
    id: "55555555-5555-4555-8555-555555555555", name: "リビング", areaSqm: { toFixed: () => "22.95" }, areaSource: "pdf", sortOrder: 0, updatedAt: new Date(),
    files: [
      fileRow({ id: "66666666-6666-4666-8666-666666666661", kind: ROOM_FILE_KIND.floorplanPdf, mimeType: "application/pdf", fileName: "元の間取り.pdf", pageCount: 1 }),
      fileRow({ id: "66666666-6666-4666-8666-666666666662", kind: ROOM_FILE_KIND.floorplanPage, mimeType: "image/png", parentId: "66666666-6666-4666-8666-666666666661", pageNo: 1, width: 100, height: 80 }),
      fileRow({ id: "66666666-6666-4666-8666-666666666663", kind: ROOM_FILE_KIND.model, mimeType: "model/gltf-binary", fileName: "a.glb" }),
      fileRow({ id: "66666666-6666-4666-8666-666666666664", kind: ROOM_FILE_KIND.model, mimeType: "model/vnd.usdz+zip", fileName: "a.usdz" }),
      fileRow({ id: "66666666-6666-4666-8666-666666666665", kind: ROOM_FILE_KIND.photo }),
      fileRow({ id: "66666666-6666-4666-8666-666666666666", kind: ROOM_FILE_KIND.video, mimeType: "video/mp4", thumbKey: null }),
    ],
  };

  it("ファイル名・PDF・USDZ を落とし、面積と帖を付ける", () => {
    const pub = toPublicRoom(toRoomDto(roomRow));
    expect(JSON.stringify(pub)).not.toContain("名前");
    expect(JSON.stringify(pub)).not.toContain("元の間取り");
    expect(pub.areaSqm).toBe("22.95");
    expect(pub.tatami).toBe("14.1");
    expect(pub.pages.map((p) => p.id)).toEqual(["66666666-6666-4666-8666-666666666662"]);
    expect(pub.models).toEqual([{ id: "66666666-6666-4666-8666-666666666663", format: "glb" }]);
    expect(pub.media.map((m) => m.kind)).toEqual(["photo", "video"]);
  });

  it("住所は町名まで(番地・建物名を出さない)・出さない設定なら物件を読まない", async () => {
    pm.propertyRoom.findMany.mockResolvedValue([roomRow]);
    const town = await loadPublicRoomsView({ id: SHARE_ID, propertyId: PROPERTY_ID, addressMode: "town" });
    expect(town.location).toBe("東京都テスト区テスト町二丁目");
    expect(JSON.stringify(town)).not.toContain("3番");
    expect(JSON.stringify(town)).not.toContain("テストハイツ");
    expect(pm.property.findUnique.mock.calls[0][0].select).toEqual({ address: true });

    pm.property.findUnique.mockClear();
    const none = await loadPublicRoomsView({ id: SHARE_ID, propertyId: PROPERTY_ID, addressMode: "none" });
    expect(none.location).toBeNull();
    expect(pm.property.findUnique).not.toHaveBeenCalled();
    expect(none.totalAreaSqm).toBe("22.95");
  });

  it("ページ: 使えるリンクなら中身を渡して開いた回数を数える・使えないなら 404", async () => {
    const page = (await RoomSharePublicPage({ params: Promise.resolve({ token: TOKEN }) })) as unknown as { type: unknown; props: { view: { rooms: unknown[] } } };
    expect(page.type).toBe(RoomSharePageMock);
    expect(page.props.view.rooms).toEqual([]);
    expect(pm.propertyRoomShare.update).toHaveBeenCalledWith({ where: { id: SHARE_ID }, data: { viewCount: { increment: 1 } } });

    pm.propertyRoomShare.findUnique.mockResolvedValueOnce(openShare({ revokedAt: new Date() }));
    await expect(RoomSharePublicPage({ params: Promise.resolve({ token: TOKEN }) })).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("社内の API /api/properties/<物件>/rooms/share", () => {
  it("閲覧だけの人には URL を返さない", async () => {
    session.perms = [{ resource: "property", action: "read" }];
    pm.propertyRoomShare.findUnique.mockResolvedValue(staffRow());
    const res = await shareGET(json("GET"), pctx);
    const body = (await res.json()).data;
    expect(body.canManage).toBe(false);
    expect(body.share.url).toBeNull();
    expect(body.share.state).toBe("active");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("編集できる人には使えるリンクの URL を返す(止めたリンクは返さない)", async () => {
    pm.propertyRoomShare.findUnique.mockResolvedValue(staffRow());
    const body = (await (await shareGET(json("GET"), pctx)).json()).data;
    expect(body.share.url).toBe(`https://pub.example/rooms/${TOKEN}`);
    pm.propertyRoomShare.findUnique.mockResolvedValue(staffRow({ revokedAt: new Date() }));
    const stopped = (await (await shareGET(json("GET"), pctx)).json()).data;
    expect(stopped.share.state).toBe("stopped");
    expect(stopped.share.url).toBeNull();
    // アーカイブした物件=相手は開けない=URL を出さない(公開中のままでも)。
    pm.propertyRoomShare.findUnique.mockResolvedValue(staffRow({ property: { isArchived: true } }));
    const archived = (await (await shareGET(json("GET"), pctx)).json()).data;
    expect(archived.share.state).toBe("active");
    expect(archived.share.archived).toBe(true);
    expect(archived.share.url).toBeNull();
  });

  it("作る: 新しい publicId・住所の出し方を保存・記録する", async () => {
    pm.propertyRoomShare.findUnique.mockResolvedValueOnce(null).mockResolvedValue(staffRow());
    pm.propertyRoomShare.create.mockResolvedValue({ id: SHARE_ID });
    const res = await sharePOST(json("POST", { addressMode: "none" }), pctx);
    expect(res.status).toBe(201);
    const data = pm.propertyRoomShare.create.mock.calls[0][0].data;
    expect(data.propertyId).toBe(PROPERTY_ID);
    expect(data.addressMode).toBe("none");
    expect(data.publicId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(pm.$queryRaw).toHaveBeenCalled();
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "room_share_create", detail: { propertyId: PROPERTY_ID, addressMode: "none", regenerated: false } }));
  });

  it("作り直す: 前の publicId を捨てて新しくし、止めていても公開に戻す", async () => {
    pm.propertyRoomShare.findUnique.mockResolvedValueOnce({ id: SHARE_ID }).mockResolvedValue(staffRow());
    pm.propertyRoomShare.update.mockResolvedValue({ id: SHARE_ID });
    const res = await sharePOST(json("POST", { addressMode: "town" }), pctx);
    expect(res.status).toBe(200);
    const data = pm.propertyRoomShare.update.mock.calls[0][0].data;
    expect(data.publicId).not.toBe(PUBLIC_ID);
    expect(data.revokedAt).toBeNull();
    expect(data.viewCount).toBe(0);
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.objectContaining({ regenerated: true }) }));
  });

  it("鍵が無い=503・アーカイブ=422・編集の権限が無い=403・住所の出し方が違う=422", async () => {
    delete process.env.PROPERTY_ROOM_SHARE_SECRET;
    expect((await sharePOST(json("POST", { addressMode: "town" }), pctx)).status).toBe(503);
    process.env.PROPERTY_ROOM_SHARE_SECRET = SECRET;

    pm.property.findUnique.mockImplementation(async (a: { select: Record<string, unknown> }) =>
      a.select.isArchived && !a.select.address ? { isArchived: true } : propertyRow);
    expect((await sharePOST(json("POST", { addressMode: "town" }), pctx)).status).toBe(422);
    pm.property.findUnique.mockResolvedValue(propertyRow);

    session.perms = [{ resource: "property", action: "read" }];
    expect((await sharePOST(json("POST", { addressMode: "town" }), pctx)).status).toBe(403);
    expect((await shareDELETE(json("DELETE"), pctx)).status).toBe(403);
    session.perms = [{ resource: "property", action: "read" }, { resource: "property", action: "write" }];

    expect((await sharePOST(json("POST", { addressMode: "all" }), pctx)).status).toBe(422);
    expect(pm.propertyRoomShare.create).not.toHaveBeenCalled();
    expect(pm.propertyRoomShare.update).not.toHaveBeenCalled();
  });

  it("担当でない現地担当は作れない(物件の行を押さえるところで 403)", async () => {
    session.current = { id: "00000000-0000-4000-8000-000000000009", role: "field_staff" };
    pm.property.findUnique.mockResolvedValue({ ...propertyRow, createdBy: "someone", assignedTo: "someone" });
    expect((await sharePOST(json("POST", { addressMode: "town" }), pctx)).status).toBe(403);
  });

  it("住所の出し方を変える(リンクはそのまま)・リンクが無ければ 404", async () => {
    pm.propertyRoomShare.findUnique.mockResolvedValueOnce(null);
    expect((await sharePATCH(json("PATCH", { addressMode: "none" }), pctx)).status).toBe(404);
    pm.propertyRoomShare.findUnique.mockResolvedValueOnce({ id: SHARE_ID }).mockResolvedValue(staffRow({ addressMode: "none" }));
    pm.propertyRoomShare.update.mockResolvedValue({ id: SHARE_ID });
    const res = await sharePATCH(json("PATCH", { addressMode: "none" }), pctx);
    expect(res.status).toBe(200);
    expect(pm.propertyRoomShare.update.mock.calls[0][0].data).toEqual({ addressMode: "none" });
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "room_share_update" }));
  });

  it("止める: revokedAt を入れる・もう止まっていれば記録しない", async () => {
    pm.propertyRoomShare.findUnique.mockResolvedValueOnce({ id: SHARE_ID, revokedAt: null }).mockResolvedValue(staffRow({ revokedAt: new Date() }));
    const res = await shareDELETE(json("DELETE"), pctx);
    expect(res.status).toBe(200);
    expect(pm.propertyRoomShare.update.mock.calls[0][0].data.revokedAt).toBeInstanceOf(Date);
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "room_share_stop" }));

    vi.clearAllMocks();
    pm.$queryRaw.mockResolvedValue([{ id: "locked" }]);
    pm.property.findUnique.mockResolvedValue(propertyRow);
    pm.propertyRoomShare.findUnique.mockResolvedValueOnce({ id: SHARE_ID, revokedAt: new Date() }).mockResolvedValue(staffRow({ revokedAt: new Date() }));
    expect((await shareDELETE(json("DELETE"), pctx)).status).toBe(200);
    expect(pm.propertyRoomShare.update).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
});
