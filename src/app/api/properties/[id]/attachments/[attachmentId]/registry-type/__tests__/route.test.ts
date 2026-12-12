/**
 * PATCH /api/properties/[id]/attachments/[attachmentId]/registry-type — 種類が空の謄本に人が種類を付ける。
 * 権限(物件の編集+謄本を見る)・404・謄本でない 422・付いている種類は直さない 409(ロックの中で読み直す)・監査に名前を出さない。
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
    handleApiError: vi.fn((e: { status?: number; message?: string; code?: string; name?: string }) =>
      Response.json({ error: { message: e?.message, code: e?.code ?? e?.name } }, { status: e?.status ?? (e?.name === "ZodError" ? 422 : 500) })),
    apiResponse: vi.fn((data: unknown, status = 200) => Response.json(data, { status })),
  };
});
const { writeAuditLog } = vi.hoisted(() => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/audit", () => ({ writeAuditLog }));
vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    attachment: { findUnique: vi.fn(), update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "a", ...data })) },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  db.$queryRaw = vi.fn(async () => [{ id: "p" }]);
  return { default: db };
});

import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { PATCH } from "../route";

const pm = prisma as unknown as { attachment: { findUnique: Mock; update: Mock }; $queryRaw: Mock };
const PROP = "11111111-1111-4111-8111-111111111111";
const ATT = "22222222-2222-4222-8222-222222222222";
const PERMS = [
  { resource: "property", action: "write", granted: true },
  { resource: "registry_pdf", action: "preview", granted: true },
];

function ctx() { return { params: Promise.resolve({ id: PROP, attachmentId: ATT }) }; }
function req(body: unknown) {
  const text = JSON.stringify(body);
  return new Request("http://t/", { method: "PATCH", body: text, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) } });
}
function att(over: Record<string, unknown> = {}) {
  return {
    targetType: "property", targetId: PROP, isDeleted: false, type: "registry", registryCertificateType: null,
    property: { createdBy: "u1", assignedTo: null },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as unknown as Mock).mockResolvedValue({ id: "u1", role: "admin" });
  (getUserPermissions as unknown as Mock).mockResolvedValue(PERMS);
  pm.attachment.findUnique.mockResolvedValue(att());
  pm.$queryRaw.mockResolvedValue([{ id: "p" }]);
});

describe("PATCH 謄本の種類を付ける", () => {
  it("種類が空の謄本に所有者事項を付け、親の物件行をロックしてから書く・監査は種別だけ", async () => {
    const res = await PATCH(req({ registryCertificateType: "owner" }) as never, ctx() as never);
    expect(res.status).toBe(200);
    expect(pm.$queryRaw).toHaveBeenCalled();
    expect(pm.attachment.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: ATT }, data: { registryCertificateType: "owner" },
    }));
    expect(writeAuditLog).toHaveBeenCalledWith({
      userId: "u1", action: "attachment_registry_type_set", targetTable: "attachments", targetId: ATT,
      detail: { propertyId: PROP, certificateType: "owner" },
    });
    // ファイル名は読まない(select に入れない)
    expect(pm.attachment.findUnique.mock.calls[0][0].select).not.toHaveProperty("fileName");
  });

  it("全部事項も付けられる", async () => {
    const res = await PATCH(req({ registryCertificateType: "all" }) as never, ctx() as never);
    expect(res.status).toBe(200);
    expect(pm.attachment.update.mock.calls[0][0].data).toEqual({ registryCertificateType: "all" });
  });

  it("物件の編集か謄本を見る権限のどちらかが無ければ 403(読まない)", async () => {
    for (const perms of [[PERMS[0]], [PERMS[1]], []]) {
      (getUserPermissions as unknown as Mock).mockResolvedValue(perms);
      const res = await PATCH(req({ registryCertificateType: "owner" }) as never, ctx() as never);
      expect(res.status).toBe(403);
    }
    expect(pm.attachment.findUnique).not.toHaveBeenCalled();
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });

  it("別の物件の添付・削除済み・無い添付は 404", async () => {
    for (const row of [att({ targetId: "33333333-3333-4333-8333-333333333333" }), att({ isDeleted: true }), null]) {
      pm.attachment.findUnique.mockResolvedValueOnce(row);
      const res = await PATCH(req({ registryCertificateType: "owner" }) as never, ctx() as never);
      expect(res.status).toBe(404);
    }
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });

  it("担当外の物件(現地担当)は 403", async () => {
    (getApiSession as unknown as Mock).mockResolvedValue({ id: "u9", role: "field_staff" });
    const res = await PATCH(req({ registryCertificateType: "owner" }) as never, ctx() as never);
    expect(res.status).toBe(403);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });

  it("謄本でない添付は 422", async () => {
    pm.attachment.findUnique.mockResolvedValue(att({ type: "general" }));
    const res = await PATCH(req({ registryCertificateType: "owner" }) as never, ctx() as never);
    expect(res.status).toBe(422);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });

  it("知らない種別・空は 422", async () => {
    for (const body of [{ registryCertificateType: "other" }, { registryCertificateType: null }, {}]) {
      const res = await PATCH(req(body) as never, ctx() as never);
      expect(res.status).toBe(422);
    }
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });

  it("もう種類が付いている謄本は直さない(409)", async () => {
    pm.attachment.findUnique.mockResolvedValue(att({ registryCertificateType: "all" }));
    const res = await PATCH(req({ registryCertificateType: "owner" }) as never, ctx() as never);
    expect(res.status).toBe(409);
    expect(pm.attachment.update).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("読んでからロックまでの間にほかの人が種類を付けていたら、ロックの中の読み直しで 409", async () => {
    pm.attachment.findUnique
      .mockResolvedValueOnce(att())
      .mockResolvedValueOnce(att({ registryCertificateType: "owner" }));
    const res = await PATCH(req({ registryCertificateType: "all" }) as never, ctx() as never);
    expect(res.status).toBe(409);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });

  it("ロックの中の読み直しで削除済みなら 404", async () => {
    pm.attachment.findUnique.mockResolvedValueOnce(att()).mockResolvedValueOnce(att({ isDeleted: true }));
    const res = await PATCH(req({ registryCertificateType: "all" }) as never, ctx() as never);
    expect(res.status).toBe(404);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });
});
