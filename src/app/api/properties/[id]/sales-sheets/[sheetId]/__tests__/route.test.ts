import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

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
    parseJsonBody: vi.fn(async (req: Request) => {
      const text = await req.text();
      if (!text.trim()) return {};
      return JSON.parse(text);
    }),
    handleApiError: vi.fn((e: unknown) => {
      const err = e as { status?: number; message?: string; code?: string; issues?: unknown[] };
      if (typeof err?.status === "number") {
        return Response.json({ error: { message: err.message, code: err.code } }, { status: err.status });
      }
      if (Array.isArray(err?.issues)) {
        return Response.json({ error: { message: "invalid input", code: "VALIDATION_ERROR" } }, { status: 422 });
      }
      return Response.json({ error: { message: "internal", code: "INTERNAL_ERROR" } }, { status: 500 });
    }),
  };
});

vi.mock("@/lib/permissions", () => ({
  hasPermission: vi.fn(
    (perms: { resource: string; action: string; granted: boolean }[], resource: string, action: string) =>
      perms.some((p) => p.resource === resource && p.action === action && p.granted),
  ),
}));

vi.mock("@/lib/property-access", () => ({
  canAccessPropertyRecord: vi.fn(
    (session: { id: string; role: string }, property: { createdBy: string; assignedTo: string | null }) => {
      if (session.role !== "field_staff") return true;
      return property.createdBy === session.id || property.assignedTo === session.id;
    },
  ),
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    property: {
      findUnique: vi.fn(async () => ({ id: "p1", createdBy: "u1", assignedTo: null })),
    },
    // 画面の動きの改善 M61: 写真の確かめから書き込みまでを物件行の鍵の下で行う(取引に渡すのは目印だけ)。
    $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb({ __tx: true })),
  },
}));

vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRecordForWrite: vi.fn(async () => undefined) }));

