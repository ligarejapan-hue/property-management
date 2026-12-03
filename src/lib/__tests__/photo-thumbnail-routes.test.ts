/**
 * サムネイル(2026-12-03 発注者 案A)の API。
 * - 写真を上げる入口(物件・棟)は、ブラウザが送った thumbnail を元の写真の隣に保存して thumbnail_url に入れる。
 *   無い・使えないときは元の写真だけで保存する。古い「URL だけを登録する」入口の thumbnailUrl は受け取らない。
 * - すでにある写真の作り直し(/api/admin/photo-thumbnails)は管理者だけ・上書きしない。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

vi.mock("next/server", () => {
  class MockNextRequest extends Request {
    get nextUrl() {
      return new URL(this.url);
    }
  }
  return {
    NextRequest: MockNextRequest,
    NextResponse: { json: (data: unknown, init?: ResponseInit) => Response.json(data, init) },
  };
});

vi.mock("@/lib/api-helpers", () => {
  class MockApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError: MockApiError,
    getApiSession: vi.fn(),
    getUserPermissions: vi.fn(),
    handleApiError: vi.fn((error: unknown) =>
      error instanceof MockApiError
        ? Response.json({ error: { message: error.message, code: error.code } }, { status: error.status })
        : Response.json({ error: { message: "Server error" } }, { status: 500 }),
    ),
    apiResponse: vi.fn((data: unknown, status = 200) => Response.json(data, { status })),
  };
});

const { writeAuditLog } = vi.hoisted(() => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/audit", () => ({ writeAuditLog }));

const { storageStub } = vi.hoisted(() => ({ storageStub: { upload: vi.fn(), delete: vi.fn(), getUrl: vi.fn(), read: vi.fn() } }));
vi.mock("@/lib/storage", () => {
  const PHOTO = new Set(["image/jpeg", "image/png", "image/webp"]);
  return {
    getStorage: () => storageStub,
    MAX_FILE_SIZE: 8 * 1024 * 1024,
    ALLOWED_PHOTO_MIMES: PHOTO,
    ALLOWED_ATTACHMENT_MIMES: PHOTO,
    validateFile: (_s: number, mime: string, allowed: Set<string>) => (allowed.has(mime) ? null : "bad"),
  };
});

vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    property: { findUnique: vi.fn() },
    propertyPhoto: { aggregate: vi.fn(), create: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
    building: { findUnique: vi.fn() },
    buildingPhoto: { aggregate: vi.fn(), create: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
    fieldSurveyPinPhoto: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  db.$queryRaw = vi.fn(async () => [{ id: "p-1" }]);
  return { default: db };
});

import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { POST as postPropertyPhoto } from "@/app/api/properties/[id]/photos/route";
import { POST as postBuildingPhoto } from "@/app/api/buildings/[id]/photos/route";
import { GET as getBackfill, POST as postBackfill } from "@/app/api/admin/photo-thumbnails/route";

type Fn = ReturnType<typeof vi.fn>;
const pm = prisma as unknown as Record<string, Record<string, Fn>>;

const ADMIN = { id: "u-admin", email: "a@a", name: "A", role: "admin" };
const PERMS_WRITE = [
  { resource: "property", action: "read", granted: true },
  { resource: "property", action: "write", granted: true },
];
const PERMS_ADMIN = [...PERMS_WRITE, { resource: "user_management", action: "write", granted: true }];
const PHOTO_ID = "11111111-2222-3333-4444-555555555555";

const seg = (marker: number, payload: Buffer) => {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), len, payload]);
};
const tinyJpeg = () =>
  Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xdb, Buffer.from([0, 1])), seg(0xda, Buffer.from([1, 0])), Buffer.from([0x12, 0x34, 0xff, 0xd9])]);

function photoReq(url: string, withThumb: boolean) {
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array(16)], { type: "image/jpeg" }), "a.jpg");
  if (withThumb) fd.append("thumbnail", new Blob([new Uint8Array(tinyJpeg())], { type: "image/jpeg" }), "thumbnail.jpg");
  return new Request(url, { method: "POST", body: fd }) as unknown as NextRequest;
}
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getApiSession).mockResolvedValue(ADMIN as never);
  vi.mocked(getUserPermissions).mockResolvedValue(PERMS_ADMIN as never);
  storageStub.upload.mockImplementation(async (_b: Buffer, o: { key: string }) => ({ url: `/uploads/${o.key}`, key: o.key }));
  pm.property.findUnique.mockResolvedValue({ id: "p-1", createdBy: "u-x", assignedTo: null });
  pm.propertyPhoto.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
  pm.propertyPhoto.create.mockImplementation(async (a: { data: Record<string, unknown> }) => ({ id: "ph-1", ...a.data }));
  pm.building.findUnique.mockResolvedValue({ id: "b-1" });
  pm.buildingPhoto.aggregate.mockResolvedValue({ _max: { sortOrder: null } });
  pm.buildingPhoto.create.mockImplementation(async (a: { data: Record<string, unknown> }) => ({ id: "bph-1", ...a.data }));
});

describe("写真を上げる入口がサムネイルを保存する", () => {
  it("★物件の写真: thumbnail を元の写真の隣(…-thumb.jpg)に保存し、thumbnail_url に /uploads/ で入れる", async () => {
    const res = await postPropertyPhoto(photoReq("http://x/api/properties/p-1/photos", true), params("p-1"));
    expect(res.status).toBe(201);
    const keys = storageStub.upload.mock.calls.map((c) => (c[1] as { key: string }).key);
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0].replace(/\.jpg$/, "-thumb.jpg"));
    const data = pm.propertyPhoto.create.mock.calls[0][0].data as { fileUrl: string; thumbnailUrl: string };
    expect(data.thumbnailUrl).toBe(`/uploads/${keys[1]}`);
  });

  it("★thumbnail が無ければ元の写真だけで保存(thumbnail_url は空)", async () => {
    const res = await postPropertyPhoto(photoReq("http://x/api/properties/p-1/photos", false), params("p-1"));
    expect(res.status).toBe(201);
    expect(storageStub.upload).toHaveBeenCalledTimes(1);
    expect((pm.propertyPhoto.create.mock.calls[0][0].data as { thumbnailUrl: unknown }).thumbnailUrl).toBeNull();
  });

  it("★古い「URL だけを登録する」入口が渡す thumbnailUrl は受け取らない(他人の key を登録させない)", async () => {
    const req = new Request("http://x/api/properties/p-1/photos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "/uploads/properties/p-1/photos/1.jpg", thumbnailUrl: "/uploads/properties/p-9/photos/9-thumb.jpg" }),
    }) as unknown as NextRequest;
    const res = await postPropertyPhoto(req, params("p-1"));
    expect(res.status).toBe(201);
    expect((pm.propertyPhoto.create.mock.calls[0][0].data as { thumbnailUrl: unknown }).thumbnailUrl).toBeNull();
  });

  it("★棟の写真も同じ", async () => {
    const res = await postBuildingPhoto(photoReq("http://x/api/buildings/b-1/photos", true), params("b-1"));
    expect(res.status).toBe(201);
    const keys = storageStub.upload.mock.calls.map((c) => (c[1] as { key: string }).key);
    expect(keys[1]).toBe(keys[0].replace(/\.jpg$/, "-thumb.jpg"));
    expect((pm.buildingPhoto.create.mock.calls[0][0].data as { thumbnailUrl: string }).thumbnailUrl).toBe(`/uploads/${keys[1]}`);
  });
});

describe("すでにある写真の作り直し(/api/admin/photo-thumbnails)", () => {
  function backfillReq(kind: string, id: string, withThumb = true) {
    const fd = new FormData();
    fd.append("kind", kind);
    fd.append("id", id);
    if (withThumb) fd.append("thumbnail", new Blob([new Uint8Array(tinyJpeg())], { type: "image/jpeg" }), "thumbnail.jpg");
    return new Request("http://x/api/admin/photo-thumbnails", { method: "POST", body: fd }) as unknown as NextRequest;
  }

  it("★管理者でなければ使えない(読むのも書くのも 403)", async () => {
    vi.mocked(getUserPermissions).mockResolvedValue(PERMS_WRITE as never);
    expect((await getBackfill(new Request("http://x/api/admin/photo-thumbnails") as unknown as NextRequest)).status).toBe(403);
    expect((await postBackfill(backfillReq("property", PHOTO_ID))).status).toBe(403);
    expect(storageStub.upload).not.toHaveBeenCalled();
  });

  it("残りの数と、サムネイルの無い写真(元の写真が /uploads のもの)を id の順に返す", async () => {
    pm.propertyPhoto.count.mockResolvedValue(3);
    pm.buildingPhoto.count.mockResolvedValue(1);
    pm.fieldSurveyPinPhoto.count.mockResolvedValue(0);
    const counts = await (await getBackfill(new Request("http://x/api/admin/photo-thumbnails") as unknown as NextRequest)).json();
    expect(counts.data.counts).toEqual({ property: 3, building: 1, pin: 0 });
    expect(pm.propertyPhoto.count.mock.calls[0][0]).toEqual({ where: { thumbnailUrl: null, fileUrl: { startsWith: "/uploads/" } } });

    pm.propertyPhoto.findMany.mockResolvedValue([
      { id: PHOTO_ID, fileUrl: "/uploads/properties/p-1/photos/1.jpg", propertyId: "p-1" },
      { id: "22222222-2222-3333-4444-555555555555", fileUrl: "/uploads/properties/p-1/photos/%2e%2e/%2e%2e/p-9/attachments/a.jpg", propertyId: "p-1" },
    ]);
    const list = await getBackfill(new Request(`http://x/api/admin/photo-thumbnails?kind=property&after=${PHOTO_ID}`) as unknown as NextRequest);
    // 取りに行く URL は確かめた保存名から組み立て直したものだけ。置き場の外・符号化入りは null(飛ばす)
    expect((await list.json()).data.items).toEqual([
      { id: PHOTO_ID, fileUrl: "/uploads/properties/p-1/photos/1.jpg" },
      { id: "22222222-2222-3333-4444-555555555555", fileUrl: null },
    ]);
    expect(pm.propertyPhoto.findMany.mock.calls[0][0]).toMatchObject({ where: { id: { gt: PHOTO_ID } }, orderBy: { id: "asc" } });
    expect((await getBackfill(new Request("http://x/api/admin/photo-thumbnails?kind=evil") as unknown as NextRequest)).status).toBe(422);
  });

  it("★まだ無い写真にだけ付ける(保存して thumbnail_url を入れ、記録を残す)", async () => {
    pm.propertyPhoto.findUnique.mockResolvedValue({ fileUrl: "/uploads/properties/p-1/photos/1.png", thumbnailUrl: null, propertyId: "p-1" });
    pm.propertyPhoto.updateMany.mockResolvedValue({ count: 1 });
    const res = await postBackfill(backfillReq("property", PHOTO_ID));
    expect((await res.json()).data.status).toBe("saved");
    expect((storageStub.upload.mock.calls[0][1] as { key: string }).key).toBe("properties/p-1/photos/1-thumb.jpg");
    expect(pm.propertyPhoto.updateMany.mock.calls[0][0]).toEqual({
      where: { id: PHOTO_ID, thumbnailUrl: null },
      data: { thumbnailUrl: "/uploads/properties/p-1/photos/1-thumb.jpg" },
    });
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "photo_thumbnail_backfill", targetId: PHOTO_ID }));
  });

  it("★すでにサムネイルがある写真は上書きしない(保存もしない)", async () => {
    pm.buildingPhoto.findUnique.mockResolvedValue({ fileUrl: "/uploads/buildings/b-1/photos/1.jpg", thumbnailUrl: "/uploads/x-thumb.jpg", buildingId: "b-1" });
    const res = await postBackfill(backfillReq("building", PHOTO_ID));
    expect((await res.json()).data.status).toBe("skipped");
    expect(storageStub.upload).not.toHaveBeenCalled();
  });

  it("ほかの人が先に付けていたら skipped(同じ名前なのでファイルは消さない)", async () => {
    pm.fieldSurveyPinPhoto.findUnique.mockResolvedValue({ fileUrl: "/uploads/field-survey/pins/x/photos/u.jpg", thumbnailUrl: null, pinId: "x" });
    pm.fieldSurveyPinPhoto.updateMany.mockResolvedValue({ count: 0 });
    const res = await postBackfill(backfillReq("pin", PHOTO_ID));
    expect((await res.json()).data.status).toBe("skipped");
    expect(storageStub.delete).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("★元の写真がその行自身の置き場に無い行(昔の入口で他人のファイルを登録した行)には作らない(社内点検 P2)", async () => {
    pm.propertyPhoto.findUnique.mockResolvedValue({ fileUrl: "/uploads/properties/p-9/attachments/id-card.jpg", thumbnailUrl: null, propertyId: "p-1" });
    expect((await (await postBackfill(backfillReq("property", PHOTO_ID))).json()).data.status).toBe("skipped");
    pm.buildingPhoto.findUnique.mockResolvedValue({ fileUrl: "/uploads/properties/p-1/photos/1.jpg", thumbnailUrl: null, buildingId: "b-1" });
    expect((await (await postBackfill(backfillReq("building", PHOTO_ID))).json()).data.status).toBe("skipped");
    expect(storageStub.upload).not.toHaveBeenCalled();
  });

  it("作っている途中で写真そのものが消えたら、作ったサムネイルを消す(持ち主のいないファイルを残さない)", async () => {
    pm.propertyPhoto.findUnique
      .mockResolvedValueOnce({ fileUrl: "/uploads/properties/p-1/photos/1.jpg", thumbnailUrl: null, propertyId: "p-1" })
      .mockResolvedValueOnce(null);
    pm.propertyPhoto.updateMany.mockResolvedValue({ count: 0 });
    storageStub.delete.mockResolvedValue(undefined);
    expect((await (await postBackfill(backfillReq("property", PHOTO_ID))).json()).data.status).toBe("skipped");
    expect(storageStub.delete).toHaveBeenCalledWith("properties/p-1/photos/1-thumb.jpg");
  });

  it("元の写真が /uploads に無い写真は飛ばす・サムネイルが壊れていたら 422", async () => {
    pm.propertyPhoto.findUnique.mockResolvedValue({ fileUrl: "https://old.example/1.jpg", thumbnailUrl: null, propertyId: "p-1" });
    expect((await (await postBackfill(backfillReq("property", PHOTO_ID))).json()).data.status).toBe("skipped");
    pm.propertyPhoto.findUnique.mockResolvedValue({ fileUrl: "/uploads/properties/p-1/photos/1.jpg", thumbnailUrl: null, propertyId: "p-1" });
    expect((await postBackfill(backfillReq("property", PHOTO_ID, false))).status).toBe(422);
    expect((await postBackfill(backfillReq("property", "not-a-uuid"))).status).toBe(422);
  });
});
