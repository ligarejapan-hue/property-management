import { vi, describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 画面の動きの改善 P7(M61): 物件の写真の向きを直す(2026-12-24 発注者承認)。

vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  return { NextRequest: MockNextRequest };
});

const h = vi.hoisted(() => {
  class MockApiError extends Error {
    status: number;
    code: string;
    constructor(s: number, m: string, c = "ERROR") {
      super(m);
      this.status = s;
      this.code = c;
    }
  }
  const state = {
    canWrite: true,
    inScope: true,
    photo: null as Record<string, unknown> | null,
    applied: 1,
    designs: [] as Array<{ id: string; document: unknown; updatedAt?: Date }>,
    thumb: null as string | null,
  };
  const keyFromUrl = (u: string | null | undefined) => (typeof u === "string" && u.startsWith("/uploads/") ? u.slice("/uploads/".length) : null);
  return {
    MockApiError,
    state,
    keyFromUrl,
    upload: vi.fn(async (_b: Buffer, o: { key: string }) => ({ url: `/uploads/${o.key}`, key: o.key })),
    del: vi.fn(async () => undefined),
    updateMany: vi.fn(async () => ({ count: state.applied })),
    designUpdate: vi.fn(async () => ({ count: 1 })),
    lock: vi.fn(async () => undefined),
    audit: vi.fn(async () => undefined),
    stillReferenced: vi.fn<(k: string) => Promise<boolean>>(async () => false),
  };
});

vi.mock("@/lib/api-helpers", () => ({
  ApiError: h.MockApiError,
  getApiSession: vi.fn(async () => ({ id: "u1", role: "admin" })),
  getUserPermissions: vi.fn(async () => []),
  apiResponse: (b: unknown, s = 200) => Response.json(b, { status: s }),
  handleApiError: (e: unknown) => {
    const x = e as { status?: unknown; code?: unknown; message?: string };
    if (typeof x?.status === "number") return Response.json({ error: { code: x.code, message: x.message } }, { status: x.status });
    return Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
  },
}));
vi.mock("@/lib/permissions", () => ({ hasPermission: () => h.state.canWrite }));
vi.mock("@/lib/property-access", () => ({ canAccessPropertyRecord: () => h.state.inScope }));
vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRecordForWrite: h.lock }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: h.audit }));
vi.mock("@/lib/attachment-cleanup", () => ({ isStorageKeyStillReferenced: h.stillReferenced }));
vi.mock("@/lib/storage", () => ({
  getStorage: () => ({ keyFromUrl: h.keyFromUrl, upload: h.upload, delete: h.del }),
  validateFile: (size: number) => (size > 8 * 1024 * 1024 ? "大きすぎます" : null),
  ALLOWED_PHOTO_MIMES: new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]),
}));
vi.mock("@/lib/photo-thumbnail-server", async (orig) => {
  const actual = await orig<typeof import("@/lib/photo-thumbnail-server")>();
  return { ...actual, storeUploadedThumbnail: vi.fn(async () => h.state.thumb) };
});
vi.mock("@/lib/prisma", () => {
  const tx = {
    propertyPhoto: {
      updateMany: h.updateMany,
      findUnique: vi.fn(async () => ({ ...h.state.photo, fileUrl: "/uploads/new", photographer: { id: "u1", name: "x" } })),
    },
    salesSheetDesign: { findMany: vi.fn(async () => h.state.designs), updateMany: h.designUpdate },
  };
  return {
    default: {
      propertyPhoto: { findUnique: vi.fn(async () => h.state.photo) },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});

import { POST } from "@/app/api/properties/[id]/photos/[photoId]/rotate/route";
import {
  extensionForPhotoMime,
  isRotateDirection,
  rotatedCanvasSize,
  rotationDegrees,
  rotationOutputMime,
} from "@/lib/photo-rotate";
import { replaceDocumentImageSrc } from "@/lib/sales-sheet/replace-image-src";

const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const PROP = "11111111-1111-4111-8111-111111111111";
const OLD = `/uploads/properties/${PROP}/photos/1-a.jpg`;
const OLD_THUMB = `/uploads/properties/${PROP}/photos/1-a-thumb.jpg`;

function req(fields: Record<string, string | Blob>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new Request("http://x/api", { method: "POST", body: fd }) as unknown as Parameters<typeof POST>[0];
}
const SAVED_AT = new Date("2026-12-24T01:00:00Z");
const params = { params: Promise.resolve({ id: PROP, photoId: "ph1" }) };
const jpeg = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], { type: "image/jpeg" });