vi.mock("@/lib/sales-sheet/design-service", () => ({
  getDesign: vi.fn(),
  updateDesign: vi.fn(),
  deleteDesign: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));

import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import prisma from "@/lib/prisma";
import { getDesign, updateDesign, deleteDesign } from "@/lib/sales-sheet/design-service";
import { writeAuditLog } from "@/lib/audit";
import { GET, PUT, DELETE } from "../route";

type PrismaMock = { property: { findUnique: Mock } };
const pm = prisma as unknown as PrismaMock;

const VALID_DOCUMENT = {
  page: { width: 297, height: 210, orientation: "landscape" },
  theme: { fontFamily: "sans-serif", accentColor: "#000000" },
  elements: [],
};

const NOW = new Date("2024-01-15T10:00:00.000Z");

const MOCK_DESIGN = {
  id: "sheet-1",
  propertyId: "p1",
  title: "テスト図面",
  document: VALID_DOCUMENT,
  createdAt: NOW,
  updatedAt: NOW,
  thumbnailUrl: null,
  templateId: null,
  createdBy: "u1",
  updatedBy: "u1",
};

function makeReq(method: string, body?: unknown) {
  return new Request(`http://localhost/api/properties/p1/sales-sheets/sheet-1`, {
    method,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

const ctx = { params: Promise.resolve({ id: "p1", sheetId: "sheet-1" }) };

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as unknown as Mock).mockResolvedValue({ id: "u1", role: "admin" });
  (getUserPermissions as unknown as Mock).mockResolvedValue([
    { resource: "property", action: "read", granted: true },
    { resource: "property", action: "write", granted: true },
  ]);
  pm.property.findUnique.mockResolvedValue({ id: "p1", createdBy: "u1", assignedTo: null });
  (getDesign as unknown as Mock).mockResolvedValue(MOCK_DESIGN);
  (updateDesign as unknown as Mock).mockResolvedValue({ ok: true, design: { ...MOCK_DESIGN, updatedAt: new Date("2024-01-15T11:00:00.000Z") } });
  (deleteDesign as unknown as Mock).mockResolvedValue(true);
});

// ─── GET [sheetId] ───────────────────────────────────────────────────────────

describe("GET /sales-sheets/[sheetId]", () => {
  it("セッションなしは401", async () => {
    (getApiSession as unknown as Mock).mockRejectedValue(
      Object.assign(new Error("認証が必要です"), { status: 401, code: "UNAUTHORIZED" }),
    );
    const res = await GET(makeReq("GET"), ctx);
    expect(res.status).toBe(401);
  });

  it("property:read 権限なしは403", async () => {
    (getUserPermissions as unknown as Mock).mockResolvedValue([]);
    const res = await GET(makeReq("GET"), ctx);
    expect(res.status).toBe(403);
  });

  it("物件が存在しない場合は404", async () => {
    pm.property.findUnique.mockResolvedValue(null);
    const res = await GET(makeReq("GET"), ctx);
    expect(res.status).toBe(404);
  });

  it("field_staff が他人の物件にアクセスすると403", async () => {
    (getApiSession as unknown as Mock).mockResolvedValue({ id: "other", role: "field_staff" });
    const res = await GET(makeReq("GET"), ctx);
    expect(res.status).toBe(403);
  });

  it("設計が存在しない場合（または物件スコープ外）は404", async () => {
    (getDesign as unknown as Mock).mockResolvedValue(null);
    const res = await GET(makeReq("GET"), ctx);
    expect(res.status).toBe(404);
  });

  it("正常時は設計データを返す (200)", async () => {
    const res = await GET(makeReq("GET"), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe("sheet-1");
    expect(body.title).toBe("テスト図面");
    expect(body.document).toBeDefined();
  });

  it("getDesign に propertyId と sheetId を渡す", async () => {
    await GET(makeReq("GET"), ctx);
    expect(getDesign).toHaveBeenCalledWith("p1", "sheet-1");
  });

  it("破損した DB document は raw JSON を返さず 422 で安全に失敗する（read 境界 parse）", async () => {
    // 古いバグ・手動修復・partial deploy 等で不正 JSON が保存されていたケース。
    (getDesign as unknown as Mock).mockResolvedValue({ ...MOCK_DESIGN, document: { bad: "data" } });
    const res = await GET(makeReq("GET"), ctx);
    expect(res.status).toBe(422);
    const body = await res.json();
    // 壊れた document を raw で echo しない（検証エラーの一般メッセージのみ）。
    expect(JSON.stringify(body)).not.toContain("bad");
  });
});

// ─── PUT [sheetId] ───────────────────────────────────────────────────────────

describe("PUT /sales-sheets/[sheetId]", () => {
  const validPatch = { document: VALID_DOCUMENT, expectedUpdatedAt: NOW.toISOString() };

  it("セッションなしは401", async () => {
    (getApiSession as unknown as Mock).mockRejectedValue(
      Object.assign(new Error("認証が必要です"), { status: 401, code: "UNAUTHORIZED" }),
    );
    const res = await PUT(makeReq("PUT", validPatch), ctx);
    expect(res.status).toBe(401);
  });

  it("property:write 権限なしは403", async () => {
    (getUserPermissions as unknown as Mock).mockResolvedValue([
      { resource: "property", action: "read", granted: true },
    ]);
    const res = await PUT(makeReq("PUT", validPatch), ctx);
    expect(res.status).toBe(403);
  });

  it("物件が存在しない場合は404", async () => {
    pm.property.findUnique.mockResolvedValue(null);
    const res = await PUT(makeReq("PUT", validPatch), ctx);
    expect(res.status).toBe(404);
  });

  it("field_staff が他人の物件にアクセスすると403", async () => {
    (getApiSession as unknown as Mock).mockResolvedValue({ id: "other", role: "field_staff" });
    const res = await PUT(makeReq("PUT", validPatch), ctx);
    expect(res.status).toBe(403);
  });

  it("設計が存在しない場合は404 (not_found)", async () => {
    (updateDesign as unknown as Mock).mockResolvedValue({ ok: false, reason: "not_found" });
    const res = await PUT(makeReq("PUT", validPatch), ctx);
    expect(res.status).toBe(404);
  });

  it("楽観ロック競合は409 (conflict)", async () => {
    (updateDesign as unknown as Mock).mockResolvedValue({ ok: false, reason: "conflict" });
    const res = await PUT(makeReq("PUT", validPatch), ctx);
    expect(res.status).toBe(409);
  });

  it("document 不正のとき422", async () => {
    (updateDesign as unknown as Mock).mockRejectedValue(
      Object.assign(new Error("invalid document"), {
        issues: [{ path: ["page"], message: "Required" }],
      }),
    );
    const res = await PUT(makeReq("PUT", { document: {}, expectedUpdatedAt: NOW.toISOString() }), ctx);
    expect(res.status).toBe(422);
  });

  it("expectedUpdatedAt が未指定のとき422", async () => {
    const res = await PUT(makeReq("PUT", { document: VALID_DOCUMENT }), ctx);
    expect(res.status).toBe(422);
  });

  it("正常時は200と { updatedAt } を返す", async () => {
    const res = await PUT(makeReq("PUT", validPatch), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.updatedAt).toBeDefined();
  });

  it("updateDesign に正しい引数を渡す", async () => {
    await PUT(makeReq("PUT", { title: "新タイトル", document: VALID_DOCUMENT, expectedUpdatedAt: NOW.toISOString() }), ctx);
    expect(updateDesign).toHaveBeenCalledWith(
      "p1",
      "sheet-1",
      expect.objectContaining({
        title: "新タイトル",
        document: VALID_DOCUMENT,
        expectedUpdatedAt: NOW.toISOString(),
      }),
      "u1",
      { __tx: true },
    );
  });

  it("画面の動きの改善 M61: 物件行の鍵を取ってから、その取引の中で書く(写真の向きを直す処理と重ならない)", async () => {
    const { lockPropertyRecordForWrite } = await import("@/lib/property-record-guard");
    await PUT(makeReq("PUT", { title: "新タイトル", document: VALID_DOCUMENT, expectedUpdatedAt: NOW.toISOString() }), ctx);
    const lock = lockPropertyRecordForWrite as unknown as Mock;
    expect(lock).toHaveBeenCalledWith({ __tx: true }, "p1", expect.objectContaining({ id: "u1" }));
    expect(lock.mock.invocationCallOrder[0]).toBeLessThan((updateDesign as unknown as Mock).mock.invocationCallOrder[0]);
  });

  it("更新成功時に AuditLog を1件記録する（非PIIメタのみ）", async () => {
    await PUT(makeReq("PUT", validPatch), ctx);
    expect(writeAuditLog).toHaveBeenCalledTimes(1);
    const arg = (writeAuditLog as unknown as Mock).mock.calls[0][0];
    expect(arg).toMatchObject({
      userId: "u1",
      action: "sales_sheet_design_update",
      targetTable: "sales_sheet_designs",
      targetId: "sheet-1",
      detail: { propertyId: "p1" },
    });
    // document 本文・画像 key/URL を detail に含めない（propertyId のみ）。
    expect(Object.keys(arg.detail as object)).toEqual(["propertyId"]);
  });

  it("競合(409)時は AuditLog を記録しない", async () => {
    (updateDesign as unknown as Mock).mockResolvedValue({ ok: false, reason: "conflict" });
    await PUT(makeReq("PUT", validPatch), ctx);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
});

// ─── DELETE [sheetId] ────────────────────────────────────────────────────────

describe("DELETE /sales-sheets/[sheetId]", () => {
  it("セッションなしは401", async () => {
    (getApiSession as unknown as Mock).mockRejectedValue(
      Object.assign(new Error("認証が必要です"), { status: 401, code: "UNAUTHORIZED" }),
    );
    const res = await DELETE(makeReq("DELETE"), ctx);
    expect(res.status).toBe(401);
  });

  it("property:write 権限なしは403", async () => {
    (getUserPermissions as unknown as Mock).mockResolvedValue([
      { resource: "property", action: "read", granted: true },
    ]);
    const res = await DELETE(makeReq("DELETE"), ctx);
    expect(res.status).toBe(403);
  });

  it("物件が存在しない場合は404", async () => {
    pm.property.findUnique.mockResolvedValue(null);
    const res = await DELETE(makeReq("DELETE"), ctx);
    expect(res.status).toBe(404);
  });

  it("field_staff が他人の物件にアクセスすると403", async () => {
    (getApiSession as unknown as Mock).mockResolvedValue({ id: "other", role: "field_staff" });
    const res = await DELETE(makeReq("DELETE"), ctx);
    expect(res.status).toBe(403);
  });

  it("設計が存在しない場合は404", async () => {
    (deleteDesign as unknown as Mock).mockResolvedValue(false);
    const res = await DELETE(makeReq("DELETE"), ctx);
    expect(res.status).toBe(404);
  });

  it("正常削除は204を返す", async () => {
    const res = await DELETE(makeReq("DELETE"), ctx);
    expect(res.status).toBe(204);
  });

  it("deleteDesign に propertyId と sheetId を渡す", async () => {
    await DELETE(makeReq("DELETE"), ctx);
    expect(deleteDesign).toHaveBeenCalledWith("p1", "sheet-1");
  });

  it("削除成功時に AuditLog を1件記録する（非PIIメタのみ）", async () => {
    await DELETE(makeReq("DELETE"), ctx);
    expect(writeAuditLog).toHaveBeenCalledTimes(1);
    const arg = (writeAuditLog as unknown as Mock).mock.calls[0][0];
    expect(arg).toMatchObject({
      userId: "u1",
      action: "sales_sheet_design_delete",
      targetTable: "sales_sheet_designs",
      targetId: "sheet-1",
      detail: { propertyId: "p1" },
    });
    expect(Object.keys(arg.detail as object)).toEqual(["propertyId"]);
  });

  it("削除対象なし(404)では AuditLog を記録しない（存在情報を出さない）", async () => {
    (deleteDesign as unknown as Mock).mockResolvedValue(false);
    await DELETE(makeReq("DELETE"), ctx);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
});
