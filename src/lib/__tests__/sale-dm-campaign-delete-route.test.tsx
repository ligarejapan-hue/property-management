/**
 * 売却DMの発送を消す(2026-12-11 発注者・実機確認の架空の発送を画面で片付ける)。
 * DELETE /api/properties/sale-dm/campaigns/:id — 作った本人だけ(他人=404・管理者でも他人の発送は消せない)。
 * 送付・確定・反響・申込・送付の記録が1件でもあれば 409。ロックは 発送 → DM型 → LP型 →(field_staff)物件 → 宛先。
 * 消す順は 宛先 → DM型 → LP型 → 発送(宛先 → DM型の外部キーが RESTRICT のため)。監査は件数だけ。
 * 一覧(GET campaigns)の deletable と、一覧の画面の削除ボタンも見る。
 */
import { vi } from "vitest";
vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  class MockNextResponse extends Response { static json = (b: unknown, init?: ResponseInit) => Response.json(b, init); }
  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse };
});
vi.mock("@/generated/prisma", () => ({ Prisma: { DbNull: Symbol("DbNull") } }));
vi.mock("@/lib/api-helpers", () => {
  class MockApiError extends Error { status: number; code: string; constructor(s: number, m: string, c = "ERROR") { super(m); this.status = s; this.code = c; } }
  return {
    ApiError: MockApiError,
    getApiSession: vi.fn(), getUserPermissions: vi.fn(), getOwnerDisplayConfig: vi.fn(),
    parseJsonBody: vi.fn(async (r: Request) => { const t = await r.text(); return t ? JSON.parse(t) : {}; }),
    handleApiError: vi.fn((e: unknown) => e instanceof MockApiError ? Response.json({ error: { message: e.message, code: e.code } }, { status: e.status }) : Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 })),
  };
});
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    dmCampaign: { delete: vi.fn(async () => ({})), findMany: vi.fn(async () => []) },
    dmVariant: { deleteMany: vi.fn(async () => ({ count: 2 })) },
    dmLpVariant: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    dmRecipientDraft: {
      count: vi.fn(async () => 0), findMany: vi.fn(async () => []), deleteMany: vi.fn(async () => ({ count: 3 })),
      groupBy: vi.fn(async () => []),
    },
    dmInquiry: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
    propertyDmLog: { count: vi.fn(async () => 0) },
    $queryRaw: vi.fn(async () => []),
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

