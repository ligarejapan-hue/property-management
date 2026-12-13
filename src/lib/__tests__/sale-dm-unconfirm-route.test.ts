import { vi } from "vitest";
vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  class MockNextResponse extends Response { static json = (b: unknown, init?: ResponseInit) => Response.json(b, init); }
  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse };
});
vi.mock("@/lib/api-helpers", () => {
  class MockApiError extends Error { status: number; code: string; constructor(s: number, m: string, c = "ERROR") { super(m); this.status = s; this.code = c; } }
  return {
    ApiError: MockApiError,
    getApiSession: vi.fn(), getUserPermissions: vi.fn(), getOwnerDisplayConfig: vi.fn(),
    parseJsonBody: vi.fn(async (r: Request) => { const t = await r.text(); return t.trim() === "" ? {} : JSON.parse(t); }),
    handleApiError: vi.fn((e: unknown) => {
      if (e instanceof MockApiError) return Response.json({ error: { message: e.message, code: e.code } }, { status: e.status });
      if (e !== null && typeof e === "object" && "issues" in e) return Response.json({ error: { code: "VALIDATION_ERROR" } }, { status: 422 });
      return Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
    }),
  };
});
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
// 門そのもの(閲覧権限・所有者の表示権限・物件の編集権限)は route-guard のテストで押さえている。ここでは呼ぶことだけ見る。
vi.mock("@/lib/sale-dm-letter/route-guard", () => ({ requireSaleDmWriteAccess: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const tx = {
    dmRecipientDraft: { findMany: vi.fn(), updateMany: vi.fn() },
    dmVariant: { updateMany: vi.fn(async () => ({ count: 0 })) },
    dmLpVariant: { updateMany: vi.fn(async () => ({ count: 0 })) },
    property: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => []),
  };
  return { default: { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)), _tx: tx } };
});

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import prismaMock from "@/lib/prisma";
import { ApiError } from "@/lib/api-helpers";
import { requireSaleDmWriteAccess } from "@/lib/sale-dm-letter/route-guard";
import { writeAuditLog } from "@/lib/audit";
import { POST } from "../../app/api/properties/sale-dm/drafts/unconfirm/route";
import { unconfirmConfirmText } from "@/lib/sale-dm-letter/unconfirm-text";

type Fn = ReturnType<typeof vi.fn>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pm = prismaMock as any;
const D1 = "11111111-1111-4111-8111-111111111111";
const D2 = "22222222-2222-4222-8222-222222222222";
const V1 = "vvvvvvvv-1111-4111-8111-111111111111";
const L1 = "llllllll-1111-4111-8111-111111111111";
const P1 = "pppppppp-1111-4111-8111-111111111111";

const req = (body: unknown) => new Request("http://x", { method: "POST", body: JSON.stringify(body) }) as never;
const rows = (ids: string[], over: Partial<{ variantId: string; lpVariantId: string | null }> = {}) =>
  ids.map((id) => ({ id, variantId: V1, lpVariantId: L1, propertyId: P1, ...over }));
const sqlCalls = () => pm._tx.$queryRaw.mock.calls.map((c: [TemplateStringsArray]) => c[0].join("?"));

beforeEach(() => {
  vi.clearAllMocks();
  (requireSaleDmWriteAccess as Fn).mockResolvedValue({ session: { id: "u1", role: "admin" } });
  pm._tx.property.findMany.mockResolvedValue([{ id: P1 }]);
});

