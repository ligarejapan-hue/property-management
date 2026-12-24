import { vi, describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 画面の動きの改善 P7(M61・@codex #909 P2): 販売図面の保存・作成は物件行の鍵を持った取引の中で写真を確かめる。
// そのとき別の接続を取りに行かない(接続が尽きると、鍵を持ったまま待ち続ける)=確かめにも取引を渡す。

const h = vi.hoisted(() => ({
  authorize: vi.fn(async () => "ok"),
  owned: vi.fn(async () => true),
}));
vi.mock("@/lib/uploads-authorization", () => ({
  authorizeUploadAccess: h.authorize,
  isUploadKeyOwnedByProperty: h.owned,
}));
vi.mock("@/lib/storage", () => ({
  getStorage: () => ({ keyFromUrl: (u: string) => (u.startsWith("/uploads/") ? u.slice(9) : null) }),
}));

import { assertDocumentImagesAuthorized, isImageKeyAuthorizedForProperty } from "@/lib/sales-sheet/authorize-document-images";

const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const ctx = { session: { id: "u1", role: "admin" } as never, permissions: [], propertyId: "p1" };

beforeEach(() => {
  h.authorize.mockClear();
  h.owned.mockClear();
});

describe("写真の確かめに取引を渡す", () => {
  it("取引を渡したら、認可と持ち主の確かめの両方がその取引で読む", async () => {
    const tx = { __tx: true } as never;
    expect(await isImageKeyAuthorizedForProperty("properties/p1/photos/a.jpg", { ...ctx, db: tx })).toBe(true);
    expect((h.authorize.mock.calls[0] as unknown as [{ prisma: unknown }])[0].prisma).toBe(tx);
    expect((h.owned.mock.calls[0] as unknown as unknown[])[2]).toBe(tx);
  });
  it("渡さなければ今までどおり(既定の接続)", async () => {
    await isImageKeyAuthorizedForProperty("properties/p1/photos/a.jpg", ctx);
    expect((h.authorize.mock.calls[0] as unknown as [{ prisma: unknown }])[0].prisma).toBeUndefined();
    expect((h.owned.mock.calls[0] as unknown as unknown[])[2]).toBeUndefined();
  });
  it("図面の中の画像の確かめでも取引を使う", async () => {
    const tx = { __tx: true } as never;
    const doc = { elements: [{ type: "image", id: "e1", src: "/uploads/properties/p1/photos/a.jpg" }] } as never;
    await assertDocumentImagesAuthorized(doc, { ...ctx, db: tx });
    expect((h.authorize.mock.calls[0] as unknown as [{ prisma: unknown }])[0].prisma).toBe(tx);
  });
  it("保存(PUT)と作成(POST)は、鍵を取った取引をそのまま確かめに渡す", () => {
    const put = code("src/app/api/properties/[id]/sales-sheets/[sheetId]/route.ts");
    const post = code("src/app/api/properties/[id]/sales-sheets/route.ts");
    for (const src of [put, post]) {
      expect(src).toContain("await lockPropertyRecordForWrite(tx, id, session);");
      expect(src).toContain("assertDocumentImagesAuthorized(document, { session, permissions, propertyId: id, db: tx })");
    }
  });
});
