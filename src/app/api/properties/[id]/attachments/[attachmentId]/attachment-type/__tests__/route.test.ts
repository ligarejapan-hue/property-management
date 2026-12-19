/**
 * PATCH /api/properties/[id]/attachments/[attachmentId]/attachment-type — 「謄本に移す」「通常に戻す」(2026-12-14 発注者)。
 * 権限(物件の編集+謄本を見る)・本人確認書類は移さない・PDF だけ・この物件の保存場所だけ・ロックの中で読み直す・
 * 戻せるのは移したものだけ(操作の記録を同じ取引の中で書く)・登記状況(案a)・監査にファイル名を出さない。
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  return { NextRequest: MockNextRequest };
});
vi.mock("@/lib/api-helpers", () => {
  class MockApiError extends Error {
    status: number; code: string;
    constructor(status: number, message: string, code = "ERROR") { super(message); this.status = status; this.code = code; }
  }
  return {
    ApiError: MockApiError,
    getApiSession: vi.fn(),
    getUserPermissions: vi.fn(),
    handleApiError: vi.fn((e: { status?: number; message?: string; code?: string; name?: string }) =>
      Response.json({ error: { message: e?.message, code: e?.code ?? e?.name } }, { status: e?.status ?? (e?.name === "ZodError" ? 422 : 500) })),
    apiResponse: vi.fn((data: unknown, status = 200) => Response.json(data, { status })),
  };
});
const h = vi.hoisted(() => ({
  lock: vi.fn(),
  read: vi.fn(),
  isPdf: vi.fn(),
  head: vi.fn(),
  fill: vi.fn(),
  raise: vi.fn(),
  revert: vi.fn(),
}));
vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRecordForWrite: h.lock }));
vi.mock("@/lib/storage", () => ({
  getStorage: () => ({ keyFromUrl: (u: string) => u.replace(/^\/uploads\//, ""), read: h.read }),
}));
vi.mock("@/lib/pdf-extract", () => ({ isPdfBuffer: h.isPdf }));
vi.mock("@/lib/attachments/registry-count-classify", () => ({
  readRegistryHeadForSave: h.head,
  registryTypeFromText: (t: string | null) => (t === "全部事項" ? "all" : null),
}));
vi.mock("@/lib/registry-pdf/fill-areas", () => ({ fillBasicInfoFromRegistryPdfBestEffort: h.fill }));
vi.mock("@/lib/registry-basic-info", () => ({ registryFillNotice: () => "反映の知らせ" }));
vi.mock("@/lib/registry-status-auto", () => ({
  autoMarkRegistryObtainedWithLogId: h.raise,
  autoRevertRegistryObtainedAfterMoveBack: h.revert,
}));
vi.mock("@/lib/doc-classify/assign", () => ({
  docColumnsForNewAttachment: () => ({ docStage: "pre_contract", docKind: "drawings", docTitle: "図面", docConfidence: "high" }),
}));
vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    attachment: {
      findUnique: vi.fn(),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 0),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "a", type: data.type, registryCertificateType: data.registryCertificateType ?? null })),
    },
    auditLog: { create: vi.fn(), findMany: vi.fn(async () => []) },
    changeLog: { findFirst: vi.fn(async () => null) },
    property: { findUnique: vi.fn() },
    driveSyncFile: { findFirst: vi.fn(async () => null) },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { PATCH } from "../route";

type M = Mock;
const pm = prisma as unknown as {
  attachment: { findUnique: M; findMany: M; count: M; update: M };
  auditLog: { create: M; findMany: M };
  changeLog: { findFirst: M };
  property: { findUnique: M };
  driveSyncFile: { findFirst: M };
  $transaction: M;
};
const PROP = "11111111-1111-4111-8111-111111111111";
const ATT = "22222222-2222-4222-8222-222222222222";
const LOG = "33333333-3333-4333-8333-333333333333";
const PERMS = [
  { resource: "property", action: "write", granted: true },
  { resource: "registry_pdf", action: "preview", granted: true },
];

function ctx() { return { params: Promise.resolve({ id: PROP, attachmentId: ATT }) }; }
function req(body: unknown) {
  const text = JSON.stringify(body);
  return new Request("http://t/", { method: "PATCH", body: text, headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) } });
}
function att(over: Record<string, unknown> = {}) {
  return {
    targetType: "property", targetId: PROP, isDeleted: false, type: "general", docKind: null,
    fileUrl: `/uploads/properties/${PROP}/a.pdf`, fileName: "秘密の名前.pdf", driveFileId: null,
    property: { createdBy: "u1", assignedTo: null },
    ...over,
  };
}
const toRegistry = () => PATCH(req({ type: "registry" }) as never, ctx() as never);
const toGeneral = () => PATCH(req({ type: "general" }) as never, ctx() as never);

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as unknown as M).mockResolvedValue({ id: "u1", role: "admin" });
  (getUserPermissions as unknown as M).mockResolvedValue(PERMS);
  pm.attachment.findUnique.mockResolvedValue(att());
  pm.attachment.count.mockResolvedValue(0);
  pm.auditLog.findMany.mockResolvedValue([]);
  pm.changeLog.findFirst.mockResolvedValue(null);
  pm.property.findUnique.mockResolvedValue({ buildingName: null, roomNo: null, address: null, registryStatus: "obtained" });
  pm.driveSyncFile.findFirst.mockResolvedValue(null);
  h.read.mockResolvedValue({ body: Buffer.from("%PDF-1.4") });
  h.isPdf.mockReturnValue(true);
  h.head.mockResolvedValue("全部事項");
  h.fill.mockResolvedValue({ filled: [] });
  h.raise.mockResolvedValue({ raised: true, changeLogId: LOG });
  h.revert.mockResolvedValue(true);
});

describe("権限と対象", () => {
  it("物件の編集が無い・謄本を見られない人は 403(読む前に止める)", async () => {
    for (const perms of [[PERMS[1]], [PERMS[0]]]) {
      (getUserPermissions as unknown as M).mockResolvedValueOnce(perms);
      const res = await toRegistry();
      expect(res.status).toBe(403);
    }
    expect(pm.attachment.findUnique).not.toHaveBeenCalled();
  });
  it("別の物件の添付・削除済みは 404", async () => {
    pm.attachment.findUnique.mockResolvedValueOnce(att({ targetId: "other" }));
    expect((await toRegistry()).status).toBe(404);
    pm.attachment.findUnique.mockResolvedValueOnce(att({ isDeleted: true }));
    expect((await toRegistry()).status).toBe(404);
  });
  it("担当外の物件は 403", async () => {
    (getApiSession as unknown as M).mockResolvedValue({ id: "u9", role: "field_staff" });
    pm.attachment.findUnique.mockResolvedValueOnce(att({ property: { createdBy: "u1", assignedTo: "u1" } }));
    expect((await toRegistry()).status).toBe(403);
  });
  it("知らない値・余計な項目は受け付けない", async () => {
    expect((await PATCH(req({ type: "report" }) as never, ctx() as never)).status).toBe(422);
    expect((await PATCH(req({ type: "registry", x: 1 }) as never, ctx() as never)).status).toBe(422);
  });
});

describe("謄本に移す", () => {
  it("ロックの中で読み直して謄本にし、取得済に上げ、記録を同じ取引の中で書く(ファイル名は出さない)", async () => {
    const res = await toRegistry();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ type: "registry", movedFromGeneral: true, statusRaised: true, registryNotice: "反映の知らせ" });
    expect(h.lock.mock.invocationCallOrder[0]).toBeLessThan(pm.attachment.update.mock.invocationCallOrder[0]);
    expect(pm.attachment.update.mock.calls[0][0].data).toEqual({
      type: "registry", registryCertificateType: "all", docStage: null, docKind: null, docTitle: null, docConfidence: null,
    });
    const audit = pm.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ action: "attachment_type_change", targetTable: "attachments", targetId: ATT });
    expect(audit.detail).toEqual({ propertyId: PROP, from: "general", to: "registry", statusRaised: true, statusChangeLogId: LOG });
    expect(JSON.stringify(audit)).not.toContain("秘密の名前");
    expect(h.fill).toHaveBeenCalledWith(expect.objectContaining({ propertyId: PROP, headText: "全部事項" }));
  });
  it("本人確認書類は 422(ロックの中でも見る)", async () => {
    pm.attachment.findUnique.mockResolvedValueOnce(att({ docKind: "identity_document" }));
    expect((await toRegistry()).status).toBe(422);
    pm.attachment.findUnique
      .mockResolvedValueOnce(att())
      .mockResolvedValueOnce({ isDeleted: false, type: "general", targetId: PROP, docKind: "identity_document" });
    expect((await toRegistry()).status).toBe(422);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });
  it("PDF でないファイル・この物件の保存場所の外のファイルは移さない", async () => {
    h.isPdf.mockReturnValueOnce(false);
    expect((await toRegistry()).status).toBe(422);
    pm.attachment.findUnique.mockResolvedValueOnce(att({ fileUrl: "/uploads/properties/other/a.pdf" }));
    expect((await toRegistry()).status).toBe(404);
    pm.attachment.findUnique.mockResolvedValueOnce(att({ fileUrl: `/uploads/properties/${PROP}/../other/a.pdf` }));
    expect((await toRegistry()).status).toBe(404);
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });
  it("反響資料・査定報告書は移さない(422)・もう謄本なら 409", async () => {
    pm.attachment.findUnique.mockResolvedValueOnce(att({ type: "report" }));
    expect((await toRegistry()).status).toBe(422);
    pm.attachment.findUnique.mockResolvedValueOnce(att({ type: "registry" }));
    expect((await toRegistry()).status).toBe(409);
  });
  it("読んでからロックまでの間に種類が変わっていたら 409 で書かない", async () => {
    pm.attachment.findUnique
      .mockResolvedValueOnce(att())
      .mockResolvedValueOnce({ isDeleted: false, type: "registry", targetId: PROP, docKind: null });
    expect((await toRegistry()).status).toBe(409);
    expect(pm.attachment.update).not.toHaveBeenCalled();
    expect(pm.auditLog.create).not.toHaveBeenCalled();
  });
  it("取得済に上げなかったときは、記録にもそう残す", async () => {
    h.raise.mockResolvedValueOnce({ raised: false, changeLogId: null });
    await toRegistry();
    expect(pm.auditLog.create.mock.calls[0][0].data.detail).toMatchObject({ statusRaised: false, statusChangeLogId: null });
  });
});

describe("通常に戻す", () => {
  const registryRow = (over: Record<string, unknown> = {}) => att({ type: "registry", ...over });
  const fresh = (over: Record<string, unknown> = {}) => ({
    isDeleted: false, type: "registry", targetId: PROP, fileName: "秘密の名前.pdf", driveFileId: null, ...over,
  });
  const moved = (detail: Record<string, unknown> = {}) => ({
    targetId: ATT, detail: { propertyId: PROP, from: "general", to: "registry", statusRaised: true, statusChangeLogId: LOG, ...detail },
  });

  beforeEach(() => {
    pm.attachment.findUnique.mockReset();
    pm.attachment.findUnique.mockResolvedValueOnce(registryRow()).mockResolvedValueOnce(fresh());
  });

  it("移した記録が無い謄本(有料取得・最初から謄本)は 409 で戻さない", async () => {
    pm.auditLog.findMany.mockResolvedValueOnce([]);
    const res = await toGeneral();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("NOT_MOVED_TO_REGISTRY");
    expect(pm.attachment.update).not.toHaveBeenCalled();
  });
  it("いちばん新しい記録が「戻した」なら 409", async () => {
    pm.auditLog.findMany.mockResolvedValueOnce([{ targetId: ATT, detail: { to: "general" } }, moved()]);
    expect((await toGeneral()).status).toBe(409);
  });
  it("移したものは戻せる・書類の4列を付け直す・謄本0件で自動で上げたままなら未確認へ", async () => {
    pm.auditLog.findMany
      .mockResolvedValueOnce([moved()]) // latestTypeChanges
      .mockResolvedValueOnce([moved()]); // この物件の「移した」記録
    pm.changeLog.findFirst.mockResolvedValueOnce({ id: LOG, source: "auto", newValue: "obtained" });
    const res = await toGeneral();
    expect(res.status).toBe(200);
    expect((await res.json())).toMatchObject({ type: "general", statusReverted: true });
    expect(pm.attachment.update.mock.calls[0][0].data).toEqual({
      type: "general", registryCertificateType: null, docStage: "pre_contract", docKind: "drawings", docTitle: "図面", docConfidence: "high",
    });
    expect(h.revert).toHaveBeenCalledWith(expect.anything(), { propertyId: PROP, changedBy: "u1" });
    const audit = pm.auditLog.create.mock.calls[0][0].data;
    expect(audit.detail).toEqual({ propertyId: PROP, from: "registry", to: "general", statusReverted: true });
    expect(JSON.stringify(audit)).not.toContain("秘密の名前");
  });
  it.each([
    ["ほかに謄本が残っている", () => { pm.attachment.count.mockResolvedValueOnce(1); }],
    ["そのあと人が変えた(新しい変更履歴)", () => { pm.changeLog.findFirst.mockResolvedValueOnce({ id: "other", source: "manual", newValue: "obtained" }); }],
    ["自動の行だが移したときの行ではない", () => { pm.changeLog.findFirst.mockResolvedValueOnce({ id: "other", source: "auto", newValue: "obtained" }); }],
  ])("%s ときは登記状況を下げない", async (_label, setup) => {
    pm.auditLog.findMany.mockResolvedValueOnce([moved()]).mockResolvedValueOnce([moved()]);
    pm.changeLog.findFirst.mockResolvedValue({ id: LOG, source: "auto", newValue: "obtained" });
    setup();
    const res = await toGeneral();
    expect(res.status).toBe(200);
    expect(h.revert).not.toHaveBeenCalled();
    expect((await res.json()).statusReverted).toBe(false);
  });
  it("取得済でない(取得中・未確認)ときは下げない", async () => {
    pm.auditLog.findMany.mockResolvedValueOnce([moved()]);
    pm.property.findUnique.mockResolvedValueOnce({ buildingName: null, roomNo: null, address: null, registryStatus: "scheduled" });
    await toGeneral();
    expect(h.revert).not.toHaveBeenCalled();
  });
  it("ドライブの写しをゴミ箱へ移し済み(withdrawn)なら紐づけを外す・まだ写しなら外さない", async () => {
    pm.attachment.findUnique.mockReset();
    pm.attachment.findUnique.mockResolvedValueOnce(registryRow()).mockResolvedValueOnce(fresh({ driveFileId: "d1" }));
    pm.auditLog.findMany.mockResolvedValueOnce([moved()]);
    pm.driveSyncFile.findFirst.mockResolvedValueOnce({ status: "withdrawn" });
    await toGeneral();
    expect(pm.attachment.update.mock.calls[0][0].data).toHaveProperty("driveFileId", null);

    pm.attachment.findUnique.mockResolvedValueOnce(registryRow()).mockResolvedValueOnce(fresh({ driveFileId: "d1" }));
    pm.auditLog.findMany.mockResolvedValueOnce([moved()]);
    pm.driveSyncFile.findFirst.mockResolvedValueOnce({ status: "copied" });
    await toGeneral();
    expect(pm.attachment.update.mock.calls[1][0].data).not.toHaveProperty("driveFileId");
  });
});
