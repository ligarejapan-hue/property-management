/**
 * 中止の取引を消す(2026-12-11 発注者・実機確認の架空の取引を画面で片付ける)。
 * DELETE /api/deals/:id — 管理者(user_management:write)だけ・状態が中止・発行した書類/提出用リンク/振り分けた添付が0件。
 * ロックは物件の行 → 取引の行。版の番号の不一致は 409。消したら物件の日付をそろえ直す。監査は取引番号・状態・件数だけ。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const { syncCaseDatesFromDeals, lockPropertyRow, writeAuditLog, order } = vi.hoisted(() => {
  const order: string[] = [];
  return {
    order,
    syncCaseDatesFromDeals: vi.fn(async () => { order.push("syncDates"); }),
    lockPropertyRow: vi.fn(async () => { order.push("lockProperty"); }),
    writeAuditLog: vi.fn(),
  };
});
vi.mock("next/server", async () => (await import("./route-mocks")).nextServerMock());
vi.mock("@/lib/api-helpers", async () => (await import("./route-mocks")).apiHelpersMock());
vi.mock("@/lib/audit", () => ({ writeAuditLog }));
vi.mock("@/lib/deals/case-dates-sync", async (orig) => ({ ...(await orig<typeof import("../case-dates-sync")>()), syncCaseDatesFromDeals }));
vi.mock("@/lib/property-record-guard", async (orig) => ({ ...(await orig<typeof import("@/lib/property-record-guard")>()), lockPropertyRow }));
vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    deal: { findUnique: vi.fn(), delete: vi.fn(async () => ({})) },
    dealDocument: { count: vi.fn(async () => 0) },
    dealDocLink: { count: vi.fn(async () => 0) },
    attachment: { count: vi.fn(async () => 0) },
    dealMailSend: { count: vi.fn(async () => 0) },
    $queryRaw: vi.fn(async () => [{ id: "locked" }]),
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

import prismaMock from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { DEAL_ID, PROP_ID, DEAL_PERMS } from "./route-mocks";
import { DELETE } from "../../../app/api/deals/[id]/route";
import { sanitizeAuditDetail } from "@/lib/audit-log-detail-safety";

type Fn = ReturnType<typeof vi.fn>;
const pm = prismaMock as never as {
  deal: { findUnique: Fn; delete: Fn };
  dealDocument: { count: Fn };
  dealDocLink: { count: Fn };
  attachment: { count: Fn };
  dealMailSend: { count: Fn };
  $queryRaw: Fn;
  $transaction: Fn;
};
const ADMIN = [...DEAL_PERMS, { resource: "user_management", action: "write", granted: true }];
const ctx = { params: Promise.resolve({ id: DEAL_ID }) };
const del = (q = "?version=3", init: RequestInit = {}) => new Request(`http://x/api/deals/${DEAL_ID}${q}`, { method: "DELETE", ...init });
const lockedRow = (over: Record<string, unknown> = {}) => ({
  dealNo: "2099-0001", status: "cancelled", version: 3, propertyId: PROP_ID, _count: { parties: 2, scheduleItems: 5 }, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  (getApiSession as Fn).mockResolvedValue({ id: "u-admin", role: "admin" });
  (getUserPermissions as Fn).mockResolvedValue(ADMIN);
  // 1回目=ロック前の物件の読み、2回目=ロック後の読み直し。
  pm.deal.findUnique.mockReset();
  pm.deal.findUnique.mockResolvedValueOnce({ propertyId: PROP_ID }).mockResolvedValueOnce(lockedRow());
  pm.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => { order.push(`sql:${strings.join("?")}`); return [{ id: "locked" }]; });
  pm.dealDocument.count.mockResolvedValue(0);
  pm.dealDocLink.count.mockResolvedValue(0);
  pm.attachment.count.mockResolvedValue(0);
  pm.dealMailSend.count.mockResolvedValue(0);
  pm.deal.delete.mockImplementation(async () => { order.push("delete"); return {}; });
});

describe("DELETE /api/deals/[id]", () => {
  it("管理者でない(取引の書き込みはできる) → 403・何も読まない", async () => {
    (getUserPermissions as Fn).mockResolvedValue(DEAL_PERMS);
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(403);
    expect(pm.deal.findUnique).not.toHaveBeenCalled();
    expect(pm.deal.delete).not.toHaveBeenCalled();
  });

  it("版の番号が無い → 422", async () => {
    const res = await DELETE(del(""), ctx);
    expect(res.status).toBe(422);
    expect(pm.deal.delete).not.toHaveBeenCalled();
  });

  it("版の番号は本文の { version } でも受ける", async () => {
    const res = await DELETE(del("", { body: JSON.stringify({ version: 3 }) }), ctx);
    expect(res.status).toBe(200);
  });

  it("取引が無い → 404", async () => {
    pm.deal.findUnique.mockReset();
    pm.deal.findUnique.mockResolvedValue(null);
    expect((await DELETE(del(), ctx)).status).toBe(404);
  });

  it("版の番号の不一致 → 409 VERSION_CONFLICT・消えない", async () => {
    const res = await DELETE(del("?version=2"), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("VERSION_CONFLICT");
    expect(pm.deal.delete).not.toHaveBeenCalled();
  });

  it("ロックの間に物件が差し替わった → 409・消えない", async () => {
    pm.deal.findUnique.mockReset();
    pm.deal.findUnique.mockResolvedValueOnce({ propertyId: PROP_ID }).mockResolvedValueOnce(lockedRow({ propertyId: null }));
    expect((await DELETE(del(), ctx)).status).toBe(409);
    expect(pm.deal.delete).not.toHaveBeenCalled();
  });

  it.each(["considering", "contracted", "settled"])("状態が %s(中止でない) → 409 NOT_CANCELLED・消えない", async (status) => {
    pm.deal.findUnique.mockReset();
    pm.deal.findUnique.mockResolvedValueOnce({ propertyId: PROP_ID }).mockResolvedValueOnce(lockedRow({ status }));
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("NOT_CANCELLED");
    expect(pm.deal.delete).not.toHaveBeenCalled();
  });

  it.each([
    ["発行した書類", "dealDocument", "発行した書類 1 件"],
    ["提出用リンク", "dealDocLink", "提出用リンク 1 件"],
    ["振り分けた添付", "attachment", "この取引に振り分けた添付 1 件"],
    ["メールの送付履歴", "dealMailSend", "メールの送付履歴 1 件"],
  ] as const)("%sがある → 409 DEAL_HAS_RECORDS(理由の文つき)・消えない", async (_l, table, text) => {
    pm[table].count.mockResolvedValue(1);
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("DEAL_HAS_RECORDS");
    expect(body.error.message).toContain(text);
    expect(pm.deal.delete).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("添付はゴミ箱の分も数える(物件ごと消えた添付だけ除く)", async () => {
    await DELETE(del(), ctx);
    expect(pm.attachment.count).toHaveBeenCalledWith({ where: { dealId: DEAL_ID, NOT: { isDeleted: true, propertyId: null } } });
    expect(pm.dealDocument.count).toHaveBeenCalledWith({ where: { dealId: DEAL_ID } });
    expect(pm.dealDocLink.count).toHaveBeenCalledWith({ where: { dealId: DEAL_ID } });
    expect(pm.dealMailSend.count).toHaveBeenCalledWith({ where: { dealId: DEAL_ID } });
  });

  // 2026-12-11 夕方(実機確認): 物件を画面から消すと添付はゴミ箱に入り propertyId は空になる(FK SET NULL)。
  // 数え方の条件を、実際の行に当てて確かめる(where の中身を写した小さな判定)。
  describe("物件ごと消えた添付", () => {
    type Row = { dealId: string; isDeleted: boolean; propertyId: string | null };
    const countBy = (rows: Row[]) => async (args: { where: { dealId: string; NOT?: { isDeleted: boolean; propertyId: null } } }) =>
      rows.filter((r) => {
        if (r.dealId !== args.where.dealId) return false;
        const not = args.where.NOT;
        if (not && r.isDeleted === not.isDeleted && r.propertyId === not.propertyId) return false;
        return true;
      }).length;
    it.each([
      ["ゴミ箱・物件なし(物件ごと消えた) → 消せる", { isDeleted: true, propertyId: null }, 200],
      ["ゴミ箱・物件あり(戻せる) → 消せない", { isDeleted: true, propertyId: "p-1" }, 409],
      ["ゴミ箱でない・物件あり → 消せない", { isDeleted: false, propertyId: "p-1" }, 409],
      ["ゴミ箱でない・物件なし → 消せない", { isDeleted: false, propertyId: null }, 409],
    ] as const)("%s", async (_l, row, status) => {
      pm.attachment.count.mockImplementation(countBy([{ dealId: DEAL_ID, ...row }]));
      const res = await DELETE(del(), ctx);
      expect(res.status).toBe(status);
      if (status === 200) expect(pm.deal.delete).toHaveBeenCalled();
      else expect(pm.deal.delete).not.toHaveBeenCalled();
    });
  });

  it("数えた後に DB の RESTRICT(P2003)に当たっても素の 500 にしない → 409", async () => {
    pm.deal.delete.mockRejectedValue(Object.assign(new Error("fk"), { code: "P2003" }));
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("DEAL_HAS_RECORDS");
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("条件を満たす → 物件の行 → 取引の行の順に押さえて消し、物件の日付をそろえ直す・監査に個人情報を入れない", async () => {
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: DEAL_ID });
    expect(order[0]).toBe("lockProperty");
    expect(order[1]).toMatch(/FROM "deals" WHERE "id" = \?::uuid FOR UPDATE/);
    expect(order.slice(2)).toEqual(["delete", "syncDates"]);
    expect(lockPropertyRow).toHaveBeenCalledWith(expect.anything(), PROP_ID);
    expect(pm.deal.delete).toHaveBeenCalledWith({ where: { id: DEAL_ID } });
    expect(syncCaseDatesFromDeals).toHaveBeenCalledWith(expect.anything(), { propertyId: PROP_ID, changedBy: "u-admin" });
    const audit = writeAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({ userId: "u-admin", action: "deal_delete", targetTable: "deals", targetId: DEAL_ID });
    expect(Object.keys(audit.detail).sort()).toEqual(["dealNo", "deletedAt", "partyCount", "propertyId", "scheduleItemCount", "status"]);
    expect(audit.detail).toMatchObject({ dealNo: "2099-0001", status: "cancelled", partyCount: 2, scheduleItemCount: 5 });
    // 監査の画面でも伏せ字にならない(許可リストに載っている)=PII のキーは無い。
    expect(sanitizeAuditDetail("deal_delete", audit.detail)).toEqual(audit.detail);
  });

  it("物件の無い取引 → 物件の行は押さえず、日付のそろえ直しもしない", async () => {
    pm.deal.findUnique.mockReset();
    pm.deal.findUnique.mockResolvedValueOnce({ propertyId: null }).mockResolvedValueOnce(lockedRow({ propertyId: null }));
    const res = await DELETE(del(), ctx);
    expect(res.status).toBe(200);
    expect(lockPropertyRow).not.toHaveBeenCalled();
    expect(syncCaseDatesFromDeals).not.toHaveBeenCalled();
  });
});

describe("取引の詳しい画面の「この取引を削除」", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
  it("GET が canDelete を返す(管理者で・中止のときだけ)", () => {
    const src = read("src/app/api/deals/[id]/route.ts");
    expect(src).toContain('const canDelete = hasPermission(perms, "user_management", "write") && row.status === "cancelled";');
  });
  it("画面は canDelete で・中止のときだけボタンを出す", () => {
    const src = read("src/app/(dashboard)/deals/[id]/page.tsx");
    expect(src).toMatch(/\{data\.canDelete === true && deal\.status === "cancelled" && \(\s*<DealDeleteButton dealId=\{deal\.id\} version=\{deal\.version\} \/>/);
  });
  it("ボタンは Button・確認は ConfirmDialog・消せたら取引の一覧へ・消せない理由はサーバーの文", () => {
    const src = read("src/components/deals/deal-delete-button.tsx");
    expect(src).toContain("<Button");
    expect(src).not.toMatch(/<button\b/);
    expect(src).toContain("<ConfirmDialog");
    expect(src).toContain('router.push("/deals")');
    expect(src).toContain("setError(errorText(e))");
    expect(src).toContain("dealsApi.remove(dealId, version)");
  });
});