describe("POST drafts/unconfirm(確定を取り消す)", () => {
  it("確定済みの宛先を draft に戻し、本文には触れない・件数を返す", async () => {
    pm._tx.dmRecipientDraft.findMany.mockResolvedValue(rows([D1, D2]));
    pm._tx.dmRecipientDraft.updateMany.mockResolvedValue({ count: 2 });
    const res = await POST(req({ ids: [D1, D2] }));
    expect(res.status).toBe(200);
    expect((await res.json()).count).toBe(2);
    const arg = pm._tx.dmRecipientDraft.updateMany.mock.calls[0][0];
    expect(arg.where).toEqual({ id: { in: [D1, D2].sort() }, status: "confirmed" });
    expect(arg.data).toEqual({ status: "draft", confirmedAt: null });
    expect(arg.data).not.toHaveProperty("body");
  });

  it("自分の発送の確定済みだけを対象にする(先読みの条件)", async () => {
    pm._tx.dmRecipientDraft.findMany.mockResolvedValue(rows([D1]));
    pm._tx.dmRecipientDraft.updateMany.mockResolvedValue({ count: 1 });
    await POST(req({ ids: [D1] }));
    const where = pm._tx.dmRecipientDraft.findMany.mock.calls[0][0].where;
    expect(where.status).toBe("confirmed");
    expect(where.campaign).toEqual({ createdBy: "u1" });
    expect(where.property).toBeUndefined();
  });

  it("型の「一度確定した印」を、確定を外す前に立てる(DM型・LP型とも)", async () => {
    pm._tx.dmRecipientDraft.findMany.mockResolvedValue(rows([D1]));
    pm._tx.dmRecipientDraft.updateMany.mockResolvedValue({ count: 1 });
    await POST(req({ ids: [D1] }));
    expect(pm._tx.dmVariant.updateMany).toHaveBeenCalled();
    expect(pm._tx.dmLpVariant.updateMany).toHaveBeenCalled();
    const frozenOrder = pm._tx.dmVariant.updateMany.mock.invocationCallOrder[0];
    const lpFrozenOrder = pm._tx.dmLpVariant.updateMany.mock.invocationCallOrder[0];
    const resetOrder = pm._tx.dmRecipientDraft.updateMany.mock.invocationCallOrder[0];
    expect(frozenOrder).toBeLessThan(resetOrder);
    expect(lpFrozenOrder).toBeLessThan(resetOrder);
  });

  it("ロックは 型 → LP型 → 物件 → 宛先 の順", async () => {
    pm._tx.dmRecipientDraft.findMany.mockResolvedValue(rows([D1]));
    pm._tx.dmRecipientDraft.updateMany.mockResolvedValue({ count: 1 });
    await POST(req({ ids: [D1] }));
    const sql = sqlCalls();
    const at = (re: RegExp) => sql.findIndex((s: string) => re.test(s));
    const v = at(/FROM dm_variants[\s\S]*FOR UPDATE/);
    const l = at(/FROM dm_lp_variants[\s\S]*FOR UPDATE/);
    const p = at(/FROM properties[\s\S]*FOR UPDATE/);
    const d = at(/FROM dm_recipient_drafts[\s\S]*FOR UPDATE/);
    expect([v, l, p, d].every((i) => i > -1)).toBe(true);
    expect(v).toBeLessThan(l);
    expect(l).toBeLessThan(p);
    expect(p).toBeLessThan(d);
  });

  it("確定済みでない宛先(送付済み・未確定)が混ざると 409・何も戻さない", async () => {
    pm._tx.dmRecipientDraft.findMany.mockResolvedValue(rows([D1])); // D2 は確定済みでない
    const res = await POST(req({ ids: [D1, D2] }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("STATE_CHANGED");
    expect(pm._tx.dmRecipientDraft.updateMany).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("ロックの後の読み直しで送付済みになっていたら 409(黙って減らさない)", async () => {
    pm._tx.dmRecipientDraft.findMany
      .mockResolvedValueOnce(rows([D1, D2]))
      .mockResolvedValueOnce(rows([D1]));
    const res = await POST(req({ ids: [D1, D2] }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("STATE_CHANGED");
    expect(pm._tx.dmRecipientDraft.updateMany).not.toHaveBeenCalled();
  });

  it("書き換えの件数が足りなければ 409(取引ごと戻る)", async () => {
    pm._tx.dmRecipientDraft.findMany.mockResolvedValue(rows([D1, D2]));
    pm._tx.dmRecipientDraft.updateMany.mockResolvedValue({ count: 1 });
    const res = await POST(req({ ids: [D1, D2] }));
    expect(res.status).toBe(409);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("先読み〜ロックの間に型の割当が変わったら 409 VARIANT_CHANGED", async () => {
    pm._tx.dmRecipientDraft.findMany
      .mockResolvedValueOnce(rows([D1]))
      .mockResolvedValueOnce(rows([D1], { lpVariantId: "llllllll-2222-4222-8222-222222222222" }));
    const res = await POST(req({ ids: [D1] }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("VARIANT_CHANGED");
    expect(pm._tx.dmRecipientDraft.updateMany).not.toHaveBeenCalled();
  });

  it("現地担当は作成か担当の物件の宛先だけ・ロック中に担当が外れたら 409", async () => {
    (requireSaleDmWriteAccess as Fn).mockResolvedValue({ session: { id: "u2", role: "field_staff" } });
    pm._tx.dmRecipientDraft.findMany.mockResolvedValue(rows([D1]));
    pm._tx.property.findMany.mockResolvedValue([]);
    const res = await POST(req({ ids: [D1] }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("SCOPE_CHANGED");
    const where = pm._tx.dmRecipientDraft.findMany.mock.calls[0][0].where;
    expect(where.property).toEqual({ OR: [{ createdBy: "u2" }, { assignedTo: "u2" }] });
    expect(pm._tx.dmRecipientDraft.updateMany).not.toHaveBeenCalled();
  });

  it("書き込みの権限が無ければ断る", async () => {
    (requireSaleDmWriteAccess as Fn).mockRejectedValue(new ApiError(403, "物件情報の編集権限がありません", "FORBIDDEN"));
    const res = await POST(req({ ids: [D1] }));
    expect(res.status).toBe(403);
    expect(pm.$transaction).not.toHaveBeenCalled();
  });

  it("id は UUID だけ・空は 422", async () => {
    expect((await POST(req({ ids: [] }))).status).toBe(422);
    expect((await POST(req({ ids: ["x"] }))).status).toBe(422);
  });

  it("操作の記録は件数と日時だけ(宛名・本文は載せない)", async () => {
    pm._tx.dmRecipientDraft.findMany.mockResolvedValue(rows([D1]));
    pm._tx.dmRecipientDraft.updateMany.mockResolvedValue({ count: 1 });
    await POST(req({ ids: [D1] }));
    const call = (writeAuditLog as Fn).mock.calls[0][0];
    expect(call.action).toBe("sale_dm_drafts_unconfirm");
    expect(Object.keys(call.detail).sort()).toEqual(["count", "unconfirmedAt"]);
  });
});

describe("確かめの文", () => {
  it("戻す通数・本文が残ること・印刷した手紙・型の文面は変えられないまま、を出す", () => {
    const t = unconfirmConfirmText(3);
    expect(t).toContain("確定済みの 3 通の確定を取り消して、未確定に戻します。");
    expect(t).toContain("本文はそのまま残ります。");
    expect(t).toContain("印刷した手紙があれば、使わないでください。");
    expect(t).toContain("取り消しても、この型の文面は変えられないままです。");
  });
});

describe("画面のつなぎ込み", () => {
  const read = (p: string) => readFileSync(path.resolve(process.cwd(), p), "utf8");
  it("調整の欄: 確定済みの1通にだけ「確定を取り消す」を出し、確かめの文を通す", () => {
    const s = read("src/components/sale-dm/adjust-panel.tsx");
    expect(s).toContain('selected.status === "confirmed" && (');
    expect(s).toContain("確定を取り消す");
    expect(s).toContain("window.confirm(unconfirmConfirmText(1))");
    expect(s).toContain("unconfirmSaleDmDrafts([selected.id])");
  });
  it("発送の画面: 「確定分を未確定に戻す(N)」は確定済みの宛先すべてを対象に、通数つきで確かめる", () => {
    const s = read("src/app/(dashboard)/properties/sale-dm/[campaignId]/page.tsx");
    expect(s).toContain('.filter((r) => r.status === "confirmed").map((r) => r.id)');
    expect(s).toContain("window.confirm(unconfirmConfirmText(unconfirmIds.length))");
    expect(s).toContain("unconfirmSaleDmDrafts(unconfirmIds)");
    expect(s).toContain("確定分を未確定に戻す({unconfirmIds.length})");
  });
});
