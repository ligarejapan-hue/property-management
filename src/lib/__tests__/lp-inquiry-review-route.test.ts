import { vi, describe, it, expect, beforeEach } from "vitest";

// 広告用の公開ページの申込の「通常に戻す」「要確認にする」(営業よけ・2026-12-14 発注者)。
// 権限の判定は本物の route-guard(requireSaleDmWriteAccess)を通す=ログインなし・閲覧だけの人・所有者情報の表示が足りない人は拒否。

vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  class MockNextResponse extends Response {
    static json = (b: unknown, init?: ResponseInit) => Response.json(b, init);
  }
  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse };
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
    session: { id: "u1", role: "admin" } as { id: string; role: string } | null,
    canWrite: true,
    display: "full",
    row: null as null | { source: string; spamSuspect: boolean; spamReason: string | null; draft: null | { property: { createdBy: string | null; assignedTo: string | null } } },
  };
  const update = vi.fn(async () => ({}));
  return {
    MockApiError,
    state,
    update,
    queryRaw: vi.fn(async () => (state.row ? [{ id: "x" }] : [])),
    findUnique: vi.fn(async () => state.row),
  };
});

vi.mock("@/lib/api-helpers", () => ({
  ApiError: h.MockApiError,
  getApiSession: vi.fn(async () => {
    if (!h.state.session) throw new h.MockApiError(401, "ログインが必要です", "UNAUTHORIZED");
    return h.state.session;
  }),
  getUserPermissions: vi.fn(async () => []),
  getOwnerDisplayConfig: vi.fn(async () => ({ name: h.state.display, zip: h.state.display, address: h.state.display, phone: "full", email: "full" })),
  parseJsonBody: async (r: Request) => r.json(),
  handleApiError: (e: unknown) => {
    const x = e as { status?: unknown; code?: unknown; issues?: unknown };
    if (typeof x?.status === "number") return Response.json({ error: { code: x.code } }, { status: x.status });
    if (Array.isArray(x?.issues)) return Response.json({ error: { code: "VALIDATION_ERROR" } }, { status: 422 });
    return Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
  },
}));
vi.mock("@/lib/permissions", () => ({
  hasPermission: (_p: unknown, res: string, act: string) => (res === "property" && act === "write" ? h.state.canWrite : true),
}));
vi.mock("@/lib/dm-export", () => ({ isPlainOwnerLevel: (l: string) => l === "full" }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  default: {
    $transaction: async (fn: (tx: unknown) => unknown) =>
      fn({ $queryRaw: h.queryRaw, dmInquiry: { findUnique: h.findUnique, update: h.update } }),
  },
}));

import { POST } from "@/app/api/properties/sale-dm/inquiries/[inquiryId]/review/route";
import { writeAuditLog } from "@/lib/audit";

const audit = writeAuditLog as unknown as ReturnType<typeof vi.fn>;
const ID = "11111111-2222-4333-8444-555555555555";
function call(to: unknown, id = ID) {
  const req = new Request(`http://localhost/api/properties/sale-dm/inquiries/${id}/review`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to }),
  });
  return POST(req as never, { params: Promise.resolve({ inquiryId: id }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.session = { id: "u1", role: "admin" };
  h.state.canWrite = true;
  h.state.display = "full";
  h.state.row = { source: "public", spamSuspect: true, spamReason: "recaptcha_low", draft: null };
});

describe("POST .../inquiries/[id]/review", () => {
  it("通常に戻す: 印だけ外す(理由は残す)・監査は ID・操作・変わったかだけ", async () => {
    const res = await call("normal");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ inquiry: { id: ID, spamSuspect: false, spamReason: "recaptcha_low" } });
    expect(h.update).toHaveBeenCalledWith({ where: { id: ID }, data: { spamSuspect: false, spamReason: "recaptcha_low" } });
    expect(audit).toHaveBeenCalledWith({
      userId: "u1", action: "sale_dm_inquiry_review_mark", targetTable: "dm_inquiries", targetId: ID,
      detail: { to: "normal", changed: true, count: 1 },
    });
  });
  it("要確認にする: 理由が無ければ manual", async () => {
    h.state.row = { source: "public", spamSuspect: false, spamReason: null, draft: null };
    const res = await call("suspect");
    expect(await res.json()).toEqual({ inquiry: { id: ID, spamSuspect: true, spamReason: "manual" } });
    expect(h.update).toHaveBeenCalledWith({ where: { id: ID }, data: { spamSuspect: true, spamReason: "manual" } });
  });
  it("HP の査定フォームの申込(source=hp・2026-12-23)も切り替えられる(HP の判定の理由は残す)", async () => {
    h.state.row = { source: "hp", spamSuspect: true, spamReason: "hp_no_js", draft: null };
    const res = await call("normal");
    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith({ where: { id: ID }, data: { spamSuspect: false, spamReason: "hp_no_js" } });
  });
  it("すでにその状態なら書き換えない(監査は changed=false)", async () => {
    const res = await call("suspect");
    expect(res.status).toBe(200);
    expect(h.update).not.toHaveBeenCalled();
    expect(audit.mock.calls[0][0].detail).toEqual({ to: "suspect", changed: false, count: 0 });
  });
  it("ログインなし=401・編集権限なし=403・所有者情報の表示が足りない=403(書き換えも監査もしない)", async () => {
    h.state.session = null;
    expect((await call("normal")).status).toBe(401);
    h.state.session = { id: "u2", role: "office_staff" };
    h.state.canWrite = false;
    expect((await call("normal")).status).toBe(403);
    h.state.canWrite = true;
    h.state.display = "masked";
    expect((await call("normal")).status).toBe(403);
    expect(h.update).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("現地担当: 物件の無い申込(公開ページ)は見えない=404", async () => {
    h.state.session = { id: "f1", role: "field_staff" };
    expect((await call("normal")).status).toBe(404);
    expect(h.update).not.toHaveBeenCalled();
  });
  it("手紙の QR の申込は 409・無い申込/形の違う ID は 404・知らない操作は 422", async () => {
    h.state.row = { source: "dm", spamSuspect: false, spamReason: null, draft: { property: { createdBy: "u1", assignedTo: null } } };
    expect((await call("suspect")).status).toBe(409);
    h.state.row = null;
    expect((await call("normal")).status).toBe(404);
    expect((await call("normal", "not-a-uuid")).status).toBe(404);
    h.state.row = { source: "public", spamSuspect: true, spamReason: "recaptcha_low", draft: null };
    expect((await call("delete")).status).toBe(422);
    expect(h.update).not.toHaveBeenCalled();
  });
});
