import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from "vitest";

// PATCH /api/properties/[id] — 画面の動きの改善 P6(M66): 物件一覧から担当者だけを送る保存(2026-12-22)。
// 一覧から送る中身({ assignedTo, version })で、今の窓口の権限・行の確かめ・鍵・版・記録がそのまま効くことを固定する。
// mock の形は bulk-assessment-site-patch.test.ts を写す。⚠権限は本物(@/lib/permissions)で判定させる。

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
const { writeAuditLog } = vi.hoisted(() => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/audit", () => ({ writeAuditLog }));
vi.mock("@/lib/display-level", () => ({ applyDisplayToOwner: vi.fn((x: unknown) => x) }));
vi.mock("@/lib/storage", () => ({ getStorage: vi.fn() }));
vi.mock("@/lib/storage/url-to-key", () => ({ extractStorageKeyFromUrl: vi.fn() }));
vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRow: vi.fn() }));
const { assertNotEditLockedByOther } = vi.hoisted(() => ({ assertNotEditLockedByOther: vi.fn() }));
vi.mock("@/lib/edit-lock/service", () => ({ assertNotEditLockedByOther }));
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
import { ApiError } from "@/lib/api-helpers";
import { buildInlinePropertyPatch } from "@/lib/properties/inline-save";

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

const NEW_ASSIGNEE = "22222222-2222-4222-8222-222222222222";
const inlineBody = (version = 1) => buildInlinePropertyPatch("assignedTo", NEW_ASSIGNEE, version);

describe("PATCH /api/properties/[id] — 一覧から担当者だけを直す(M66)", () => {
  it("★送る中身は担当者と版だけ・書くのも担当者だけ・記録は今の保存と同じ(直した項目の名前だけ)", async () => {
    expect(Object.keys(inlineBody()).sort()).toEqual(["assignedTo", "version"]);
    const res = await PATCH(patchReq(inlineBody()), ctx);
    expect(res.status).toBe(200);
    const data = txMock.property.updateMany.mock.calls[0][0].data as Record<string, unknown>;
    expect(data).toMatchObject({ assignedTo: NEW_ASSIGNEE });
    expect(Object.keys(data).filter((k) => k !== "version" && k !== "updatedBy" && k !== "updatedAt")).toEqual(["assignedTo"]);
    const logs = (prismaMock.changeLog.createMany.mock.calls[0]?.[0]?.data ?? []) as Array<{ fieldName: string }>;
    expect(logs.map((l) => l.fieldName)).toEqual(["assignedTo"]);
    expect(writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "update", targetTable: "properties", targetId: "p1", detail: { updatedFields: ["assignedTo"] } }));
  });

  it("★物件を直す権限が無ければ断る(書かない・記録しない)", async () => {
    (getUserPermissions as Mock).mockResolvedValue([P("property", "read")]);
    const res = await PATCH(patchReq(inlineBody()), ctx);
    expect(res.status).toBe(403);
    expect(txMock.property.updateMany).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("★現地担当は、自分が作った・担当の物件でなければ断る", async () => {
    (getApiSession as Mock).mockResolvedValue({ id: "user-9", role: "field_staff" });
    const res = await PATCH(patchReq(inlineBody()), ctx);
    expect(res.status).toBe(403);
    expect(txMock.property.updateMany).not.toHaveBeenCalled();
  });

  it("★現地担当でも、自分が担当の物件なら直せる(鍵をかけたあとにも行を読み直して確かめる)", async () => {
    (getApiSession as Mock).mockResolvedValue({ id: "user-9", role: "field_staff" });
    prismaMock.property.findUnique.mockResolvedValue({ ...CURRENT, assignedTo: "user-9" });
    txMock.property.findUnique.mockImplementation(async () => ({ caseStatus: "hold", createdBy: "user-1", assignedTo: "user-9" }) as never);
    const res = await PATCH(patchReq(inlineBody()), ctx);
    expect(res.status).toBe(200);
  });

  it("★ほかの画面が編集中なら断る(鍵の確かめは今のまま・一覧は鍵を送らない)", async () => {
    assertNotEditLockedByOther.mockRejectedValueOnce(new ApiError(423, "他の画面で編集中です", "EDIT_LOCKED"));
    const res = await PATCH(patchReq(inlineBody()), ctx);
    expect(res.status).toBe(423);
    expect(txMock.property.updateMany).not.toHaveBeenCalled();
    expect(assertNotEditLockedByOther).toHaveBeenCalledWith(txMock, expect.objectContaining({ resourceType: "property", resourceId: "p1", lockId: null }));
  });

  it("★先に保存されていたら(版が違う)断る", async () => {
    const res = await PATCH(patchReq(inlineBody(0)), ctx);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "VERSION_CONFLICT" } });
    expect(txMock.property.updateMany).not.toHaveBeenCalled();
  });
});