beforeEach(() => {
  h.state.canWrite = true;
  h.state.inScope = true;
  h.state.applied = 1;
  h.state.designs = [];
  h.state.thumb = null;
  h.state.photo = {
    id: "ph1", propertyId: PROP, fileUrl: OLD, thumbnailUrl: OLD_THUMB, fileName: "IMG.jpg", mimeType: "image/jpeg",
    property: { createdBy: "u1", assignedTo: null },
  };
  for (const f of [h.upload, h.del, h.updateMany, h.designUpdate, h.lock, h.audit, h.stillReferenced]) f.mockClear();
  h.stillReferenced.mockImplementation(async () => false);
});

describe("回し方の決まり", () => {
  it("向きと度・形式・拡張子・縦横", () => {
    expect(rotationDegrees("right")).toBe(90);
    expect(rotationDegrees("left")).toBe(270);
    expect(isRotateDirection("left")).toBe(true);
    expect(isRotateDirection("up")).toBe(false);
    expect(rotationOutputMime("image/png")).toBe("image/png");
    expect(rotationOutputMime("image/webp")).toBe("image/webp");
    expect(rotationOutputMime("image/heic")).toBe("image/jpeg");
    expect(rotationOutputMime(undefined)).toBe("image/jpeg");
    expect(extensionForPhotoMime("image/png")).toBe("png");
    expect(extensionForPhotoMime("image/jpeg")).toBe("jpg");
    expect(rotatedCanvasSize(4000, 3000)).toEqual({ width: 3000, height: 4000 });
  });
});

describe("販売図面の同じ写真を新しいほうへ", () => {
  const map = new Map([["properties/p/photos/1-a.jpg", "/uploads/properties/p/photos/2-b.jpg"]]);
  it("同じファイルを指す画像だけ替える・ほかは触らない", () => {
    const doc = {
      page: { w: 1 },
      elements: [
        { type: "image", id: "e1", src: "/uploads/properties/p/photos/1-a.jpg", x: 1 },
        { type: "image", id: "e2", src: "/uploads/properties/p/photos/9-z.jpg" },
        { type: "image", id: "e3", src: "data:image/png;base64,AAAA" },
        { type: "text", id: "e4", text: "/uploads/properties/p/photos/1-a.jpg" },
      ],
    };
    const r = replaceDocumentImageSrc(doc, map, h.keyFromUrl);
    expect(r.changed).toBe(true);
    const els = (r.document as typeof doc).elements;
    expect(els[0]).toEqual({ type: "image", id: "e1", src: "/uploads/properties/p/photos/2-b.jpg", x: 1 });
    expect(els[1]).toBe(doc.elements[1]);
    expect(els[2]).toBe(doc.elements[2]);
    expect(els[3]).toBe(doc.elements[3]);
    expect((r.document as typeof doc).page).toBe(doc.page);
  });
  it("替えるものが無ければそのまま(保存し直さない)", () => {
    const doc = { elements: [{ type: "image", src: "/uploads/other.jpg" }] };
    expect(replaceDocumentImageSrc(doc, map, h.keyFromUrl)).toEqual({ changed: false, document: doc });
    expect(replaceDocumentImageSrc(null, map, h.keyFromUrl).changed).toBe(false);
    expect(replaceDocumentImageSrc({ elements: "x" }, map, h.keyFromUrl).changed).toBe(false);
  });
});

