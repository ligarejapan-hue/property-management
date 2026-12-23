/**
 * 写真のまとめてダウンロード・共有リンクの入口(社内・公開)のテスト。
 * 写真は合成バイト列だけ(実画像・実座標・実個人情報なし)。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { storage, writeAuditLog, session } = vi.hoisted(() => ({
  storage: { upload: vi.fn(), delete: vi.fn(), read: vi.fn(), getUrl: vi.fn(), keyFromUrl: vi.fn() },
  writeAuditLog: vi.fn(),
  session: { current: { id: "00000000-0000-4000-8000-000000000001", role: "admin" }, perms: [] as { resource: string; action: string }[] },
}));
vi.mock("@/lib/storage", () => ({ getStorage: () => storage }));
vi.mock("@/lib/audit", () => ({ writeAuditLog }));
vi.mock("@/lib/deals/branding-store", () => ({ loadDealLogo: vi.fn(async () => null) }));
vi.mock("@/lib/sale-dm-letter/config-store", () => ({ loadSaleDmPublicPageConfig: vi.fn(async () => ({ trackingBaseUrl: "https://pub.example" })) }));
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
      if (e && typeof e === "object" && (e as { name?: string }).name === "ZodError") return Response.json({ error: { code: "VALIDATION_ERROR" } }, { status: 400 });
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
    propertyPhoto: { findMany: vi.fn(async () => []) },
    propertyPhotoShare: {
      findUnique: vi.fn(), findMany: vi.fn(async () => []), findFirst: vi.fn(), findUniqueOrThrow: vi.fn(),
      create: vi.fn(), update: vi.fn(async () => ({})), updateMany: vi.fn(async () => ({ count: 1 })),
    },
    companyProfile: { findUnique: vi.fn(async () => null) },
    $queryRaw: vi.fn(async () => [{ id: "locked" }]),
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

import prismaMock from "@/lib/prisma";
import { GET as pageGET } from "@/app/photos/[token]/route";
import { GET as zipGET } from "@/app/photos/[token]/zip/route";
import { GET as thumbGET } from "@/app/photos/[token]/t/[n]/route";
import { GET as dlGET } from "@/app/photos/[token]/d/[n]/route";
import { GET as downloadGET } from "@/app/api/properties/[id]/photos/download/route";
import { GET as sharesGET, POST as sharesPOST } from "@/app/api/properties/[id]/photo-shares/route";
import { PATCH as sharePATCH } from "@/app/api/properties/[id]/photo-shares/[shareId]/route";
import { buildPhotoShareToken } from "../token";
import { publicZipSlots, internalZipSlots } from "../slots";
import { GPS_MARK, jpegWithGps } from "./fixtures";

type Fn = ReturnType<typeof vi.fn>;
const pm = prismaMock as never as {
  $queryRaw: Fn;
  property: { findUnique: Fn };
  propertyPhoto: { findMany: Fn };
  propertyPhotoShare: { findUnique: Fn; findMany: Fn; findFirst: Fn; findUniqueOrThrow: Fn; create: Fn; update: Fn; updateMany: Fn };
};

const SECRET = "p".repeat(40);
const PUBLIC_ID = "A".repeat(22);
const TOKEN = buildPhotoShareToken(PUBLIC_ID, Buffer.from(SECRET));
const PROPERTY_ID = "11111111-1111-4111-8111-111111111111";
const PHOTO_1 = "22222222-2222-4222-8222-222222222221";
const PHOTO_2 = "22222222-2222-4222-8222-222222222222";
const SHARE_ID = "33333333-3333-4333-8333-333333333333";
const FUTURE = new Date(Date.now() + 3 * 86_400_000);
const KEY_1 = `properties/${PROPERTY_ID}/photos/1-a.jpg`;
const KEY_2 = `properties/${PROPERTY_ID}/photos/2-b.jpg`;
const photo = (id: string, key: string, extra: Record<string, unknown> = {}) => ({
  id, fileUrl: `/uploads/${key}`, thumbnailUrl: null, mimeType: "image/jpeg", fileSize: 1000, createdAt: new Date("2026-12-01T00:00:00Z"), ...extra,
});
const openShare = (extra: Record<string, unknown> = {}) => ({
  id: SHARE_ID, propertyId: PROPERTY_ID, title: "物件の写真", expiresAt: FUTURE, revokedAt: null, property: { isArchived: false },
  items: [{ sortOrder: 0, photo: photo(PHOTO_1, KEY_1) }, { sortOrder: 1, photo: photo(PHOTO_2, KEY_2) }], ...extra,
});
const propertyRow = { id: PROPERTY_ID, createdBy: "x", assignedTo: null, isArchived: false, buildingName: "テストマンション", roomNo: "101", address: "東京都テスト区1-1" };
const shareRow = (extra: Record<string, unknown> = {}) => ({
  id: SHARE_ID, publicId: PUBLIC_ID, title: null, memo: "社内メモ", expiresAt: FUTURE, revokedAt: null, viewCount: 0, downloadCount: 0,
  createdAt: new Date(), createdBy: { name: "担当A" }, _count: { items: 2 }, ...extra,
});

let ipSeq = 0;
const nextIp = () => `10.9.${Math.floor(++ipSeq / 200)}.${ipSeq % 200}`;
const req = (path: string, ip = nextIp()) => new Request(`http://x${path}`, { headers: { "x-real-ip": ip } });
const tctx = (token = TOKEN) => ({ params: Promise.resolve({ token }) });
const nctx = (n: string, token = TOKEN) => ({ params: Promise.resolve({ token, n }) });
const pctx = { params: Promise.resolve({ id: PROPERTY_ID }) };
const sctx = { params: Promise.resolve({ id: PROPERTY_ID, shareId: SHARE_ID }) };
const json = (method: string, body: unknown) => new Request("http://x/api", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

async function bodyOf(res: Response): Promise<Buffer> {
  return Buffer.from(await res.arrayBuffer());
}

const ORIGINAL = process.env.PROPERTY_PHOTO_SHARE_SECRET;
afterAll(() => {
  if (ORIGINAL === undefined) delete process.env.PROPERTY_PHOTO_SHARE_SECRET;
  else process.env.PROPERTY_PHOTO_SHARE_SECRET = ORIGINAL;
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PROPERTY_PHOTO_SHARE_SECRET = SECRET;
  session.current = { id: "00000000-0000-4000-8000-000000000001", role: "admin" };
  session.perms = [{ resource: "property", action: "read" }, { resource: "property", action: "write" }];
  publicZipSlots.reset();
  internalZipSlots.reset();
  storage.read.mockImplementation(async () => ({ body: jpegWithGps(6), contentType: "image/jpeg", size: 100 }));
  pm.property.findUnique.mockResolvedValue(propertyRow);
  pm.propertyPhotoShare.findUnique.mockResolvedValue(openShare());
  pm.$queryRaw.mockResolvedValue([{ id: PROPERTY_ID }]);
  pm.propertyPhotoShare.findMany.mockResolvedValue([]);
});

describe("公開ページ /photos/<トークン>", () => {
  it("使えるリンク: 200・題名と枚数・トークンも住所も HTML に無い・開いた回数を数える", async () => {
    const res = await pageGET(req(`/photos/${TOKEN}`), tctx());
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("物件の写真");
    expect(html).toContain("2枚");
    expect(html).not.toContain(TOKEN);
    expect(html).not.toContain(PUBLIC_ID);
    expect(html).not.toContain("テストマンション");
    expect(html).not.toContain("東京都");
    expect(html).not.toContain(PROPERTY_ID);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(pm.propertyPhotoShare.update).toHaveBeenCalledWith(expect.objectContaining({ data: { viewCount: { increment: 1 } } }));
    // 物件から読むのはアーカイブかどうかだけ。
    const select = pm.propertyPhotoShare.findUnique.mock.calls[0][0].select;
    expect(select.property).toEqual({ select: { isArchived: true } });
  });

  it("期限切れ・無効・アーカイブ・存在しない・鍵なし・形が違う は、すべて同じ 404", async () => {
    const texts: string[] = [];
    const cases: (() => void)[] = [
      () => pm.propertyPhotoShare.findUnique.mockResolvedValue(openShare({ expiresAt: new Date(Date.now() - 1) })),
      () => pm.propertyPhotoShare.findUnique.mockResolvedValue(openShare({ revokedAt: new Date() })),
      () => pm.propertyPhotoShare.findUnique.mockResolvedValue(openShare({ property: { isArchived: true } })),
      () => pm.propertyPhotoShare.findUnique.mockResolvedValue(null),
    ];
    for (const setup of cases) {
      setup();
      const res = await pageGET(req(`/photos/${TOKEN}`), tctx());
      expect(res.status).toBe(404);
      texts.push(await res.text());
    }
    delete process.env.PROPERTY_PHOTO_SHARE_SECRET;
    const noKey = await pageGET(req(`/photos/${TOKEN}`), tctx());
    expect(noKey.status).toBe(404);
    texts.push(await noKey.text());
    process.env.PROPERTY_PHOTO_SHARE_SECRET = SECRET;
    const bad = await pageGET(req("/photos/abc"), tctx("abc"));
    expect(bad.status).toBe(404);
    texts.push(await bad.text());
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).toContain("このリンクは使えません。担当者へご連絡ください。");
    expect(pm.propertyPhotoShare.update).not.toHaveBeenCalled();
  });

  it("形の違うトークンを続けて試すと止める(20回/10分)", async () => {
    const ip = nextIp();
    for (let i = 0; i < 20; i++) expect((await pageGET(req("/photos/x", ip), tctx("x"))).status).toBe(404);
    expect((await pageGET(req(`/photos/${TOKEN}`, ip), tctx())).status).toBe(429);
  });

  it("同じ相手からページを1分に60回まで", async () => {
    const ip = nextIp();
    for (let i = 0; i < 60; i++) expect((await pageGET(req(`/photos/${TOKEN}`, ip), tctx())).status).toBe(200);
    expect((await pageGET(req(`/photos/${TOKEN}`, ip), tctx())).status).toBe(429);
  });

  it("削除した写真(行が無い)・置き場の外を指す写真は数えず出さない", async () => {
    pm.propertyPhotoShare.findUnique.mockResolvedValue(openShare({
      items: [{ sortOrder: 0, photo: photo(PHOTO_1, KEY_1) }, { sortOrder: 1, photo: photo(PHOTO_2, "identity/99/secret.jpg") }],
    }));
    const html = await (await pageGET(req(`/photos/${TOKEN}`), tctx())).text();
    expect(html).toContain("1枚");
    expect((await thumbGET(req(`/photos/${TOKEN}/t/2`), nctx("2"))).status).toBe(404);
    expect(storage.read).not.toHaveBeenCalledWith("identity/99/secret.jpg");
  });
});

describe("公開の写真 /t /d と ZIP(位置情報を外す)", () => {
  it("1枚目を削除しても、2枚目の番号は変わらない(開いているページの番号が別の写真を指さない・@codex #823 P2)", async () => {
    pm.propertyPhotoShare.findUnique.mockResolvedValue(openShare({ items: [{ sortOrder: 1, photo: photo(PHOTO_2, KEY_2) }] }));
    const html = await (await pageGET(req(`/photos/${TOKEN}`), tctx())).text();
    expect(html).toContain('data-t="2"');
    expect(html).not.toContain('data-t="1"');
    expect(html).toContain("1枚");
    expect((await dlGET(req(`/photos/${TOKEN}/d/1`), nctx("1"))).status).toBe(404);
    const res = await dlGET(req(`/photos/${TOKEN}/d/2`), nctx("2"));
    expect(res.status).toBe(200);
    expect(storage.read).toHaveBeenCalledWith(KEY_2);
    expect(res.headers.get("content-disposition")).toContain("photo_02.jpg");
  });

  it("1枚を保存: 位置情報が無い・名前に住所が無い・保存した回数を数える", async () => {
    const res = await dlGET(req(`/photos/${TOKEN}/d/1`), nctx("1"));
    expect(res.status).toBe(200);
    const body = await bodyOf(res);
    expect(body.includes(Buffer.from(GPS_MARK, "latin1"))).toBe(false);
    expect(res.headers.get("content-disposition")).toContain("filename*=UTF-8''%E5%86%99%E7%9C%9F_01.jpg");
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(pm.propertyPhotoShare.update).toHaveBeenCalledWith(expect.objectContaining({ data: { downloadCount: { increment: 1 } } }));
  });

  it("一覧の写真はサムネイルがあればそれを使う(これも外して出す)・番号が範囲外なら 404", async () => {
    pm.propertyPhotoShare.findUnique.mockResolvedValue(openShare({
      items: [{ sortOrder: 0, photo: photo(PHOTO_1, KEY_1, { thumbnailUrl: `/uploads/properties/${PROPERTY_ID}/photos/1-a-thumb.jpg` }) }],
    }));
    const res = await thumbGET(req(`/photos/${TOKEN}/t/1`), nctx("1"));
    expect(res.status).toBe(200);
    expect(storage.read).toHaveBeenCalledWith(`properties/${PROPERTY_ID}/photos/1-a-thumb.jpg`);
    expect((await bodyOf(res)).includes(Buffer.from(GPS_MARK, "latin1"))).toBe(false);
    expect(res.headers.get("content-disposition")).toBe("inline");
    expect((await thumbGET(req(`/photos/${TOKEN}/t/2`), nctx("2"))).status).toBe(404);
    expect((await thumbGET(req(`/photos/${TOKEN}/t/0`), nctx("0"))).status).toBe(404);
  });

  it("位置情報を外せない写真は出さない", async () => {
    storage.read.mockResolvedValue({ body: Buffer.from("broken"), contentType: "image/jpeg", size: 6 });
    expect((await dlGET(req(`/photos/${TOKEN}/d/1`), nctx("1"))).status).toBe(404);
  });

  it("ZIP: 2枚とも位置情報なし・名前は 写真_01/02・保存回数を数える", async () => {
    const res = await zipGET(req(`/photos/${TOKEN}/zip`), tctx());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    const zip = await bodyOf(res);
    expect(zip.includes(Buffer.from(GPS_MARK, "latin1"))).toBe(false);
    expect(zip.includes(Buffer.from("写真_01.jpg", "utf8"))).toBe(true);
    expect(zip.includes(Buffer.from("写真_02.jpg", "utf8"))).toBe(true);
    expect(zip.includes(Buffer.from("テストマンション", "utf8"))).toBe(false);
    expect(publicZipSlots.inUse()).toBe(0);
  });

  it("ZIP: 同じ相手から1時間に10回まで・同時に作るのは2つまで", async () => {
    const ip = nextIp();
    for (let i = 0; i < 10; i++) await bodyOf(await zipGET(req(`/photos/${TOKEN}/zip`, ip), tctx()));
    expect((await zipGET(req(`/photos/${TOKEN}/zip`, ip), tctx())).status).toBe(429);
    const a = publicZipSlots.acquire();
    const b = publicZipSlots.acquire();
    expect((await zipGET(req(`/photos/${TOKEN}/zip`), tctx())).status).toBe(429);
    a?.();
    b?.();
  });
});

describe("社内のまとめてダウンロード", () => {
  it("1枚なら写真そのもの(元のまま)・名前は 写真_物件名号室_日付_01", async () => {
    pm.propertyPhoto.findMany.mockResolvedValue([photo(PHOTO_1, KEY_1)]);
    const res = await downloadGET(new Request(`http://x/api?ids=${PHOTO_1}`), pctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(decodeURIComponent(res.headers.get("content-disposition")!.split("UTF-8''")[1])).toMatch(/^写真_テストマンション101_\d{8}_01\.jpg$/);
    // 社内は元のまま(位置情報も残る=発注者決定)。
    expect((await bodyOf(res)).equals(jpegWithGps(6))).toBe(true);
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "photo_download", detail: { count: 1 } }));
  });

  it("2枚以上は ZIP 1つ", async () => {
    pm.propertyPhoto.findMany.mockResolvedValue([photo(PHOTO_1, KEY_1), photo(PHOTO_2, KEY_2)]);
    const res = await downloadGET(new Request(`http://x/api?ids=${PHOTO_1},${PHOTO_2}`), pctx);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    const zip = await bodyOf(res);
    expect(zip.includes(Buffer.from("_01.jpg", "utf8"))).toBe(true);
    expect(zip.includes(Buffer.from("_02.jpg", "utf8"))).toBe(true);
    expect(internalZipSlots.inUse()).toBe(0);
  });

  it("上限: 101枚・合計300MB超・0枚は断る", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`);
    expect((await downloadGET(new Request(`http://x/api?ids=${ids.join(",")}`), pctx)).status).toBe(422);
    pm.propertyPhoto.findMany.mockResolvedValue([photo(PHOTO_1, KEY_1, { fileSize: 200 * 1024 * 1024 }), photo(PHOTO_2, KEY_2, { fileSize: 101 * 1024 * 1024 })]);
    expect((await downloadGET(new Request(`http://x/api?ids=${PHOTO_1},${PHOTO_2}`), pctx)).status).toBe(413);
    expect((await downloadGET(new Request("http://x/api?ids="), pctx)).status).toBe(422);
  });

  it("ほかの物件の写真・置き場の外の写真は入らない(無ければ 404)", async () => {
    pm.propertyPhoto.findMany.mockResolvedValue([photo(PHOTO_1, "deals/1/identity.jpg")]);
    expect((await downloadGET(new Request(`http://x/api?ids=${PHOTO_1}`), pctx)).status).toBe(404);
    expect(pm.propertyPhoto.findMany.mock.calls[0][0].where.propertyId).toBe(PROPERTY_ID);
  });

  it("権限: 物件を見られない人・担当外の現地担当は 403", async () => {
    session.perms = [];
    expect((await downloadGET(new Request(`http://x/api?ids=${PHOTO_1}`), pctx)).status).toBe(403);
    session.perms = [{ resource: "property", action: "read" }];
    session.current = { id: "00000000-0000-4000-8000-000000000009", role: "field_staff" };
    expect((await downloadGET(new Request(`http://x/api?ids=${PHOTO_1}`), pctx)).status).toBe(403);
  });
});

describe("共有リンクを作る・一覧", () => {
  beforeEach(() => {
    pm.propertyPhoto.findMany.mockResolvedValue([photo(PHOTO_1, KEY_1), photo(PHOTO_2, KEY_2)]);
    pm.propertyPhotoShare.create.mockImplementation(async (args: { data: Record<string, unknown> }) => shareRow({ publicId: args.data.publicId, title: args.data.title, expiresAt: args.data.expiresAt, _count: { items: (args.data.items as { create: unknown[] }).create.length } }));
  });

  it("作る: 題名・日数・写真が入り、URL と案内文が返る・監査にトークンも URL も残さない", async () => {
    const res = await sharesPOST(json("POST", { photoIds: [PHOTO_2, PHOTO_1], title: " 物件の写真 ", memo: "A社へ", days: 7 }), pctx);
    expect(res.status).toBe(201);
    const body = await res.json();
    const data = pm.propertyPhotoShare.create.mock.calls[0][0].data;
    expect(data.title).toBe("物件の写真");
    expect(data.memo).toBe("A社へ");
    expect(data.items.create).toEqual([{ photoId: PHOTO_1, sortOrder: 0 }, { photoId: PHOTO_2, sortOrder: 1 }]);
    expect(body.share.url).toMatch(/^https:\/\/pub\.example\/photos\/[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    expect(body.share.message).toContain(body.share.url);
    expect(body.skipped).toBe(0);
    const audit = JSON.stringify(writeAuditLog.mock.calls);
    expect(audit).toContain("photo_share_create");
    expect(audit).not.toContain(body.share.url.split("/photos/")[1]);
    expect(audit).not.toContain("photos/");
    expect(audit).not.toContain(data.publicId);
  });

  it("位置情報を外せない写真は入れず、数を返す", async () => {
    storage.read.mockImplementation(async (key: string) => ({ body: key === KEY_1 ? Buffer.from("broken") : jpegWithGps(6), contentType: "image/jpeg", size: 1 }));
    const body = await (await sharesPOST(json("POST", { photoIds: [PHOTO_1, PHOTO_2], days: 7 }), pctx)).json();
    expect(body.skipped).toBe(1);
    expect(pm.propertyPhotoShare.create.mock.calls[0][0].data.items.create).toEqual([{ photoId: PHOTO_2, sortOrder: 0 }]);
  });

  it("作れないとき: 見るだけの人 403・アーカイブ 422・鍵なし 503・日数31 400・題名31文字 422・101枚 400", async () => {
    session.perms = [{ resource: "property", action: "read" }];
    expect((await sharesPOST(json("POST", { photoIds: [PHOTO_1], days: 7 }), pctx)).status).toBe(403);
    session.perms = [{ resource: "property", action: "read" }, { resource: "property", action: "write" }];
    pm.property.findUnique.mockResolvedValueOnce({ ...propertyRow, isArchived: true });
    expect((await sharesPOST(json("POST", { photoIds: [PHOTO_1], days: 7 }), pctx)).status).toBe(422);
    delete process.env.PROPERTY_PHOTO_SHARE_SECRET;
    expect((await sharesPOST(json("POST", { photoIds: [PHOTO_1], days: 7 }), pctx)).status).toBe(503);
    process.env.PROPERTY_PHOTO_SHARE_SECRET = SECRET;
    expect((await sharesPOST(json("POST", { photoIds: [PHOTO_1], days: 31 }), pctx)).status).toBe(400);
    expect((await sharesPOST(json("POST", { photoIds: [PHOTO_1], days: 7, title: "あ".repeat(31) }), pctx)).status).toBe(422);
    const ids = Array.from({ length: 101 }, (_, i) => `22222222-2222-4222-8222-${String(i).padStart(12, "0")}`);
    expect((await sharesPOST(json("POST", { photoIds: ids, days: 7 }), pctx)).status).toBe(400);
    expect(pm.propertyPhotoShare.create).not.toHaveBeenCalled();
  });

  it("一覧: 見るだけの人には URL・案内文・メモを返さない", async () => {
    pm.propertyPhotoShare.findMany.mockResolvedValueOnce([shareRow()]).mockResolvedValueOnce([]).mockResolvedValueOnce([shareRow()]).mockResolvedValueOnce([]);
    session.perms = [{ resource: "property", action: "read" }];
    const ro = await (await sharesGET(new Request("http://x"), pctx)).json();
    expect(ro.canManage).toBe(false);
    expect(ro.shares[0].url).toBeNull();
    expect(ro.shares[0].message).toBeNull();
    expect(ro.shares[0].memo).toBeNull();
    session.perms = [{ resource: "property", action: "read" }, { resource: "property", action: "write" }];
    const rw = await (await sharesGET(new Request("http://x"), pctx)).json();
    expect(rw.shares[0].url).toContain("/photos/");
    expect(rw.shares[0].memo).toBe("社内メモ");
    expect(rw.shares[0].createdByName).toBe("担当A");
  });

  it("一覧: 期限切れ・無効のリンクの URL は出さない", async () => {
    // 一覧は作った日時の新しい順に並べ直す。作った日時を書かないと2行の時刻が1ミリ秒ずれたときに順番が入れ替わって落ちる(CI で実際に落ちた)ので、はっきり書く。
    // わざと古い順で渡す=並べ直しが効いていることも確かめる。
    const now = Date.now();
    pm.propertyPhotoShare.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      shareRow({ revokedAt: new Date(now), createdAt: new Date(now - 120_000) }),
      shareRow({ expiresAt: new Date(now - 1), createdAt: new Date(now - 60_000) }),
    ]);
    const body = await (await sharesGET(new Request("http://x"), pctx)).json();
    expect(body.shares.map((s: { state: string }) => s.state)).toEqual(["expired", "revoked"]);
    expect(body.shares.every((s: { url: string | null }) => s.url === null)).toBe(true);
  });
});

describe("物件を押さえて確かめ直す・一覧で使えるリンクを隠さない(@codex #823 P2)", () => {
  beforeEach(() => {
    pm.propertyPhoto.findMany.mockResolvedValue([photo(PHOTO_1, KEY_1), photo(PHOTO_2, KEY_2)]);
    pm.propertyPhotoShare.create.mockImplementation(async (args: { data: { items: { create: unknown[] } } }) => shareRow({ _count: { items: args.data.items.create.length } }));
    pm.propertyPhotoShare.findFirst.mockResolvedValue({ id: SHARE_ID, title: null, memo: null, revokedAt: null, items: [{ photoId: PHOTO_1 }] });
  });

  it("作る: 写真を読み直すあいだに担当から外れたら 403(作らない)", async () => {
    pm.$queryRaw.mockResolvedValue([]);
    expect((await sharesPOST(json("POST", { photoIds: [PHOTO_1], days: 7 }), pctx)).status).toBe(403);
    expect(pm.propertyPhotoShare.create).not.toHaveBeenCalled();
  });

  it("作る: そのあいだにアーカイブされたら 422", async () => {
    pm.property.findUnique.mockResolvedValueOnce(propertyRow).mockResolvedValueOnce({ isArchived: true });
    expect((await sharesPOST(json("POST", { photoIds: [PHOTO_1], days: 7 }), pctx)).status).toBe(422);
    expect(pm.propertyPhotoShare.create).not.toHaveBeenCalled();
  });

  it("作る: そのあいだに消えた写真は入れない(数を返す)", async () => {
    pm.propertyPhoto.findMany
      .mockResolvedValueOnce([photo(PHOTO_1, KEY_1), photo(PHOTO_2, KEY_2)])
      .mockResolvedValueOnce([{ id: PHOTO_2 }]);
    const body = await (await sharesPOST(json("POST", { photoIds: [PHOTO_1, PHOTO_2], days: 7 }), pctx)).json();
    expect(pm.propertyPhotoShare.create.mock.calls[0][0].data.items.create).toEqual([{ photoId: PHOTO_2, sortOrder: 0 }]);
    expect(body.skipped).toBe(1);
  });

  it("延ばす・作り直す・無効にする も押さえた中で確かめ直す(外れていれば 403・書かない)", async () => {
    pm.$queryRaw.mockResolvedValue([]);
    for (const b of [{ action: "extend", days: 7 }, { action: "rotate", days: 7 }, { action: "revoke" }]) {
      expect((await sharePATCH(json("PATCH", b), sctx)).status, b.action).toBe(403);
    }
    expect(pm.propertyPhotoShare.updateMany).not.toHaveBeenCalled();
    expect(pm.propertyPhotoShare.create).not.toHaveBeenCalled();
  });

  it("アーカイブした物件: 無効にはできる・延ばす/作り直すは 422", async () => {
    pm.property.findUnique.mockImplementation(async (args: { select: Record<string, unknown> }) => (Object.keys(args.select).length === 1 ? { isArchived: true } : propertyRow));
    pm.propertyPhotoShare.findUniqueOrThrow.mockResolvedValue(shareRow({ revokedAt: new Date() }));
    expect((await sharePATCH(json("PATCH", { action: "revoke" }), sctx)).status).toBe(200);
    expect((await sharePATCH(json("PATCH", { action: "extend", days: 7 }), sctx)).status).toBe(422);
    expect((await sharePATCH(json("PATCH", { action: "rotate", days: 7 }), sctx)).status).toBe(422);
  });

  it("一覧: 使えるリンクは件数で切らない・期限切れ/無効は新しい50件まで", async () => {
    const actives = Array.from({ length: 120 }, (_, i) => shareRow({ id: `a${i}`, createdAt: new Date(Date.now() - i * 1000) }));
    pm.propertyPhotoShare.findMany.mockResolvedValueOnce(actives).mockResolvedValueOnce([shareRow({ id: "old", revokedAt: new Date(), createdAt: new Date(0) })]);
    const body = await (await sharesGET(new Request("http://x"), pctx)).json();
    expect(body.shares).toHaveLength(121);
    const [activeArgs, inactiveArgs] = pm.propertyPhotoShare.findMany.mock.calls.map((c) => c[0]);
    expect(activeArgs.take).toBeUndefined();
    expect(activeArgs.where).toEqual(expect.objectContaining({ propertyId: PROPERTY_ID, revokedAt: null }));
    expect(inactiveArgs.take).toBe(50);
    expect(body.shares.at(-1).id).toBe("old");
  });
});

describe("共有リンクの操作(延ばす・無効・作り直す)", () => {
  beforeEach(() => {
    pm.propertyPhotoShare.findFirst.mockResolvedValue({ id: SHARE_ID, title: "題", memo: null, revokedAt: null, items: [{ photoId: PHOTO_1 }, { photoId: PHOTO_2 }] });
    pm.propertyPhotoShare.findUniqueOrThrow.mockResolvedValue(shareRow());
    pm.propertyPhotoShare.create.mockImplementation(async (args: { data: Record<string, unknown> }) => shareRow({ id: "44444444-4444-4444-8444-444444444444", publicId: args.data.publicId }));
  });

  it("延ばす: 今日から日数後の終わりまで・監査は日数と期限だけ", async () => {
    const res = await sharePATCH(json("PATCH", { action: "extend", days: 14 }), sctx);
    expect(res.status).toBe(200);
    const call = pm.propertyPhotoShare.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: SHARE_ID, revokedAt: null });
    expect(call.data.expiresAt.getTime()).toBeGreaterThan(Date.now() + 13 * 86_400_000);
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "photo_share_extend", detail: expect.objectContaining({ days: 14, count: 2, result: "ok" }) }));
  });

  it("無効にしたリンクは延ばせない", async () => {
    pm.propertyPhotoShare.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await sharePATCH(json("PATCH", { action: "extend", days: 7 }), sctx)).status).toBe(422);
  });

  it("無効にする", async () => {
    expect((await sharePATCH(json("PATCH", { action: "revoke" }), sctx)).status).toBe(200);
    expect(pm.propertyPhotoShare.updateMany.mock.calls[0][0].data.revokedAt).toBeInstanceOf(Date);
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "photo_share_revoke" }));
  });

  it("作り直す: 前を無効にして、同じ写真・題名で新しい公開ID", async () => {
    const res = await sharePATCH(json("PATCH", { action: "rotate", days: 7 }), sctx);
    expect(res.status).toBe(200);
    expect(pm.propertyPhotoShare.updateMany.mock.calls[0][0]).toEqual(expect.objectContaining({ where: { id: SHARE_ID, revokedAt: null } }));
    const data = pm.propertyPhotoShare.create.mock.calls[0][0].data;
    expect(data.title).toBe("題");
    expect(data.publicId).not.toBe(PUBLIC_ID);
    expect(data.items.create).toEqual([{ photoId: PHOTO_1, sortOrder: 0 }, { photoId: PHOTO_2, sortOrder: 1 }]);
    const audit = JSON.stringify(writeAuditLog.mock.calls);
    expect(audit).toContain("photo_share_rotate");
    expect(audit).not.toContain(data.publicId);
  });

  it("見るだけの人・ほかの物件のリンクは操作できない", async () => {
    session.perms = [{ resource: "property", action: "read" }];
    expect((await sharePATCH(json("PATCH", { action: "revoke" }), sctx)).status).toBe(403);
    session.perms = [{ resource: "property", action: "read" }, { resource: "property", action: "write" }];
    pm.propertyPhotoShare.findFirst.mockResolvedValueOnce(null);
    expect((await sharePATCH(json("PATCH", { action: "revoke" }), sctx)).status).toBe(404);
    expect(pm.propertyPhotoShare.findFirst.mock.calls.at(-1)![0].where).toEqual({ id: SHARE_ID, propertyId: PROPERTY_ID });
  });
});
