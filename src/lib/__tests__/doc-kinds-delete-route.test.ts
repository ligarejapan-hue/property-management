/**
 * 作った種類を消す(2026-12-11 発注者・実機確認の試しの種類を画面で片付ける)。
 * - DELETE /api/admin/doc-kinds/:id: 管理者だけ。添付(ゴミ箱・物件以外も)・受け取り箱で1件でも使われていれば 409。
 *   種類の行を FOR UPDATE → 数える → 消す。監査は code・段階・件数だけ。
 * - GET /api/admin/doc-kinds: 種類ごとの使われている件数(画面の削除ボタンの目安・管理者だけ)。
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
    attachmentDocKind: { findMany: vi.fn(async () => []), delete: vi.fn(async () => ({})) },
    attachment: { count: vi.fn(async () => 0), groupBy: vi.fn(async () => []) },
    reportInboxItem: { count: vi.fn(async () => 0), groupBy: vi.fn(async () => []) },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  db.$queryRaw = vi.fn();
  return { db };
});
vi.mock("@/lib/prisma", () => ({ default: db, prisma: db }));

import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { DELETE } from "@/app/api/admin/doc-kinds/[id]/route";
import { GET as USAGE } from "@/app/api/admin/doc-kinds/route";
import { sanitizeAuditDetail } from "@/lib/audit-log-detail-safety";

const WRITE = [{ resource: "property", action: "read", granted: true }, { resource: "property", action: "write", granted: true }];
const ADMIN = [...WRITE, { resource: "user_management", action: "write", granted: true }];
const KID = "33333333-3333-4333-8333-333333333333";
const CODE = "custom_0123456789abcdef";
const KIND_ROW = { id: KID, code: CODE, name: "試しの種類", stage: "pre_contract", sort_order: 1, is_active: true };

const del = () => new Request(`http://t/api/admin/doc-kinds/${KID}`, { method: "DELETE" });
const ctx = (id = KID) => ({ params: Promise.resolve({ id }) });
const asUser = (role: string, perms: unknown[]) => {
  (getApiSession as unknown as Mock).mockResolvedValue({ id: "u1", role });
  (getUserPermissions as unknown as Mock).mockResolvedValue(perms);
};
const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join("?");

beforeEach(() => {
  vi.clearAllMocks();
  asUser("admin", ADMIN);
  db.$queryRaw.mockResolvedValue([KIND_ROW]);
  db.attachment.count.mockResolvedValue(0);
  db.reportInboxItem.count.mockResolvedValue(0);
});

describe("DELETE /api/admin/doc-kinds/:id", () => {
  it("管理者でない → 403・何も読まない", async () => {
    asUser("office_staff", WRITE);
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(403);
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.attachmentDocKind.delete).not.toHaveBeenCalled();
  });

  it("id が UUID でない → 404", async () => {
    expect((await DELETE(del(), ctx("not-a-uuid"))).status).toBe(404);
  });

  it("種類が無い → 404", async () => {
    db.$queryRaw.mockResolvedValue([]);
    expect((await DELETE(del(), ctx())).status).toBe(404);
    expect(db.attachmentDocKind.delete).not.toHaveBeenCalled();
  });

  it("custom_ でない行(決まった種類)は消さない → 422", async () => {
    db.$queryRaw.mockResolvedValue([{ ...KIND_ROW, code: "registry_full" }]);
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(422);
    expect(db.attachmentDocKind.delete).not.toHaveBeenCalled();
  });

  it("添付が付いている → 409・消えない。数えるときはゴミ箱・物件以外も含める(isDeleted/targetType で絞らない)", async () => {
    db.attachment.count.mockResolvedValue(2);
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("KIND_IN_USE");
    expect(body.error.message).toContain("2 件");
    expect(body.error.message).toContain("ゴミ箱");
    expect(db.attachment.count).toHaveBeenCalledWith({ where: { docKind: CODE } });
    expect(db.attachmentDocKind.delete).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("受け取り箱で使われている → 409・消えない", async () => {
    db.reportInboxItem.count.mockResolvedValue(1);
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toContain("受け取り箱に 1 件");
    expect(db.reportInboxItem.count).toHaveBeenCalledWith({ where: { docKind: CODE } });
    expect(db.attachmentDocKind.delete).not.toHaveBeenCalled();
  });

  it("使われていない → 種類の行を FOR UPDATE で押さえてから数えて消す・監査は code/段階/件数だけ(名前は残さない)", async () => {
    const order: string[] = [];
    db.$queryRaw.mockImplementation(async (...args: unknown[]) => { order.push(`sql:${sqlOf(args)}`); return [KIND_ROW]; });
    db.attachment.count.mockImplementation(async () => { order.push("count:attachment"); return 0; });
    db.reportInboxItem.count.mockImplementation(async () => { order.push("count:inbox"); return 0; });
    db.attachmentDocKind.delete.mockImplementation(async () => { order.push("delete"); return {}; });
    const res = await DELETE(del(), ctx());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: KID });
    expect(order[0]).toMatch(/FROM attachment_doc_kinds[\s\S]*FOR UPDATE/);
    expect(order.slice(1)).toEqual(["count:attachment", "count:inbox", "delete"]);
    expect(db.attachmentDocKind.delete).toHaveBeenCalledWith({ where: { id: KID } });
    const audit = writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ action: "doc_kind_delete", targetTable: "attachment_doc_kinds", targetId: KID, userId: "u1" });
    expect(audit.detail).toEqual({ code: CODE, stage: "pre_contract", attachmentCount: 0, inboxCount: 0, result: "deleted" });
    expect(JSON.stringify(audit.detail)).not.toContain("試しの種類");
    // 監査の画面でも伏せ字にならない(許可リストに載っている)。
    expect(sanitizeAuditDetail("doc_kind_delete", audit.detail)).toEqual(audit.detail);
  });

  it("消したあとは同じ名前でまた作れる(段階+名前の一意は行の削除で外れる・DB の一意制約は行にだけ掛かる)", () => {
    // 作る側の重なりの判定は DB の行(findMany)だけを見る=消した行は数えない。
    const src = readFileSync(join(process.cwd(), "src/app/api/doc-kinds/route.ts"), "utf8");
    expect(src).toMatch(/attachmentDocKind\.findMany\(\{\s*where: \{ stage \}/);
    const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
    const model = schema.slice(schema.indexOf("model AttachmentDocKind"), schema.indexOf("@@map(\"attachment_doc_kinds\")"));
    expect(model).toContain("@@unique([stage, name])");
    // 論理削除の列は無い(消した行が一意を握り続けない)。
    expect(model).not.toMatch(/deletedAt|isDeleted/);
  });
});

describe("GET /api/admin/doc-kinds(使われている件数)", () => {
  it("管理者でない → 403", async () => {
    asUser("office_staff", WRITE);
    expect((await USAGE()).status).toBe(403);
  });

  it("種類の id ごとに、添付と受け取り箱の件数を返す(添付はゴミ箱も含めて数える)", async () => {
    db.attachmentDocKind.findMany.mockResolvedValue([{ id: "k1", code: "custom_a" }, { id: "k2", code: "custom_b" }]);
    db.attachment.groupBy.mockResolvedValue([{ docKind: "custom_a", _count: { _all: 3 } }]);
    db.reportInboxItem.groupBy.mockResolvedValue([{ docKind: "custom_b", _count: { _all: 1 } }]);
    const res = await USAGE();
    expect(await res.json()).toEqual({ usage: { k1: { attachments: 3, inbox: 0 }, k2: { attachments: 0, inbox: 1 } } });
    expect(db.attachment.groupBy.mock.calls[0][0].where).toEqual({ docKind: { in: ["custom_a", "custom_b"] } });
  });

  it("作った種類が無ければ数えない", async () => {
    db.attachmentDocKind.findMany.mockResolvedValue([]);
    expect(await (await USAGE()).json()).toEqual({ usage: {} });
    expect(db.attachment.groupBy).not.toHaveBeenCalled();
  });
});

describe("管理 → 添付ファイルの種類の画面", () => {
  const src = readFileSync(join(process.cwd(), "src/app/(dashboard)/admin/doc-kinds/page.tsx"), "utf8").replace(/\r\n/g, "\n");
  it("削除ボタンは、管理者で・使われている件数が両方0の種類だけに出す", () => {
    expect(src).toContain("u.attachments === 0 && u.inbox === 0");
    expect(src).toMatch(/\{canManage && \([\s\S]*\{canDelete\(k\) && \(/);
    expect(src).toContain("if (!canManage) return;");
    expect(src).toContain("fetchCustomDocKindUsage()");
  });
  it("確認は ConfirmDialog・消せない理由はサーバーの文を出す", () => {
    expect(src).toContain("<ConfirmDialog");
    expect(src).toContain("deleteCustomDocKind(k.id)");
    expect(src).toContain("setError(e instanceof Error ? e.message");
  });
});