import { describe, it, expect, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import prismaMock from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { getApiSession, getUserPermissions, getOwnerDisplayConfig } from "@/lib/api-helpers";
import { DELETE } from "../../app/api/properties/sale-dm/campaigns/[id]/route";
import { GET as LIST } from "../../app/api/properties/sale-dm/campaigns/route";
import { CAMPAIGN_DELETE_BLOCKING_DRAFT_WHERE } from "@/lib/sale-dm-letter/campaign-delete";
import { sanitizeAuditDetail } from "@/lib/audit-log-detail-safety";
import { CampaignListView } from "@/components/sale-dm/campaign-list-view";

type Fn = ReturnType<typeof vi.fn>;
const pm = prismaMock as never as {
  dmCampaign: { delete: Fn; findMany: Fn };
  dmVariant: { deleteMany: Fn };
  dmLpVariant: { deleteMany: Fn };
  dmRecipientDraft: { count: Fn; findMany: Fn; deleteMany: Fn; groupBy: Fn };
  dmInquiry: { count: Fn; findMany: Fn };
  propertyDmLog: { count: Fn };
  $queryRaw: Fn;
};
const CID = "44444444-4444-4444-8444-444444444444";
const READS = ["property", "csv_export", "csv_export_personal", "owner"];
const WRITE_PERMS = [...READS.map((r) => ({ resource: r, action: "read", granted: true })), { resource: "property", action: "write", granted: true }];
const ctx = (id = CID) => ({ params: Promise.resolve({ id }) });
const del = () => new Request(`http://x/api/properties/sale-dm/campaigns/${CID}`, { method: "DELETE" }) as never;
const sqlOf = (c: unknown[]) => (Array.isArray(c[0]) ? (c[0] as string[]).join("?") : String(c[0]));
const order: string[] = [];

/** $queryRaw の返り値: 発送の行(作成者つき)と宛先の id。 */
function mockRaw(createdBy = "u1", draftIds = ["d1", "d2", "d3"]) {
  pm.$queryRaw.mockImplementation(async (...args: unknown[]) => {
    const sql = sqlOf(args);
    order.push(`sql:${sql.replace(/\s+/g, " ").trim()}`);
    if (sql.includes("FROM dm_campaigns")) return [{ id: CID, created_by: createdBy }];
    if (sql.includes("FROM dm_recipient_drafts")) return draftIds.map((id) => ({ id }));
    return [];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  (getApiSession as Fn).mockResolvedValue({ id: "u1", role: "office_staff" });
  (getUserPermissions as Fn).mockResolvedValue(WRITE_PERMS);
  (getOwnerDisplayConfig as Fn).mockResolvedValue({ name: "full", zip: "full", address: "full", nameKana: "full" });
  mockRaw();
  pm.dmRecipientDraft.count.mockResolvedValue(0);
  pm.dmInquiry.count.mockResolvedValue(0);
  pm.propertyDmLog.count.mockResolvedValue(0);
  pm.dmRecipientDraft.deleteMany.mockImplementation(async () => { order.push("delete:drafts"); return { count: 3 }; });
  pm.dmVariant.deleteMany.mockImplementation(async () => { order.push("delete:variants"); return { count: 2 }; });
  pm.dmLpVariant.deleteMany.mockImplementation(async () => { order.push("delete:lpVariants"); return { count: 1 }; });
  pm.dmCampaign.delete.mockImplementation(async () => { order.push("delete:campaign"); return {}; });
});

describe("DELETE /api/properties/sale-dm/campaigns/:id", () => {
  it("書き込みの権限(property:write)が無い → 403・何も読まない", async () => {
    (getUserPermissions as Fn).mockResolvedValue(READS.map((r) => ({ resource: r, action: "read", granted: true })));
    expect((await DELETE(del(), ctx())).status).toBe(403);
    expect(pm.$queryRaw).not.toHaveBeenCalled();
  });

  it("作った本人でない(管理者でも) → 404(存在を漏らさない)・消えない", async () => {
    (getApiSession as Fn).mockResolvedValue({ id: "u-admin", role: "admin" });
    mockRaw("someone-else");
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(404);
    expect(pm.dmCampaign.delete).not.toHaveBeenCalled();
    expect(pm.dmRecipientDraft.deleteMany).not.toHaveBeenCalled();
  });

  it("id が UUID でない → 404", async () => {
    expect((await DELETE(del(), ctx("c1"))).status).toBe(404);
  });

  it("送付・確定・反響のある宛先がある → 409・消えない(数える条件は送付/確定/反響の列)", async () => {
    pm.dmRecipientDraft.count.mockImplementation(async (args: { where: Record<string, unknown> }) => (args.where.OR ? 1 : 0));
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("CAMPAIGN_IN_USE");
    expect(pm.dmRecipientDraft.deleteMany).not.toHaveBeenCalled();
    expect(pm.dmCampaign.delete).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
    const where = pm.dmRecipientDraft.count.mock.calls[0][0].where;
    expect(where.campaignId).toBe(CID);
    const keys = (where.OR as Record<string, unknown>[]).map((o) => Object.keys(o)[0]);
    for (const k of ["status", "sentAt", "confirmedAt", "lpFirstAccessAt", "lpAccessCount", "lpPageViewCount", "phoneTapCount", "formInquiryCount"]) {
      expect(keys, k).toContain(k);
    }
  });

  it("査定申込がある → 409・消えない", async () => {
    pm.dmInquiry.count.mockResolvedValue(1);
    expect((await DELETE(del(), ctx())).status).toBe(409);
    expect(pm.dmInquiry.count).toHaveBeenCalledWith({ where: { draft: { campaignId: CID } } });
    expect(pm.dmCampaign.delete).not.toHaveBeenCalled();
  });

  it("送付の記録(property_dm_logs.draft_id)がある → 409・消えない", async () => {
    pm.propertyDmLog.count.mockResolvedValue(1);
    expect((await DELETE(del(), ctx())).status).toBe(409);
    expect(pm.propertyDmLog.count).toHaveBeenCalledWith({ where: { draftId: { in: ["d1", "d2", "d3"] } } });
    expect(pm.dmCampaign.delete).not.toHaveBeenCalled();
  });

  it("消す途中で DB の RESTRICT(P2003)に当たっても素の 500 にしない → 409", async () => {
    pm.dmRecipientDraft.deleteMany.mockRejectedValue(Object.assign(new Error("fk"), { code: "P2003" }));
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(409);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("field_staff で担当外の宛先を含む → 403・消えない(物件の行を押さえてから数える)", async () => {
    (getApiSession as Fn).mockResolvedValue({ id: "u1", role: "field_staff" });
    pm.dmRecipientDraft.findMany.mockResolvedValue([{ propertyId: "p2" }, { propertyId: "p1" }]);
    pm.dmRecipientDraft.count.mockImplementation(async (args: { where: Record<string, unknown> }) => (args.where.property ? 1 : 0));
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(403);
    expect(order.some((s) => s.includes("FROM properties"))).toBe(true);
    expect(pm.dmCampaign.delete).not.toHaveBeenCalled();
  });

  it("条件を満たす → 発送 → DM型 → LP型 → 宛先 の順に押さえ、宛先 → DM型 → LP型 → 発送 の順に消す・監査は件数だけ", async () => {
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: CID });
    const locks = order.filter((s) => s.startsWith("sql:"));
    expect(locks[0]).toMatch(/FROM dm_campaigns WHERE id = \?::uuid FOR UPDATE/);
    expect(locks[1]).toMatch(/FROM dm_variants .*ORDER BY id FOR UPDATE/);
    expect(locks[2]).toMatch(/FROM dm_lp_variants .*ORDER BY id FOR UPDATE/);
    expect(locks[3]).toMatch(/FROM dm_recipient_drafts .*ORDER BY id FOR UPDATE/);
    expect(order.filter((s) => s.startsWith("delete:"))).toEqual(["delete:drafts", "delete:variants", "delete:lpVariants", "delete:campaign"]);
    expect(pm.dmCampaign.delete).toHaveBeenCalledWith({ where: { id: CID } });
    const audit = (writeAuditLog as Fn).mock.calls[0][0];
    expect(audit).toMatchObject({ userId: "u1", action: "sale_dm_campaign_delete", targetTable: "dm_campaigns", targetId: CID });
    expect(Object.keys(audit.detail).sort()).toEqual(["campaignId", "deletedAt", "draftCount", "lpVariantCount", "variantCount"]);
    expect(audit.detail).toMatchObject({ draftCount: 3, variantCount: 2, lpVariantCount: 1 });
    expect(sanitizeAuditDetail("sale_dm_campaign_delete", audit.detail)).toEqual(audit.detail);
  });

  it("宛先が0件の発送も消せる(送付の記録は数えない)", async () => {
    mockRaw("u1", []);
    expect((await DELETE(del(), ctx())).status).toBe(200);
    expect(pm.propertyDmLog.count).not.toHaveBeenCalled();
  });

  it("LP の写真置き場(dm_lp_assets)は消さない", async () => {
    await DELETE(del(), ctx());
    expect((prismaMock as never as Record<string, unknown>).dmLpAsset).toBeUndefined();
  });
});

describe("GET /api/properties/sale-dm/campaigns(一覧の deletable)", () => {
  const listReq = () => Object.assign(new Request("http://x/api/properties/sale-dm/campaigns"), { nextUrl: new URL("http://x/api/properties/sale-dm/campaigns") }) as never;
  const rows = [
    { id: "c-ok", name: "試し", status: "draft", createdAt: new Date("2026-12-01T00:00:00Z") },
    { id: "c-sent", name: "送付あり", status: "draft", createdAt: new Date("2026-11-30T00:00:00Z") },
    { id: "c-inq", name: "申込あり", status: "draft", createdAt: new Date("2026-11-29T00:00:00Z") },
    { id: "c-log", name: "記録あり", status: "draft", createdAt: new Date("2026-11-28T00:00:00Z") },
  ];
  beforeEach(() => {
    pm.dmCampaign.findMany.mockResolvedValue(rows);
    pm.dmRecipientDraft.groupBy.mockResolvedValue([]);
    pm.dmRecipientDraft.findMany.mockResolvedValue([{ campaignId: "c-sent" }]);
    pm.dmInquiry.findMany.mockResolvedValue([{ draft: { campaignId: "c-inq" } }]);
    pm.$queryRaw.mockResolvedValue([{ campaign_id: "c-log" }]);
  });

  it("送付・反響・申込・送付の記録の無い発送だけ deletable=true", async () => {
    const body = await (await LIST(listReq())).json();
    const byId = Object.fromEntries((body.campaigns as { id: string; deletable?: boolean }[]).map((c) => [c.id, c.deletable]));
    expect(byId).toEqual({ "c-ok": true, "c-sent": false, "c-inq": false, "c-log": false });
    const where = pm.dmRecipientDraft.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual(CAMPAIGN_DELETE_BLOCKING_DRAFT_WHERE.OR);
  });

  it("field_staff は担当外の宛先を含む発送も消せない扱い(条件に担当外を足す)", async () => {
    (getApiSession as Fn).mockResolvedValue({ id: "u1", role: "field_staff" });
    await LIST(listReq());
    const where = pm.dmRecipientDraft.findMany.mock.calls[0][0].where;
    expect(where.OR).toHaveLength(CAMPAIGN_DELETE_BLOCKING_DRAFT_WHERE.OR.length + 1);
  });

  it("書き込みの権限が無い人には deletable を付けない(数えもしない)", async () => {
    (getUserPermissions as Fn).mockResolvedValue(READS.map((r) => ({ resource: r, action: "read", granted: true })));
    const body = await (await LIST(listReq())).json();
    expect((body.campaigns as { deletable?: boolean }[]).every((c) => c.deletable === undefined)).toBe(true);
    expect(pm.dmRecipientDraft.findMany).not.toHaveBeenCalled();
  });
});

describe("発送一覧の削除ボタン", () => {
  const item = (over: Record<string, unknown> = {}) => ({ id: "c1", name: "試しの発送", status: "draft" as const, createdAt: "2026-12-01T00:00:00Z", recipients: 1, sent: 0, ...over });
  it("deletable の発送で・onDeleted を渡した画面だけ出す", () => {
    const on = () => {};
    expect(renderToStaticMarkup(<CampaignListView campaigns={[item({ deletable: true })]} onDeleted={on} />)).toContain('data-testid="sale-dm-campaign-delete"');
    expect(renderToStaticMarkup(<CampaignListView campaigns={[item({ deletable: false })]} onDeleted={on} />)).not.toContain("sale-dm-campaign-delete");
    expect(renderToStaticMarkup(<CampaignListView campaigns={[item()]} onDeleted={on} />)).not.toContain("sale-dm-campaign-delete");
    // DM の入口の「最近の発送」(onDeleted なし)には出さない。
    expect(renderToStaticMarkup(<CampaignListView campaigns={[item({ deletable: true })]} />)).not.toContain("sale-dm-campaign-delete");
  });
});
