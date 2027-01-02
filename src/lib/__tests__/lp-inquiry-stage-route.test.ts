import { vi, describe, it, expect, beforeEach } from "vitest";

// 申込の段階(査定実施・媒介契約・成約)の記録・直し・取り消し(広告の成約データを送り返す準備・2026-12-20 発注者)。
// 権限の判定は本物の route-guard(requireSaleDmWriteAccess)を通す=ログインなし・編集権限なし・所有者情報の表示が足りない人は拒否。

vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  class MockNextResponse extends Response {
    static json = (b: unknown, init?: ResponseInit) => Response.json(b, init);
  }
  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse };
});

type Row = {
  source: string;
  submittedAt: Date;
  appraisedAt: Date | null;
  mediationAt: Date | null;
  closedAt: Date | null;
  draft: null | { property: { createdBy: string | null; assignedTo: string | null } };
};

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
    row: null as null | Row,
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

import { PATCH } from "@/app/api/properties/sale-dm/inquiries/[inquiryId]/stage/route";
import { writeAuditLog } from "@/lib/audit";

const audit = writeAuditLog as unknown as ReturnType<typeof vi.fn>;
const ID = "11111111-2222-4333-8444-555555555555";
const SUBMITTED = new Date("2026-12-01T01:00:00.000Z");
function call(body: unknown, id = ID) {
  const req = new Request(`http://localhost/api/properties/sale-dm/inquiries/${id}/stage`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return PATCH(req as never, { params: Promise.resolve({ inquiryId: id }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.session = { id: "u1", role: "admin" };
  h.state.canWrite = true;
  h.state.display = "full";
  h.state.row = { source: "public", submittedAt: SUBMITTED, appraisedAt: null, mediationAt: null, closedAt: null, draft: null };
});

describe("PATCH .../inquiries/[id]/stage", () => {
  it("記録: その段階の列だけ書く・ほかの段階は残す・監査は段階・操作・日時・変わったかだけ", async () => {
    h.state.row!.appraisedAt = new Date("2026-12-02T00:00:00.000Z");
    const res = await call({ stage: "mediation", at: "2026-12-05T10:00:00+09:00" });
    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith({ where: { id: ID }, data: { mediationAt: new Date("2026-12-05T01:00:00.000Z") } });
    const json = await res.json();
    expect(json.inquiry.stages).toEqual({ appraisedAt: "2026-12-02T00:00:00.000Z", mediationAt: "2026-12-05T01:00:00.000Z", closedAt: null });
    expect(audit).toHaveBeenCalledWith({
      userId: "u1", action: "sale_dm_inquiry_stage_update", targetTable: "dm_inquiries", targetId: ID,
      detail: { stage: "mediation", op: "set", at: "2026-12-05T01:00:00.000Z", changed: true },
    });
    expect(h.queryRaw).toHaveBeenCalled();
  });
  it("申込と同じ分の日時(画面は分まで・申込は秒まである): 申込の日時で保存する。1分前は断る(2027-01-02)", async () => {
    h.state.row!.submittedAt = new Date("2026-12-01T01:00:42.500Z");
    const res = await call({ stage: "appraised", at: "2026-12-01T10:00:00+09:00" });
    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith({ where: { id: ID }, data: { appraisedAt: new Date("2026-12-01T01:00:42.500Z") } });
    expect((await res.json()).inquiry.stages.appraisedAt).toBe("2026-12-01T01:00:42.500Z");
    expect(audit.mock.calls[0][0].detail).toEqual({ stage: "appraised", op: "set", at: "2026-12-01T01:00:42.500Z", changed: true });
    h.update.mockClear();
    const before = await call({ stage: "appraised", at: "2026-12-01T09:59:00+09:00" });
    expect(before.status).toBe(400);
    expect(h.update).not.toHaveBeenCalled();
    // すでに申込の日時で入っている段階に、同じ分をもう一度入れても書き換えない。
    h.state.row!.appraisedAt = new Date("2026-12-01T01:00:42.500Z");
    const again = await call({ stage: "appraised", at: "2026-12-01T10:00:00+09:00" });
    expect(again.status).toBe(200);
    expect(h.update).not.toHaveBeenCalled();
  });
  it("直す(別の日時)・消す(at=null)ができる。同じ日時なら書き換えない", async () => {
    h.state.row!.closedAt = new Date("2026-12-10T00:00:00.000Z");
    expect((await call({ stage: "closed", at: "2026-12-11T00:00:00.000Z" })).status).toBe(200);
    expect(h.update).toHaveBeenLastCalledWith({ where: { id: ID }, data: { closedAt: new Date("2026-12-11T00:00:00.000Z") } });
    expect((await call({ stage: "closed", at: null })).status).toBe(200);
    expect(h.update).toHaveBeenLastCalledWith({ where: { id: ID }, data: { closedAt: null } });
    expect(audit.mock.calls[1][0].detail).toEqual({ stage: "closed", op: "clear", at: null, changed: true });
    h.update.mockClear();
    expect((await call({ stage: "closed", at: "2026-12-10T00:00:00.000Z" })).status).toBe(200);
    expect(h.update).not.toHaveBeenCalled();
  });
  it("申込より前・今より先の日時は 400(書き換えない)", async () => {
    expect((await call({ stage: "appraised", at: "2026-11-30T00:00:00.000Z" })).status).toBe(400);
    expect((await call({ stage: "appraised", at: new Date(Date.now() + 3_600_000).toISOString() })).status).toBe(400);
    expect(h.update).not.toHaveBeenCalled();
  });
  it("知らない段階・形の違う日時・タイムゾーンの無い日時は 422", async () => {
    expect((await call({ stage: "lost", at: null })).status).toBe(422);
    expect((await call({ stage: "closed", at: "2026/12/05" })).status).toBe(422);
    expect((await call({ stage: "closed", at: "2026-12-05T10:00:00" })).status).toBe(422);
    expect(h.update).not.toHaveBeenCalled();
  });
  it("ログインなし=401・編集権限なし=403・所有者情報の表示が足りない=403(書き換えも監査もしない)", async () => {
    h.state.session = null;
    expect((await call({ stage: "closed", at: null })).status).toBe(401);
    h.state.session = { id: "u2", role: "office_staff" };
    h.state.canWrite = false;
    expect((await call({ stage: "closed", at: null })).status).toBe(403);
    h.state.canWrite = true;
    h.state.display = "masked";
    expect((await call({ stage: "closed", at: null })).status).toBe(403);
    expect(h.update).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("現地担当: 物件の無い申込(公開ページ)は見えない=404", async () => {
    h.state.session = { id: "f1", role: "field_staff" };
    expect((await call({ stage: "closed", at: "2026-12-05T00:00:00.000Z" })).status).toBe(404);
    expect(h.update).not.toHaveBeenCalled();
  });
  it("HP の査定フォームの申込(source=hp・2026-12-23)も段階を記録できる", async () => {
    h.state.row = { source: "hp", submittedAt: SUBMITTED, appraisedAt: null, mediationAt: null, closedAt: null, draft: null };
    const res = await call({ stage: "appraised", at: "2026-12-05T10:00:00+09:00" });
    expect(res.status).toBe(200);
    expect(h.update).toHaveBeenCalledWith({ where: { id: ID }, data: { appraisedAt: new Date("2026-12-05T01:00:00.000Z") } });
  });
  it("手紙の QR の申込は 409・無い申込/形の違う ID は 404", async () => {
    h.state.row = { source: "dm", submittedAt: SUBMITTED, appraisedAt: null, mediationAt: null, closedAt: null, draft: { property: { createdBy: "u1", assignedTo: null } } };
    expect((await call({ stage: "closed", at: "2026-12-05T00:00:00.000Z" })).status).toBe(409);
    h.state.row = null;
    expect((await call({ stage: "closed", at: null })).status).toBe(404);
    expect((await call({ stage: "closed", at: null }, "not-a-uuid")).status).toBe(404);
    expect(h.update).not.toHaveBeenCalled();
  });
});
