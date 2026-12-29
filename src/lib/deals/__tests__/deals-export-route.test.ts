import { describe, it, expect, vi, beforeEach } from "vitest";
import ExcelJS from "exceljs";
vi.mock("next/server", async () => (await import("./route-mocks")).nextServerMock());
vi.mock("@/lib/api-helpers", async () => (await import("./route-mocks")).apiHelpersMock());
const { writeAuditLog } = vi.hoisted(() => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/audit", () => ({ writeAuditLog }));
vi.mock("@/lib/prisma", () => ({
  default: {
    deal: { findMany: vi.fn(async () => []) },
    dealSettings: { findUnique: vi.fn(async () => null) },
    dealRateTable: { findMany: vi.fn(async () => []) },
    companyProfile: { findUnique: vi.fn(async () => null) },
  },
}));

import prismaMock from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { DEAL_ID, DEAL_PERMS } from "./route-mocks";

const EXPORT_PERMS = [...DEAL_PERMS, { resource: "csv_export", action: "read", granted: true }, { resource: "csv_export_personal", action: "read", granted: true }];
import { GET } from "../../../app/api/deals/export/route";
import { DEAL_LIST_XLSX_MAX } from "../list-xlsx";
import { sanitizeAuditDetail } from "@/lib/audit-log-detail-safety";

type Fn = ReturnType<typeof vi.fn>;
const pm = prismaMock as never as { deal: { findMany: Fn } };
const arg0 = () => pm.deal.findMany.mock.calls[0][0];

// すべて架空の値。
const dbRow = (over: Record<string, unknown> = {}) => ({
  id: DEAL_ID, dealNo: "2026-0001", name: "2026-0001", businessType: "brokerage", tradeSide: "seller", status: "contracted",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "unit", hasOc: false,
  contractAt: new Date("2026-11-20T01:00:00Z"), contractPlace: null, settlementAt: new Date("2026-12-25T01:00:00Z"), settlementPlace: null,
  price: BigInt(42_800_000), buildingTax: null, deposit: BigInt(4_280_000), taxRateBp: 1000,
  propertySnapshot: { buildingName: "試験マンション", roomNo: "302", address: "東京都試験区試験町一丁目" }, counterpartyBroker: {},
  assessments: [], costs: {}, settlementTerms: {}, leases: [], overrides: { brokerageFee: 1_000_000 }, payments: {}, planInputs: {}, targetParcels: null, checklistState: {},
  version: 1, createdAt: new Date("2026-11-01T00:00:00Z"), updatedAt: new Date("2026-11-01T00:00:00Z"),
  parties: [{ id: "p1", role: "seller", partyType: "individual", name: "試験 売主A", representative: null, address: null, phone: null, shareNum: null, shareDen: null, isSelf: false, sortOrder: 0, version: 1 }],
  assignee: { name: "担当A" },
  scheduleItems: [
    { label: "精算書を作成", dueDate: new Date("2026-12-18T00:00:00Z"), completedAt: null, excludedAt: null, preIntroduction: false },
    { label: "前からの作業", dueDate: new Date("2026-11-01T00:00:00Z"), completedAt: null, excludedAt: null, preIntroduction: true },
    { label: "司法書士に依頼", dueDate: new Date("2026-11-21T00:00:00Z"), completedAt: new Date("2026-11-21T03:00:00Z"), excludedAt: null, preIntroduction: false },
  ],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-20T03:00:00Z"));
  (getApiSession as Fn).mockResolvedValue({ id: "u-office", role: "office_staff" });
  (getUserPermissions as Fn).mockResolvedValue(EXPORT_PERMS);
  pm.deal.findMany.mockResolvedValue([dbRow()]);
});

describe("GET /api/deals/export", () => {
  it("取引を見る権限が無ければ 403(取引を読まない・記録も残さない)", async () => {
    (getUserPermissions as Fn).mockResolvedValue([]);
    expect((await GET(new Request("http://x/api/deals/export"))).status).toBe(403);
    expect(pm.deal.findMany).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
  it("取引を見られても、出力の権限(csv_export・csv_export_personal)のどれかが無ければ 403(名前をまとめて持ち出せない)", async () => {
    for (const missing of ["csv_export", "csv_export_personal", "deal"]) {
      vi.clearAllMocks();
      (getUserPermissions as Fn).mockResolvedValue(EXPORT_PERMS.filter((p) => p.resource !== missing));
      expect((await GET(new Request("http://x/api/deals/export"))).status, missing).toBe(403);
      expect(pm.deal.findMany, missing).not.toHaveBeenCalled();
      expect(writeAuditLog, missing).not.toHaveBeenCalled();
    }
  });
  it("一覧と同じ絞り込みで、ページをまたいで全部(上限+1件まで)を新しい順に読む", async () => {
    const res = await GET(new Request("http://x/api/deals/export?status=contracted&businessType=resale&assignee=me&q=試験&page=3"));
    expect(res.status).toBe(200);
    const arg = pm.deal.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      status: "contracted", businessType: "resale", assigneeId: "u-office",
      OR: [
        { name: { contains: "試験", mode: "insensitive" } },
        { dealNo: { contains: "試験" } },
        { propertySnapshot: { path: ["buildingName"], string_contains: "試験", mode: "insensitive" } },
        { propertySnapshot: { path: ["address"], string_contains: "試験", mode: "insensitive" } },
      ],
    });
    expect(arg.take).toBe(DEAL_LIST_XLSX_MAX + 1);
    expect(arg.skip).toBeUndefined();
    expect(arg.orderBy).toEqual([{ createdAt: "desc" }]);
  });
  it("Excel を返す(保存の名前・キャッシュしない)・中身は取引の値", async () => {
    const res = await GET(new Request("http://x/api/deals/export"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Content-Disposition")).toContain('filename="deals-2026-12-20.xlsx"');
    expect(res.headers.get("Content-Disposition")).toContain(encodeURIComponent("取引の一覧_2026-12-20.xlsx"));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await res.arrayBuffer()) as never);
    const r = wb.getWorksheet("取引の一覧")!.getRow(5);
    expect(r.getCell(1).value).toBe("2026-0001");
    expect(r.getCell(2).value).toBe("試験マンション 302");
    expect(r.getCell(6).value).toBe("試験 売主A");
    expect(r.getCell(8).value).toBe(42_800_000);
    // 手で直した手数料(税抜 100万円)の税込。売主側なので売主の列だけ。
    expect(r.getCell(14).value).toBe(1_100_000);
    expect(r.getCell(15).value).toBeNull();
    expect(r.getCell(16).value).toBe("担当A");
    expect(r.getCell(18).value).toBe("1／3");
    // 期限が過ぎた数に、作った時点で過ぎていた「前からの作業」は入れない。
    expect(r.getCell(19).value).toBe(1);
    expect(arg0().select.scheduleItems.select.preIntroduction).toBe(true);
  });
  it("保存したことを記録に残す(件数と絞り込みの種類だけ・探した言葉や名前は入れない)", async () => {
    await GET(new Request("http://x/api/deals/export?q=試験&assignee=me"));
    expect(writeAuditLog).toHaveBeenCalledTimes(1);
    const log = writeAuditLog.mock.calls[0][0];
    expect(log).toMatchObject({
      userId: "u-office", action: "deal_list_export", targetTable: "deals",
      detail: { count: 1, format: "xlsx", status: null, businessType: null, assignee: "me", hasQuery: true },
    });
    expect(JSON.stringify(log)).not.toContain("試験");
    // 記録の画面で伏せ字にならない(中身は選択肢のキーと数だけ)。
    expect(sanitizeAuditDetail("deal_list_export", { ...log.detail, status: "contracted", businessType: "resale" }))
      .toEqual({ count: 1, format: "xlsx", status: "contracted", businessType: "resale", assignee: "me", hasQuery: true });
  });
  it("上限を超えたら 400(途中までの表は渡さない・記録も残さない)", async () => {
    pm.deal.findMany.mockResolvedValue(Array.from({ length: DEAL_LIST_XLSX_MAX + 1 }, () => dbRow()));
    const res = await GET(new Request("http://x/api/deals/export"));
    expect(res.status).toBe(400);
    expect(writeAuditLog).not.toHaveBeenCalled();
  });
  it("知らない状態の値は 400 台で止まる(全部を出してしまわない)", async () => {
    const res = await GET(new Request("http://x/api/deals/export?status=unknown"));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(pm.deal.findMany).not.toHaveBeenCalled();
  });
});
