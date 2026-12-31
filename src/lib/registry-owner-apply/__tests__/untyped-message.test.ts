/**
 * 所有者事項と分かっている謄本が無いときの断り方(2026-12-12)。
 * 種類が空の謄本があれば「種類を付ければ反映できる」と伝える(基本情報の件数と食い違わないように)。
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

vi.mock("@/lib/prisma", () => ({ default: { attachment: { findFirst: vi.fn(), count: vi.fn() } } }));
vi.mock("@/lib/storage", () => ({ getStorage: vi.fn() }));
vi.mock("@/lib/api-helpers", () => {
  class MockApiError extends Error {
    status: number; code: string;
    constructor(status: number, message: string, code = "ERROR") { super(message); this.status = status; this.code = code; }
  }
  return { ApiError: MockApiError };
});

import prisma from "@/lib/prisma";
import { loadLatestRegistryText, UNTYPED_REGISTRY_MESSAGE } from "../apply";

const pm = prisma as unknown as { attachment: { findFirst: Mock; count: Mock } };

beforeEach(() => {
  vi.clearAllMocks();
  pm.attachment.findFirst.mockResolvedValue(null);
});

describe("所有者事項の謄本が無いとき", () => {
  it("種類が空の謄本があれば、種類を付けるよう伝える(404 のまま)", async () => {
    pm.attachment.count.mockResolvedValue(1);
    await expect(loadLatestRegistryText("p-1")).rejects.toMatchObject({ status: 404, code: "REGISTRY_NOT_FOUND", message: UNTYPED_REGISTRY_MESSAGE });
    expect(pm.attachment.count.mock.calls[0][0].where).toEqual({ propertyId: "p-1", type: "registry", isDeleted: false, registryCertificateType: null });
    // 探すのは所有者事項と全部事項(2026-12-31)。種類が空の謄本は今までどおり読まない。
    expect(pm.attachment.findFirst.mock.calls[0][0].where.registryCertificateType).toEqual({ in: ["owner", "all"] });
    expect(UNTYPED_REGISTRY_MESSAGE).toContain("全部事項");
  });
  it("種類が空の謄本も無ければ、今までどおり「添付されていません」", async () => {
    pm.attachment.count.mockResolvedValue(0);
    await expect(loadLatestRegistryText("p-1")).rejects.toMatchObject({ status: 404, message: "この物件には所有者事項・全部事項の謄本が添付されていません" });
  });
  it("数えられなくても、今までどおりの文言で断る", async () => {
    pm.attachment.count.mockRejectedValue(new Error("db"));
    await expect(loadLatestRegistryText("p-1")).rejects.toMatchObject({ status: 404, message: "この物件には所有者事項・全部事項の謄本が添付されていません" });
  });
});