describe("写真の向きを直す窓口", () => {
  const ok = () => req({ direction: "right", expectedFileUrl: OLD, file: jpeg() });

  it("物件の編集権限が無ければ 403・何も置かない", async () => {
    h.state.canWrite = false;
    expect((await POST(ok(), params)).status).toBe(403);
    expect(h.upload).not.toHaveBeenCalled();
  });
  it("現地担当の担当外の物件は 403", async () => {
    h.state.inScope = false;
    expect((await POST(ok(), params)).status).toBe(403);
    expect(h.upload).not.toHaveBeenCalled();
  });
  it("ほかの物件の写真は 404", async () => {
    h.state.photo = { ...h.state.photo!, propertyId: "other" };
    expect((await POST(ok(), params)).status).toBe(404);
  });
  it("回す前のファイルが今と違えば 409・何も置かない", async () => {
    const res = await POST(req({ direction: "right", expectedFileUrl: "/uploads/properties/x/photos/old.jpg", file: jpeg() }), params);
    expect(res.status).toBe(409);
    expect(h.upload).not.toHaveBeenCalled();
  });
  it("向きが正しくない・形式が違えば 422", async () => {
    expect((await POST(req({ direction: "up", expectedFileUrl: OLD, file: jpeg() }), params)).status).toBe(422);
    const gif = new Blob([new Uint8Array([0x47, 0x49, 0x46])], { type: "image/gif" });
    expect((await POST(req({ direction: "left", expectedFileUrl: OLD, file: gif }), params)).status).toBe(422);
    expect(h.upload).not.toHaveBeenCalled();
  });
  it("新しい保存名で置き、行を差し替え、販売図面の同じ写真も替え、そのあとで古いファイルを消す", async () => {
    h.state.designs = [
      { id: "d1", document: { elements: [{ type: "image", src: OLD }] }, updatedAt: SAVED_AT },
      { id: "d2", document: { elements: [{ type: "image", src: "/uploads/properties/x/photos/other.jpg" }] } },
    ];
    const res = await POST(ok(), params);
    expect(res.status).toBe(200);
    const upKey = (h.upload.mock.calls[0] as unknown as [Buffer, { key: string }])[1].key;
    expect(upKey).toMatch(new RegExp(`^properties/${PROP}/photos/\\d+-[0-9a-f-]{36}\\.jpg$`));
    expect(upKey).not.toBe(h.keyFromUrl(OLD));
    expect(h.lock).toHaveBeenCalledTimes(1);
    const um = (h.updateMany.mock.calls[0] as unknown as [{ where: Record<string, unknown>; data: Record<string, unknown> }])[0];
    expect(um.where).toEqual({ id: "ph1", propertyId: PROP, fileUrl: OLD });
    expect(um.data.fileUrl).toBe(`/uploads/${upKey}`);
    expect(um.data.mimeType).toBe("image/jpeg");
    expect(h.designUpdate).toHaveBeenCalledTimes(1);
    const du = (h.designUpdate.mock.calls[0] as unknown as [{ where: Record<string, unknown>; data: { document: { elements: { src: string }[] }; updatedBy: string } }])[0];
    // 販売図面の保存と同じ「最後に保存した時刻」の確かめで書く。
    expect(du.where).toEqual({ id: "d1", propertyId: PROP, updatedAt: SAVED_AT });
    expect(du.data.document.elements[0].src).toBe(`/uploads/${upKey}`);
    expect(du.data.updatedBy).toBe("u1");
    const deleted = h.del.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(deleted.sort()).toEqual([h.keyFromUrl(OLD), h.keyFromUrl(OLD_THUMB)].sort());
    // 古いファイルを消すのは差し替えのあと。
    expect(h.del.mock.invocationCallOrder[0]).toBeGreaterThan(h.updateMany.mock.invocationCallOrder[0]);
    const audit = (h.audit.mock.calls[0] as unknown as [{ action: string; detail: Record<string, unknown> }])[0];
    expect(audit.action).toBe("photo_rotate");
    expect(audit.detail).toEqual({ propertyId: PROP, degrees: 90, salesSheets: 1 });
  });
  it("販売図面がちょうどほかで保存されていたら 409・回すのを全部取りやめる(新しいファイルを片付け、古いファイルは消さない)", async () => {
    h.state.designs = [{ id: "d1", document: { elements: [{ type: "image", src: OLD }] }, updatedAt: SAVED_AT }];
    h.designUpdate.mockResolvedValueOnce({ count: 0 });
    const res = await POST(ok(), params);
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toContain("販売図面");
    const upKey = (h.upload.mock.calls[0] as unknown as [Buffer, { key: string }])[1].key;
    const deleted = h.del.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(deleted).toContain(upKey);
    expect(deleted).not.toContain(h.keyFromUrl(OLD));
    expect(h.audit).not.toHaveBeenCalled();
  });
  it("写真の置き場の外(ほかの書類など)を指す古い登録の写真は回さない=何も置かず何も消さない", async () => {
    for (const foreign of [
      "/uploads/deals/d1/documents/contract.pdf",
      `/uploads/properties/other-${PROP}/photos/1-a.jpg`,
      `/uploads/properties/${PROP}/attachments/1-a.jpg`,
      `/uploads/properties/${PROP}/photos/../attachments/x.jpg`,
    ]) {
      h.state.photo = { ...h.state.photo!, fileUrl: foreign, thumbnailUrl: null };
      const res = await POST(req({ direction: "right", expectedFileUrl: foreign, file: jpeg() }), params);
      expect(res.status).toBe(422);
    }
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.updateMany).not.toHaveBeenCalled();
    expect(h.del).not.toHaveBeenCalled();
  });
  it("古いファイルをほかの記録がまだ指していれば消さない(使っていない方だけ消す)", async () => {
    h.stillReferenced.mockImplementation(async (k: string) => k === h.keyFromUrl(OLD));
    const res = await POST(ok(), params);
    expect(res.status).toBe(200);
    const deleted = h.del.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(deleted).not.toContain(h.keyFromUrl(OLD));
    expect(deleted).toContain(h.keyFromUrl(OLD_THUMB));
    // 確かめるのは差し替えたあと(この写真の行はもう新しいファイルを指している)。
    expect(h.stillReferenced.mock.invocationCallOrder[0]).toBeGreaterThan(h.updateMany.mock.invocationCallOrder[0]);
  });
  it("途中でほかの人が回していたら 409・新しく置いたファイルを片付け、古いファイルは消さない", async () => {
    h.state.applied = 0;
    h.state.thumb = "/uploads/whatever";
    const res = await POST(ok(), params);
    expect(res.status).toBe(409);
    const upKey = (h.upload.mock.calls[0] as unknown as [Buffer, { key: string }])[1].key;
    const deleted = h.del.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(deleted).toContain(upKey);
    expect(deleted).toContain(upKey.replace(/\.jpg$/, "-thumb.jpg"));
    expect(deleted).not.toContain(h.keyFromUrl(OLD));
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("画面と動き", () => {
  it("写真タブに左へ・右へ回すボタンと、回している間の向き", () => {
    const tab = code("src/components/properties/photo-tab.tsx");
    expect(tab).toContain('title={dir === "left" ? "左へ回す" : "右へ回す"}');
    expect(tab).toContain("data-pm-rotate={rotating?.id === photo.id ? rotating.direction : undefined}");
    expect(tab).toContain("key={usableThumbnailUrl(photo.thumbnailUrl) ?? url}");
  });
  it("回す動きは視差効果を減らす人には出さない(0.2秒)", () => {
    const css = code("src/app/globals.css");
    expect(css).toContain("--pm-dur-rotate: 200ms;");
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\n  \.pm-photo-rotate \{\n    transition: transform var\(--pm-dur-rotate\) var\(--ease-out-soft\);/);
    expect(css).toMatch(/\[data-pm-rotate="right"\] \{\n  transform: rotate\(90deg\);/);
  });
  it("監査ログの画面に名前がある", () => {
    expect(code("src/app/(dashboard)/admin/audit-logs/page.tsx")).toContain('photo_rotate: "写真の向きを直した"');
  });
});
