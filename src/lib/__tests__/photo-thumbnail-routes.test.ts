/**
 * サムネイル(2026-12-03 発注者 案A)の API。
 * - 写真を上げる入口(物件・棟)は、ブラウザが送った thumbnail を元の写真の隣に保存して thumbnail_url に入れる。
 *   無い・使えないときは元の写真だけで保存する。古い「URL だけを登録する」入口の thumbnailUrl は受け取らない。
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

  it("★古い「URL だけを登録する」入口は閉じた=JSON は 415 で何も登録しない(2026-12-25)", async () => {
    for (const body of [
      { url: "/uploads/properties/p-1/photos/1.jpg", thumbnailUrl: "/uploads/properties/p-9/photos/9-thumb.jpg" },
      { fileUrl: "https://example.com/outside.jpg" },
    ]) {
      const req = new Request("http://x/api/properties/p-1/photos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }) as unknown as NextRequest;
      const res = await postPropertyPhoto(req, params("p-1"));
      expect(res.status).toBe(415);
    }
    // 文字だけ(text/plain)も同じ
    const bare = new Request("http://x/api/properties/p-1/photos", { method: "POST", body: "x" }) as unknown as NextRequest;
    expect((await postPropertyPhoto(bare, params("p-1"))).status).toBe(415);
    expect(pm.propertyPhoto.create).not.toHaveBeenCalled();
  });

  it("★棟の写真も同じ", async () => {
    const res = await postBuildingPhoto(photoReq("http://x/api/buildings/b-1/photos", true), params("b-1"));
    expect(res.status).toBe(201);
    const keys = storageStub.upload.mock.calls.map((c) => (c[1] as { key: string }).key);
    expect(keys[1]).toBe(keys[0].replace(/\.jpg$/, "-thumb.jpg"));
    expect((pm.buildingPhoto.create.mock.calls[0][0].data as { thumbnailUrl: string }).thumbnailUrl).toBe(`/uploads/${keys[1]}`);
  });
});
