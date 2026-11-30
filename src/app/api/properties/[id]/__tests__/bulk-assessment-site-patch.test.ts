import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";

// PATCH /api/properties/[id] — 一括査定の会社(2026-11-30 発注者)。
// mock の形は inquirer-lead-exclusion.test.ts を写す。
// mock の形は unit-only-fields-patch.test.ts を写す。⚠権限は本物(@/lib/permissions)で判定させる。

vi.mock("@/lib/api-helpers", () => ({
  ApiError: class extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  getApiSession: vi.fn(),
  getUserPermissions: vi.fn(),
  getOwnerDisplayConfig: vi.fn(),
  apiResponse: vi.fn((body: unknown, status = 200) => Response.json(body as object, { status })),
  handleApiError: vi.fn((e: { status?: number; message?: string; code?: string }) =>
    Response.json({ error: { message: e?.message, code: e?.code } }, { status: e?.status ?? 500 }),
  ),
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/display-level", () => ({ applyDisplayToOwner: vi.fn((x: unknown) => x) }));
vi.mock("@/lib/storage", () => ({ getStorage: vi.fn() }));
vi.mock("@/lib/storage/url-to-key", () => ({ extractStorageKeyFromUrl: vi.fn() }));
vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRow: vi.fn() }));
vi.mock("@/lib/edit-lock/service", () => ({ assertNotEditLockedByOther: vi.fn() }));
vi.mock("@/lib/building-link/apply", () => ({
  finalBuildingFields: vi.fn(),
  applyBuildingLink: vi.fn(),
  writeBuildingLinkAudit: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  default: {
    property: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), updateMany: vi.fn() },
    changeLog: { createMany: vi.fn() },
    importJobRow: { findFirst: vi.fn() },
    attachment: { groupBy: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { getApiSession, getUserPermissions, getOwnerDisplayConfig } from "@/lib/api-helpers";
import prisma from "@/lib/prisma";
import { PATCH } from "../route";

type PrismaMock = {
  property: { findUnique: Mock; findUniqueOrThrow: Mock; updateMany: Mock };
  changeLog: { createMany: Mock };
  importJobRow: { findFirst: Mock };
  attachment: { groupBy: Mock };
  $transaction: Mock;
};
const prismaMock = prisma as unknown as PrismaMock;
const txMock = {
  property: { updateMany: vi.fn(), findUnique: vi.fn(async () => ({ caseStatus: "hold" })) },
  deal: { findMany: vi.fn(async (): Promise<{ id: string; status: string }[]> => []), updateMany: vi.fn(async () => ({ count: 1 })) },
  changeLog: { create: vi.fn(async () => ({})) },
  dealDocFile: { updateMany: vi.fn(async () => ({ count: 0 })) },
  $queryRaw: vi.fn(async () => []),
};

const P = (resource: string, action: string) => ({ resource, action, granted: true });
const PERMS_EDITOR = [P("property", "read"), P("property", "write"), P("owner", "read"), P("owner_name", "full")];

const CURRENT = {
  id: "p1",
  version: 1,
  createdBy: "user-1",
  assignedTo: null,
  propertyType: "land",
  address: "東京都目黒区1-1",
  postalCode: null,
  lotNumber: null,
  buildingNumber: null,
  buildingName: null,
  buildingId: null,
  realEstateNumber: null,
  registryStatus: "unconfirmed",
  dmStatus: "hold",
  caseStatus: "contacting_owner",
  contractPlannedOn: null,
  settlementPlannedOn: null,
  introductionRoute: "bulk_assessment",
  bulkAssessmentSite: "home4u",
  inquirerName: "山田花子様",
  leadExclusionStatus: null,
  leadExclusionRequestedAt: null,
  leadExclusionDecidedAt: null,
  dmScenarioId: null,
  note: null,
};
const FULL_ROW = {
  ...CURRENT,
  assignee: null,
  creator: null,
  building: null,
  propertyOwners: [],
  photos: [],
  nextActions: [],
};

const ctx = { params: Promise.resolve({ id: "p1" }) };
const patchReq = (body: unknown) =>
  new Request("http://localhost/api/properties/p1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "X-Edit-Screen": "screen-1" },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof PATCH>[0];

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as Mock).mockResolvedValue({ id: "user-1", role: "admin" });
  (getUserPermissions as Mock).mockResolvedValue(PERMS_EDITOR);
  (getOwnerDisplayConfig as Mock).mockResolvedValue({ name: "full" });
  prismaMock.property.findUnique.mockResolvedValue(CURRENT);
  prismaMock.property.findUniqueOrThrow.mockResolvedValue({ ...FULL_ROW, version: 2 });
  prismaMock.changeLog.createMany.mockResolvedValue({ count: 0 });
  prismaMock.importJobRow.findFirst.mockResolvedValue(null);
  prismaMock.attachment.groupBy.mockResolvedValue([]);
  prismaMock.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(txMock));
  txMock.property.updateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => vi.useRealTimers());

const sentData = () => txMock.property.updateMany.mock.calls[0][0].data as Record<string, unknown>;
const changeLogs = () =>
  (prismaMock.changeLog.createMany.mock.calls[0]?.[0]?.data ?? []) as Array<{ fieldName: string; oldValue: string | null; newValue: string | null }>;

describe("PATCH /api/properties/[id] — 一括査定の会社", () => {
  it("★一括査定の物件は会社を選び直せる(変更履歴に残る)", async () => {
    const res = await PATCH(patchReq({ version: 1, bulkAssessmentSite: "takauru" }), ctx);
    expect(res.status).toBe(200);
    expect(sentData()).toMatchObject({ bulkAssessmentSite: "takauru" });
    expect(changeLogs()).toContainEqual(
      expect.objectContaining({ fieldName: "bulkAssessmentSite", oldValue: "home4u", newValue: "takauru" }),
    );
  });

  it("★不明(空)に戻せる", async () => {
    const res = await PATCH(patchReq({ version: 1, bulkAssessmentSite: null }), ctx);
    expect(res.status).toBe(200);
    expect(sentData()).toMatchObject({ bulkAssessmentSite: null });
  });

  it("★導入ルートを一括査定以外に変えたら、会社を送っていなくても空にする", async () => {
    const res = await PATCH(patchReq({ version: 1, introductionRoute: "web_inquiry" }), ctx);
    expect(res.status).toBe(200);
    expect(sentData()).toMatchObject({ introductionRoute: "web_inquiry", bulkAssessmentSite: null });
    expect(changeLogs()).toContainEqual(
      expect.objectContaining({ fieldName: "bulkAssessmentSite", oldValue: "home4u", newValue: null }),
    );
  });

  it("★一括査定でない物件には会社を入れられない(400・書かない)", async () => {
    prismaMock.property.findUnique.mockResolvedValue({ ...CURRENT, introductionRoute: "referral", bulkAssessmentSite: null });
    const res = await PATCH(patchReq({ version: 1, bulkAssessmentSite: "ieyi" }), ctx);
    expect(res.status).toBe(400);
    expect(txMock.property.updateMany).not.toHaveBeenCalled();
  });

  it("★知らない会社の値は断る", async () => {
    const res = await PATCH(patchReq({ version: 1, bulkAssessmentSite: "suumo" }), ctx);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(txMock.property.updateMany).not.toHaveBeenCalled();
  });

  it("関係のない保存では会社の欄を書かない", async () => {
    const res = await PATCH(patchReq({ version: 1, note: "メモ" }), ctx);
    expect(res.status).toBe(200);
    expect(sentData()).not.toHaveProperty("bulkAssessmentSite");
  });
});
