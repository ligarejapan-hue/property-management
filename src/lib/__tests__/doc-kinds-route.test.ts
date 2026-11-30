/**
 * 人が作った添付ファイルの種類の API(2026-11-30 発注者)。
 * - GET/POST /api/doc-kinds: 一覧と作る。作れるのは property:write(現地担当はだめ)。
 * - PATCH /api/admin/doc-kinds/:id: 直す・使わないにする(管理者だけ)。段階を直したら添付も移す・名前を直したら
 *   そろえた名前も変える。ロックは「物件の行 → 種類の行」。
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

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
    parseJsonBody: vi.fn(async (r: Request) => JSON.parse((await r.text()) || "{}")),
  };
});
const { writeAuditLog } = vi.hoisted(() => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/audit", () => ({ writeAuditLog }));
const { db } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- テスト用の差し替え
  const db: Record<string, any> = {
    attachmentDocKind: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "k-new", isActive: true, ...data })),
      update: vi.fn(async () => ({})),
      aggregate: vi.fn(async () => ({ _max: { sortOrder: 3 } })),
    },
    attachment: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 0 })),
      update: vi.fn(async () => ({})),
    },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  db.$queryRaw = vi.fn();
  return { db };
});
vi.mock("@/lib/prisma", () => ({ default: db, prisma: db }));

import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { GET, POST } from "@/app/api/doc-kinds/route";
import { PATCH } from "@/app/api/admin/doc-kinds/[id]/route";

const WRITE = [{ resource: "property", action: "read", granted: true }, { resource: "property", action: "write", granted: true }];
const ADMIN = [...WRITE, { resource: "user_management", action: "write", granted: true }];
const KID = "33333333-3333-4333-8333-333333333333";
const CODE = "custom_0123456789abcdef";

const post = (body: unknown) => new Request("http://t/api/doc-kinds", { method: "POST", body: JSON.stringify(body) });
const patch = (body: unknown) => new Request(`http://t/api/admin/doc-kinds/${KID}`, { method: "PATCH", body: JSON.stringify(body) });
const ctx = () => ({ params: Promise.resolve({ id: KID }) });
const asUser = (role: string, perms: unknown[]) => {
  (getApiSession as unknown as Mock).mockResolvedValue({ id: "u1", role });
  (getUserPermissions as unknown as Mock).mockResolvedValue(perms);
};
const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join("?");

beforeEach(() => {
  vi.clearAllMocks();
  asUser("office_staff", WRITE);
  db.attachmentDocKind.findMany.mockResolvedValue([]);
  db.attachment.findMany.mockResolvedValue([]);
});

describe("GET /api/doc-kinds", () => {
  it("一覧と、作れるか・直せるか", async () => {
    db.attachmentDocKind.findMany.mockResolvedValueOnce([{ id: "k1", code: CODE, name: "A", stage: "pre_contract", sortOrder: 1, isActive: false }]);
    const res = await GET();
    expect(await res.json()).toEqual({
      kinds: [{ id: "k1", code: CODE, name: "A", stage: "pre_contract", sortOrder: 1, isActive: false }],
      canCreate: true,
      canManage: false,
    });
  });
  it("現地担当は作れない(canCreate=false)", async () => {
    asUser("field_staff", WRITE);
    expect((await (await GET()).json()).canCreate).toBe(false);
  });
  it("物件を見られない → 403", async () => {
    asUser("office_staff", []);
    expect((await GET()).status).toBe(403);
  });
});

describe("POST /api/doc-kinds(作る)", () => {
  it("作る: 前後の空白を除き、custom_ の code・同じ段階の最後の並び・監査に id/code/段階/名前/結果", async () => {
    db.attachmentDocKind.findMany.mockResolvedValueOnce([{ id: "k1", stage: "management", name: "別", sortOrder: 4 }]);
    const res = await POST(post({ name: "　固定資産税の通知 ", stage: "management" }));
    expect(res.status).toBe(201);
    const data = db.attachmentDocKind.create.mock.calls[0][0].data;
    expect(data.name).toBe("固定資産税の通知");
    expect(data.stage).toBe("management");
    expect(data.sortOrder).toBe(5);
    expect(data.code).toMatch(/^custom_[0-9a-f]{16}$/);
    expect(data.createdById).toBe("u1");
    const audit = writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "doc_kind_create", targetTable: "attachment_doc_kinds", targetId: "k-new" });
    expect(audit.detail).toEqual({ code: data.code, stage: "management", name: "固定資産税の通知", result: "created" });
  });

  it("本人確認の段階には作れない → 422", async () => {
    const res = await POST(post({ name: "マイナンバー", stage: "identity" }));
    expect(res.status).toBe(422);
    expect(db.attachmentDocKind.create).not.toHaveBeenCalled();
  });

  it.each([["空", ""], ["空白だけ", " 　 "], ["31文字", "あ".repeat(31)]])("名前が%s → 422", async (_l, name) => {
    const res = await POST(post({ name, stage: "pre_contract" }));
    expect(res.status).toBe(422);
    expect(db.attachmentDocKind.create).not.toHaveBeenCalled();
  });

  it("30文字は作れる", async () => {
    expect((await POST(post({ name: "あ".repeat(30), stage: "pre_contract" }))).status).toBe(201);
  });

  it("同じ段階に決まった種類と同じ名前 → 409", async () => {
    const res = await POST(post({ name: "請求書", stage: "rental" }));
    expect(res.status).toBe(409);
    expect(db.attachmentDocKind.create).not.toHaveBeenCalled();
  });

  it("同じ段階に作った種類(使わない種類も)と同じ名前 → 409", async () => {
    db.attachmentDocKind.findMany.mockResolvedValueOnce([{ id: "k1", stage: "pre_contract", name: "A", sortOrder: 1 }]);
    expect((await POST(post({ name: "A", stage: "pre_contract" }))).status).toBe(409);
  });

  it("同時に同じ名前を作った(一意の制約) → 409", async () => {
    db.attachmentDocKind.create.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "P2002" }));
    expect((await POST(post({ name: "A", stage: "pre_contract" }))).status).toBe(409);
  });

  it("現地担当(担当の物件だけ編集できる役割)は作れない → 403", async () => {
    asUser("field_staff", WRITE);
    expect((await POST(post({ name: "A", stage: "pre_contract" }))).status).toBe(403);
    expect(db.attachmentDocKind.create).not.toHaveBeenCalled();
  });

  it("物件を編集できない → 403", async () => {
    asUser("office_staff", [{ resource: "property", action: "read", granted: true }]);
    expect((await POST(post({ name: "A", stage: "pre_contract" }))).status).toBe(403);
  });
});

describe("PATCH /api/admin/doc-kinds/:id(直す)", () => {
  let row: { id: string; code: string; name: string; stage: string; sort_order: number; is_active: boolean };
  beforeEach(() => {
    asUser("admin", ADMIN);
    row = { id: KID, code: CODE, name: "固定資産税の通知", stage: "pre_contract", sort_order: 1, is_active: true };
    db.attachmentDocKind.findUnique.mockImplementation(async () => ({ id: KID, code: CODE, name: row.name, stage: row.stage, sortOrder: 1, isActive: row.is_active }));
    db.$queryRaw.mockImplementation(async (...call: unknown[]) => (sqlOf(call).includes("attachment_doc_kinds") ? [row] : [{ id: "p" }]));
  });

  it("管理者でない → 403・何も変えない", async () => {
    asUser("office_staff", WRITE);
    expect((await PATCH(patch({ name: "B" }), ctx())).status).toBe(403);
    expect(db.attachmentDocKind.update).not.toHaveBeenCalled();
  });

  it("名前を直すと、付いている添付のそろえた名前の頭も変わる(同じ物件の名前と重なれば連番)・監査に件数", async () => {
    db.attachment.findMany.mockImplementation(async (args: { where: Record<string, unknown>; distinct?: unknown }) => {
      if (args.distinct) return [{ targetId: "p2" }, { targetId: "p1" }];
      if (args.where.docKind === CODE) {
        return [
          { id: "a1", targetId: "p1", docTitle: "固定資産税の通知_X101_20261130.pdf", isDeleted: false },
          { id: "a2", targetId: "p2", docTitle: "人が付けた名前.pdf", isDeleted: false },
        ];
      }
      if (args.where.targetId === "p1") {
        return [
          { id: "a1", docTitle: "固定資産税の通知_X101_20261130.pdf" },
          { id: "a9", docTitle: "納税通知書_X101_20261130.pdf" },
        ];
      }
      return [{ id: "a2", docTitle: "人が付けた名前.pdf" }];
    });
    const res = await PATCH(patch({ name: " 納税通知書 " }), ctx());
    expect(res.status).toBe(200);
    expect(db.attachmentDocKind.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: KID }, data: expect.objectContaining({ name: "納税通知書", updatedById: "u1" }) }),
    );
    expect(db.attachment.update.mock.calls).toEqual([[{ where: { id: "a1" }, data: { docTitle: "納税通知書_X101_20261130_2.pdf" } }]]);
    // ロックの順番: 物件(並べた順) → 種類の行(FOR UPDATE)
    const sqls = db.$queryRaw.mock.calls.map(sqlOf);
    const kindAt = sqls.findIndex((s: string) => s.includes("attachment_doc_kinds"));
    expect(sqls[kindAt]).toContain("FOR UPDATE");
    expect(sqls.slice(0, kindAt).every((s: string) => s.includes("FROM properties"))).toBe(true);
    expect(db.$queryRaw.mock.calls.slice(0, kindAt).map((c: unknown[]) => c[1])).toEqual(["p1", "p2"]);
    const audit = writeAuditLog.mock.calls[0][0];
    expect(audit.action).toBe("doc_kind_update");
    expect(audit.detail).toMatchObject({ code: CODE, name: "納税通知書", previousName: "固定資産税の通知", retitledAttachments: 1, result: "updated" });
    expect(JSON.stringify(audit)).not.toContain("X101");
  });

  it("段階を直すと、付いている添付も新しい段階へ移す(新しい段階の最後の並び)", async () => {
    db.attachment.findMany.mockImplementation(async (args: { distinct?: unknown }) =>
      args.distinct ? [{ targetId: "p1" }] : [{ id: "a1", targetId: "p1", docTitle: null, isDeleted: false }],
    );
    db.attachment.updateMany.mockResolvedValueOnce({ count: 1 });
    const res = await PATCH(patch({ stage: "management" }), ctx());
    expect(res.status).toBe(200);
    expect(db.attachmentDocKind.update.mock.calls[0][0].data).toMatchObject({ stage: "management", sortOrder: 4 });
    expect(db.attachment.updateMany).toHaveBeenCalledWith({ where: { docKind: CODE, targetType: "property" }, data: { docStage: "management" } });
    expect(writeAuditLog.mock.calls[0][0].detail).toMatchObject({ previousStage: "pre_contract", stage: "management", movedAttachments: 1 });
  });

  it("付いている添付が多くても切れないよう、tx の時間の上限を延ばす", async () => {
    await PATCH(patch({ name: "B2" }), ctx());
    expect(db.$transaction.mock.calls[0][1]).toEqual({ timeout: 60_000, maxWait: 10_000 });
  });

  it("本人確認の段階には移せない → 422", async () => {
    expect((await PATCH(patch({ stage: "identity" }), ctx())).status).toBe(422);
    expect(db.attachmentDocKind.update).not.toHaveBeenCalled();
  });

  it("同じ段階の決まった種類・作った種類と同じ名前 → 409", async () => {
    expect((await PATCH(patch({ name: "請求書" }), ctx())).status).toBe(409);
    db.attachmentDocKind.findMany.mockResolvedValueOnce([{ id: "other", stage: "pre_contract", name: "B" }]);
    expect((await PATCH(patch({ name: "B" }), ctx())).status).toBe(409);
    expect(db.attachmentDocKind.update).not.toHaveBeenCalled();
  });

  it("ロックしていない物件にその種類が付いた(同時に付けた) → 409・やり直し", async () => {
    db.attachment.findMany.mockImplementation(async (args: { distinct?: unknown }) =>
      args.distinct ? [] : [{ id: "a1", targetId: "p-new", docTitle: null, isDeleted: false }],
    );
    const res = await PATCH(patch({ stage: "management" }), ctx());
    expect(res.status).toBe(409);
    expect(db.attachment.updateMany).not.toHaveBeenCalled();
  });

  it("使わないにする/使うに戻す: 添付は触らない・監査は deactivate/reactivate", async () => {
    expect((await PATCH(patch({ isActive: false }), ctx())).status).toBe(200);
    expect(db.attachmentDocKind.update.mock.calls[0][0].data).toMatchObject({ isActive: false });
    expect(db.attachment.updateMany).not.toHaveBeenCalled();
    expect(db.attachment.update).not.toHaveBeenCalled();
    expect(writeAuditLog.mock.calls[0][0]).toMatchObject({ action: "doc_kind_deactivate", detail: { code: CODE, isActive: false, result: "updated" } });
    // 添付を触らない直しは、物件の行をロックしない(種類の行だけ)
    expect(db.attachment.findMany).not.toHaveBeenCalled();
    expect(db.$queryRaw.mock.calls.map(sqlOf).every((q: string) => q.includes("attachment_doc_kinds"))).toBe(true);
    row.is_active = false;
    expect((await PATCH(patch({ isActive: true }), ctx())).status).toBe(200);
    expect(writeAuditLog.mock.calls[1][0].action).toBe("doc_kind_reactivate");
  });

  it("並び順: 1つ上と入れ替えて 1..n に振り直す", async () => {
    db.attachmentDocKind.findMany.mockResolvedValueOnce([
      { id: "x", name: "X", sortOrder: 1 },
      { id: KID, name: "固定資産税の通知", sortOrder: 2 },
    ]);
    expect((await PATCH(patch({ move: "up" }), ctx())).status).toBe(200);
    const sets = db.attachmentDocKind.update.mock.calls.map((c: [{ where: { id: string }; data: { sortOrder?: number } }]) => [c[0].where.id, c[0].data.sortOrder]);
    expect(sets).toContainEqual([KID, 1]);
    expect(sets).toContainEqual(["x", 2]);
    // 2人が同じ段階で同時に動かしてもデッドロックしないよう、同じ段階の行を id の順に先にロックする(@codex P2)
    const sqls = db.$queryRaw.mock.calls.map(sqlOf);
    expect(sqls[0]).toContain("WHERE stage = (SELECT stage FROM attachment_doc_kinds");
    expect(sqls[0]).toContain("ORDER BY id");
    expect(sqls[0]).toContain("FOR UPDATE");
    expect(sqls[1]).toContain("WHERE id =");
  });

  it("無い種類 → 404・知らない項目 → 422", async () => {
    db.attachmentDocKind.findUnique.mockResolvedValueOnce(null);
    expect((await PATCH(patch({ name: "B" }), ctx())).status).toBe(404);
    expect((await PATCH(patch({ code: "identity_document" }), ctx())).status).toBe(422);
  });
});
