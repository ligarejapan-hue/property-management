/**
 * PATCH /api/properties/[id]/attachments/[attachmentId] — 人が作った種類(2026-11-30)。
 * 作った種類を受け付ける・段階と名前は DB の種類から・使わない種類は新しく付けられない・
 * 今付いている使わない種類の保存し直しは通す・種類の行は物件のロックのあとに FOR SHARE で読み直す。
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  return { NextRequest: MockNextRequest };
});
vi.mock("@/lib/api-helpers", () => {
  class MockApiError extends Error {
    status: number; code: string;
    constructor(status: number, message: string, code = "ERROR") { super(message); this.status = status; this.code = code; }
  }
  return {
    ApiError: MockApiError,
    getApiSession: vi.fn(),
    getUserPermissions: vi.fn(),
    handleApiError: vi.fn((e: { status?: number; message?: string; code?: string }) =>
      Response.json({ error: { message: e?.message, code: e?.code } }, { status: e?.status ?? 500 })),
    apiResponse: vi.fn((data: unknown, status = 200) => Response.json(data, { status })),
  };
});
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/url-normalize", () => ({ normalizeFileUrlsInRecord: (r: unknown) => r }));
vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    attachment: { findUnique: vi.fn(), findMany: vi.fn(async () => []), update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "a", ...data })) },
    attachmentDocKind: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  db.$queryRaw = vi.fn();
  return { default: db };
});

import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { PATCH } from "../route";

const pm = prisma as unknown as {
  attachment: { findUnique: Mock; findMany: Mock; update: Mock };
  attachmentDocKind: { findUnique: Mock };
  $queryRaw: Mock;
};
const PROP = "11111111-1111-4111-8111-111111111111";
const ATT = "22222222-2222-4222-8222-222222222222";
const CODE = "custom_0123456789abcdef";

function ctx() { return { params: Promise.resolve({ id: PROP, attachmentId: ATT }) }; }
function req(body: unknown) {
  const text = JSON.stringify(body);
  return new Request("http://t/", { method: "PATCH", body: text, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) } });
}
function att(over: Record<string, unknown> = {}) {
  return {
    id: ATT, targetType: "property", targetId: PROP, isDeleted: false, type: "general",
    fileName: "x.pdf", docTitle: "売買契約書_ハマイハイライズ305_20260901.pdf", docKind: "sales_contract", createdAt: new Date(2026, 9, 23),
    property: { createdBy: "u1", assignedTo: null, buildingName: "ハマイハイライズ", roomNo: "305", address: "東京都…" },
    ...over,
  };
}
let kindRow: { id: string; code: string; name: string; stage: string; sortOrder: number; isActive: boolean } | null;
const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join("?");

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as unknown as Mock).mockResolvedValue({ id: "u1", role: "office_staff" });
  (getUserPermissions as unknown as Mock).mockResolvedValue([{ resource: "property", action: "write", granted: true }]);
  pm.attachment.findUnique.mockResolvedValue(att());
  kindRow = { id: "k1", code: CODE, name: "固定資産税の通知", stage: "pre_contract", sortOrder: 1, isActive: true };
  pm.attachmentDocKind.findUnique.mockImplementation(async () => kindRow);
  pm.$queryRaw.mockImplementation(async (...call: unknown[]) => {
    if (sqlOf(call).includes("attachment_doc_kinds")) {
      return kindRow
        ? [{ id: kindRow.id, code: kindRow.code, name: kindRow.name, stage: kindRow.stage, sort_order: kindRow.sortOrder, is_active: kindRow.isActive }]
        : [];
    }
    return [{ id: PROP }];
  });
});

describe("PATCH 添付の種類(作った種類)", () => {
  it("作った種類を付けると、段階と名前は作った種類から。確からしさは manual", async () => {
    const res = await PATCH(req({ docKind: CODE }) as never, ctx() as never);
    expect(res.status).toBe(200);
    expect(pm.attachment.update.mock.calls[0][0].data).toEqual({
      docStage: "pre_contract",
      docKind: CODE,
      docTitle: "固定資産税の通知_ハマイハイライズ305_20260901.pdf",
      docConfidence: "manual",
    });
  });

  it("種類の行は、物件の行をロックしたあとに FOR SHARE で読み直す(名前を直している途中なら新しい名前で付ける)", async () => {
    pm.attachmentDocKind.findUnique.mockResolvedValueOnce({ ...kindRow, name: "古い名前" });
    await PATCH(req({ docKind: CODE }) as never, ctx() as never);
    const sqls = pm.$queryRaw.mock.calls.map(sqlOf);
    const propertyLock = sqls.findIndex((s) => s.includes("FROM properties"));
    const kindLock = sqls.findIndex((s) => s.includes("attachment_doc_kinds"));
    expect(propertyLock).toBeGreaterThanOrEqual(0);
    expect(kindLock).toBeGreaterThan(propertyLock);
    expect(sqls[kindLock]).toContain("FOR SHARE");
    expect(pm.attachment.update.mock.calls[0][0].data.docTitle).toBe("固定資産税の通知_ハマイハイライズ305_20260901.pdf");
  });

  it("使わない種類は新しく付けられない → 422・更新しない", async () => {
    kindRow = { ...kindRow!, isActive: false };
    const res = await PATCH(req({ docKind: CODE }) as never, ctx() as never);
    expect(res.status).toBe(422);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });

  it("ロックのあいだに使わないにされた → 422・更新しない", async () => {
    pm.attachmentDocKind.findUnique.mockResolvedValueOnce({ ...kindRow });
    kindRow = { ...kindRow!, isActive: false };
    const res = await PATCH(req({ docKind: CODE }) as never, ctx() as never);
    expect(res.status).toBe(422);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });

  it("今付いている使わない種類の保存し直し(「確定」)は通す", async () => {
    kindRow = { ...kindRow!, isActive: false };
    pm.attachment.findUnique.mockResolvedValue(att({ docKind: CODE, docTitle: "固定資産税の通知_ハマイハイライズ305_20260901.pdf" }));
    const res = await PATCH(req({ docKind: CODE }) as never, ctx() as never);
    expect(res.status).toBe(200);
    expect(pm.attachment.update.mock.calls[0][0].data.docKind).toBe(CODE);
  });

  it("無い code(custom_ でも DB に無い) → 422", async () => {
    kindRow = null;
    const res = await PATCH(req({ docKind: CODE }) as never, ctx() as never);
    expect(res.status).toBe(422);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });
});
