/**
 * POST /api/admin/owners/[id]/correction/archive route tests.
 *
 * - dryRun の default は true
 * - dryRun=true は DB 更新・AuditLog・ChangeLog を書かない
 * - 実行時のみ owner:delete を必須
 * - transaction 内で safety を再評価
 * - レスポンス・AuditLog detail に PII を含めない
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

vi.mock("next/server", () => {
  class MockNextRequest extends Request {
    constructor(input: string | URL | Request, init?: RequestInit) {
      super(input, init);
    }
  }
  return { NextRequest: MockNextRequest };
});

vi.mock("@/lib/api-helpers", () => {
  class MockApiError extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiError: MockApiError,
    getApiSession: vi.fn().mockResolvedValue({
      id: "user-1",
      email: "admin@test.com",
      name: "Admin",
      role: "admin",
    }),
    getUserPermissions: vi.fn(),
    handleApiError: vi.fn((error: unknown) => {
      if (error instanceof MockApiError) {
        return Response.json(
          { error: { message: error.message, code: error.code } },
          { status: error.status },
        );
      }
      return Response.json(
        { error: { message: "Server error", code: "INTERNAL_ERROR" } },
        { status: 500 },
      );
    }),
    apiResponse: vi.fn((data: unknown, status = 200) =>
      Response.json(data, { status }),
    ),
  };
});

vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));

vi.mock("@/lib/prisma", () => {
  const tx = {
    owner: { findUnique: vi.fn(), updateMany: vi.fn() },
    changeLog: { count: vi.fn(), createMany: vi.fn() },
    importJobRow: { findMany: vi.fn() },
    ownerMemo: { count: vi.fn() },
    // Task 8: lockOwnerRow・deleteEditLocksFor は下で `@/lib/edit-lock/row-locks` /
    // `@/lib/edit-lock/service` ごとモックしているため、この tx は $queryRaw を
    // 経由しない(review round2 Minor 5: 以前ここにあった $queryRaw のダミーは
    // 死んだ配線だったので削除した)。
  };
  return {
    default: {
      owner: { findUnique: vi.fn() },
      changeLog: { count: vi.fn() },
      importJobRow: { findMany: vi.fn() },
      ownerMemo: { count: vi.fn() },
      $transaction: vi
        .fn()
        .mockImplementation((fn: (tx: unknown) => unknown) => fn(tx)),
      _tx: tx,
    },
  };
});

// review Important 5: lockOwnerRow(行ロック)が deleteEditLocksFor(後始末)より前に、
// かつ同じ tx に対して呼ばれることを直接ピン留めする(走査だけでは、ロックを後始末の
// 後ろへ動かしても・消しても全テスト緑のまま通ってしまうため)。
vi.mock("@/lib/edit-lock/row-locks", () => ({ lockOwnerRow: vi.fn() }));
vi.mock("@/lib/edit-lock/service", () => ({ deleteEditLocksFor: vi.fn() }));

import prisma from "@/lib/prisma";
import { getUserPermissions } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockOwnerRow } from "@/lib/edit-lock/row-locks";
import { deleteEditLocksFor } from "@/lib/edit-lock/service";
import { POST } from "../../app/api/admin/owners/[id]/correction/archive/route";

const OWNER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const OWNER_NAME = "田中太郎";
const OWNER_ADDRESS = "東京都千代田区1-1";

const pm = prisma as unknown as {
  owner: { findUnique: Mock };
  changeLog: { count: Mock };
  importJobRow: { findMany: Mock };
  ownerMemo: { count: Mock };
  $transaction: Mock;
  _tx: {
    owner: { findUnique: Mock; updateMany: Mock };
    changeLog: { count: Mock; createMany: Mock };
    importJobRow: { findMany: Mock };
    ownerMemo: { count: Mock };
  };
};

function makeRequest(body: unknown) {
  return new Request(
    `http://localhost/api/admin/owners/${OWNER_ID}/correction/archive`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  ) as unknown as import("next/server").NextRequest;
}

const makeParams = () => ({ params: Promise.resolve({ id: OWNER_ID }) });

const PERMS_FULL = [
  { resource: "user_management", action: "read", granted: true },
  { resource: "owner", action: "read", granted: true },
  { resource: "owner", action: "delete", granted: true },
];

const PERMS_NO_DELETE = [
  { resource: "user_management", action: "read", granted: true },
  { resource: "owner", action: "read", granted: true },
];

// Owner row (eligible for archive)
const eligibleOwner = {
  id: OWNER_ID,
  version: 1,
  isArchived: false,
  note: null,
  externalLinkKey: null,
  name: OWNER_NAME,
  address: OWNER_ADDRESS,
  _count: { propertyOwners: 0 },
};

function setupEligible() {
  pm.owner.findUnique.mockResolvedValue(eligibleOwner);
  pm.changeLog.count.mockResolvedValue(0);
  pm.importJobRow.findMany.mockResolvedValue([
    { id: "row-1", status: "success" },
  ]);
  pm.ownerMemo.count.mockResolvedValue(0);
  // transaction recheck reuses tx mocks
  pm._tx.owner.findUnique.mockResolvedValue(eligibleOwner);
  pm._tx.changeLog.count.mockResolvedValue(0);
  pm._tx.importJobRow.findMany.mockResolvedValue([
    { id: "row-1", status: "success" },
  ]);
  pm._tx.ownerMemo.count.mockResolvedValue(0);
  pm._tx.owner.updateMany.mockResolvedValue({ count: 1 });
  pm._tx.changeLog.createMany.mockResolvedValue({ count: 1 });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUserPermissions).mockResolvedValue(PERMS_FULL);
  pm.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(pm._tx),
  );
  // ownerMemo.count はデフォルト 0（メモなし）。個別 test で override する。
  pm.ownerMemo.count.mockResolvedValue(0);
  pm._tx.ownerMemo.count.mockResolvedValue(0);
});

// ── tests ─────────────────────────────────────────────────────────────────

describe("POST /api/admin/owners/[id]/correction/archive", () => {
  it("dryRun=true (default), eligible → executed=false, blockReasons=[]", async () => {
    setupEligible();
    const res = await POST(makeRequest({ version: 1 }), makeParams());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.executed).toBe(false);
    expect(body.eligible).toBe(true);
    expect(body.blockReasons).toEqual([]);
    expect(pm._tx.owner.updateMany).not.toHaveBeenCalled();
    expect(pm._tx.changeLog.createMany).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("dryRun=true, PropertyOwner あり → blockReasons に property_owner_exists", async () => {
    pm.owner.findUnique.mockResolvedValue({
      ...eligibleOwner,
      _count: { propertyOwners: 2 },
    });
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);

    const res = await POST(
      makeRequest({ version: 1, dryRun: true }),
      makeParams(),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.executed).toBe(false);
    expect(body.eligible).toBe(false);
    expect(body.blockReasons).toContain("property_owner_exists");
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("dryRun=false 成功 → isArchived 反映 / version+1 / ChangeLog & AuditLog 書き込み", async () => {
    setupEligible();
    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.executed).toBe(true);
    expect(body.id).toBe(OWNER_ID);
    expect(body.version).toBe(2);
    expect(body.updatedFields).toEqual(["isArchived"]);

    expect(pm._tx.owner.updateMany).toHaveBeenCalledWith({
      where: {
        id: OWNER_ID,
        version: 1,
        isArchived: false,
        propertyOwners: { none: {} },
      },
      data: { isArchived: true, version: { increment: 1 } },
    });
    expect(pm._tx.changeLog.createMany).toHaveBeenCalledWith({
      data: [
        {
          targetTable: "owners",
          targetId: OWNER_ID,
          fieldName: "isArchived",
          oldValue: "false",
          newValue: "true",
          source: "manual",
          changedBy: "user-1",
        },
      ],
    });
    expect(writeAuditLog).toHaveBeenCalledWith({
      userId: "user-1",
      action: "owner_correction_archive",
      targetTable: "owners",
      targetId: OWNER_ID,
      detail: {
        correctionType: "archive",
        dryRun: false,
        updatedFields: ["isArchived"],
      },
    });
  });

  // review Important 5: 行ロック(lockOwnerRow)→ 後始末(deleteEditLocksFor)→
  // 実際のアーカイブ書き込み(owner.updateMany)の順で、かつ全て同じ tx に対して
  // 呼ばれることを固定する。行ロックを後始末の後ろへ動かしても、削除しても、
  // このテストでなければ緑のまま通ってしまう(走査は文字列があるかしか見ない)。
  it("Task 8: lockOwnerRow → deleteEditLocksFor → owner.updateMany(アーカイブ) の順で、同じ tx を使う", async () => {
    setupEligible();
    const order: string[] = [];
    let lockTxArg: unknown;
    let cleanupTxArg: unknown;

    (lockOwnerRow as unknown as Mock).mockImplementation(async (tx: unknown) => {
      order.push("lock");
      lockTxArg = tx;
    });
    (deleteEditLocksFor as unknown as Mock).mockImplementation(async (tx: unknown) => {
      order.push("cleanup");
      cleanupTxArg = tx;
      return 0;
    });
    pm._tx.owner.updateMany.mockImplementation(async () => {
      order.push("archive");
      return { count: 1 };
    });

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );

    expect(res.status).toBe(200);
    expect(order).toEqual(["lock", "cleanup", "archive"]);
    // ⚠tx そのもの(identity)に対して呼ばれたこと(base client=prisma のトップレベルの
    //   owner ではないこと)を固定する。
    expect(lockTxArg).toBe(pm._tx);
    expect(cleanupTxArg).toBe(pm._tx);
    expect(lockOwnerRow).toHaveBeenCalledWith(pm._tx, OWNER_ID);
    expect(deleteEditLocksFor).toHaveBeenCalledWith(pm._tx, [
      { resourceType: "owner", resourceId: OWNER_ID },
    ]);
  });

  it("dryRun=false, version mismatch（tx 内 updateMany count=0 + 再読込が version 差異）→ 409", async () => {
    setupEligible();
    pm._tx.owner.updateMany.mockResolvedValue({ count: 0 });
    // updateMany 失敗後の再読込: version が変わっている
    pm._tx.owner.findUnique
      .mockResolvedValueOnce(eligibleOwner) // safety recheck
      .mockResolvedValueOnce({
        version: 2,
        isArchived: false,
        address: OWNER_ADDRESS,
        _count: { propertyOwners: 0 },
      });

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error.code).toBe("ARCHIVE_BLOCKED");
    expect(body.error.blockReasons).toEqual(["version_mismatch"]);
    expect(writeAuditLog).not.toHaveBeenCalled();
    expect(pm._tx.changeLog.createMany).not.toHaveBeenCalled();
  });

  it("レース: safety check 後に PropertyOwner が作られた場合は 422 + property_owner_exists（linked owner を archive しない）", async () => {
    // 外側 load も tx 内 recheck も 0 件で eligible。
    // updateMany は count=0（直前に PropertyOwner が作られたため）。
    // updateMany 失敗後の再読込で propertyOwners=1 を発見 → property_owner_exists を返す。
    pm.owner.findUnique.mockResolvedValue(eligibleOwner);
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);
    pm._tx.owner.findUnique
      .mockResolvedValueOnce(eligibleOwner) // safety recheck (eligible)
      .mockResolvedValueOnce({
        version: 1,
        isArchived: false,
        address: OWNER_ADDRESS,
        _count: { propertyOwners: 1 }, // ← updateMany 後に発見
      });
    pm._tx.changeLog.count.mockResolvedValue(0);
    pm._tx.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);
    pm._tx.owner.updateMany.mockResolvedValue({ count: 0 });

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();

    expect(res.status).toBe(422);
    expect(body.error.code).toBe("ARCHIVE_BLOCKED");
    expect(body.error.blockReasons).toContain("property_owner_exists");
    // isArchived=true を書き込まない
    expect(pm._tx.changeLog.createMany).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("archive updateMany の where に propertyOwners: { none: {} } が含まれる", async () => {
    setupEligible();
    await POST(makeRequest({ version: 1, dryRun: false }), makeParams());
    const call = pm._tx.owner.updateMany.mock.calls[0][0];
    expect(call.where).toMatchObject({
      propertyOwners: { none: {} },
    });
  });

  it("dryRun=false, PropertyOwner あり → 422 + blockReasons", async () => {
    pm.owner.findUnique.mockResolvedValue({
      ...eligibleOwner,
      _count: { propertyOwners: 1 },
    });
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();

    expect(res.status).toBe(422);
    expect(body.error.code).toBe("ARCHIVE_BLOCKED");
    expect(body.error.blockReasons).toContain("property_owner_exists");
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("owner:delete 権限なしで dryRun=false → 403", async () => {
    vi.mocked(getUserPermissions).mockResolvedValue(PERMS_NO_DELETE);
    setupEligible();

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    expect(res.status).toBe(403);
    expect(pm._tx.owner.updateMany).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("owner:delete 権限なしでも dryRun=true は通る", async () => {
    vi.mocked(getUserPermissions).mockResolvedValue(PERMS_NO_DELETE);
    setupEligible();

    const res = await POST(
      makeRequest({ version: 1, dryRun: true }),
      makeParams(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.executed).toBe(false);
    expect(body.eligible).toBe(true);
  });

  it("owner 不存在 → 404", async () => {
    pm.owner.findUnique.mockResolvedValue(null);

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    expect(res.status).toBe(404);
  });

  it("既に isArchived=true → 404", async () => {
    pm.owner.findUnique.mockResolvedValue({
      ...eligibleOwner,
      isArchived: true,
    });
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([]);

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    expect(res.status).toBe(404);
  });

  it("API レスポンスに PII（name/address）が含まれない", async () => {
    setupEligible();
    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const text = await res.text();
    expect(text).not.toContain(OWNER_NAME);
    expect(text).not.toContain(OWNER_ADDRESS);
  });

  it("AuditLog detail に PII（name/address）が含まれない", async () => {
    setupEligible();
    await POST(makeRequest({ version: 1, dryRun: false }), makeParams());
    expect(writeAuditLog).toHaveBeenCalledTimes(1);
    const call = vi.mocked(writeAuditLog).mock.calls[0][0];
    const serialized = JSON.stringify(call.detail);
    expect(serialized).not.toContain(OWNER_NAME);
    expect(serialized).not.toContain(OWNER_ADDRESS);
  });

  // ── address_missing（address-fill 候補を archive で消さない） ──────────────

  it("address=null の orphan owner → dryRun=true で blocked + address_missing", async () => {
    pm.owner.findUnique.mockResolvedValue({ ...eligibleOwner, address: null });
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);

    const res = await POST(
      makeRequest({ version: 1, dryRun: true }),
      makeParams(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.executed).toBe(false);
    expect(body.eligible).toBe(false);
    expect(body.blockReasons).toContain("address_missing");
  });

  it("address=空文字 → dryRun=true で blocked + address_missing", async () => {
    pm.owner.findUnique.mockResolvedValue({ ...eligibleOwner, address: "" });
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);

    const res = await POST(
      makeRequest({ version: 1, dryRun: true }),
      makeParams(),
    );
    const body = await res.json();
    expect(body.eligible).toBe(false);
    expect(body.blockReasons).toContain("address_missing");
  });

  it("address=空白のみ → dryRun=true で blocked + address_missing", async () => {
    pm.owner.findUnique.mockResolvedValue({
      ...eligibleOwner,
      address: "   ",
    });
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);

    const res = await POST(
      makeRequest({ version: 1, dryRun: true }),
      makeParams(),
    );
    const body = await res.json();
    expect(body.eligible).toBe(false);
    expect(body.blockReasons).toContain("address_missing");
  });

  it("address=null で dryRun=false → 422 + address_missing / 実行されない", async () => {
    pm.owner.findUnique.mockResolvedValue({ ...eligibleOwner, address: null });
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.error.code).toBe("ARCHIVE_BLOCKED");
    expect(body.error.blockReasons).toContain("address_missing");
    // 実際の archive 更新 / ChangeLog / AuditLog は一切走らない
    expect(pm._tx.owner.updateMany).not.toHaveBeenCalled();
    expect(pm._tx.changeLog.createMany).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  // ── owner_memo_exists（OwnerMemo 履歴ある owner を隠さない） ────────────────

  it("OwnerMemo が 1件以上ある orphan owner → dryRun=true で blocked + owner_memo_exists", async () => {
    pm.owner.findUnique.mockResolvedValue(eligibleOwner);
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);
    pm.ownerMemo.count.mockResolvedValue(1);

    const res = await POST(
      makeRequest({ version: 1, dryRun: true }),
      makeParams(),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.executed).toBe(false);
    expect(body.eligible).toBe(false);
    expect(body.blockReasons).toContain("owner_memo_exists");
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("OwnerMemo がある owner に dryRun=false → 422 + owner_memo_exists / archive されない", async () => {
    pm.owner.findUnique.mockResolvedValue(eligibleOwner);
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);
    pm.ownerMemo.count.mockResolvedValue(3);

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();

    expect(res.status).toBe(422);
    expect(body.error.code).toBe("ARCHIVE_BLOCKED");
    expect(body.error.blockReasons).toContain("owner_memo_exists");
    // 実行は走らない
    expect(pm._tx.owner.updateMany).not.toHaveBeenCalled();
    expect(pm._tx.changeLog.createMany).not.toHaveBeenCalled();
    expect(writeAuditLog).not.toHaveBeenCalled();
  });

  it("OwnerMemo blocked response の shape は最小限（メモ本文を載せない）", async () => {
    pm.owner.findUnique.mockResolvedValue(eligibleOwner);
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
    ]);
    pm.ownerMemo.count.mockResolvedValue(1);

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();

    // route は ownerMemo.count のみを呼びメモ本文を読まない設計。
    // レスポンスは { error: { message, code, blockReasons } } の固定 shape。
    expect(Object.keys(body)).toEqual(["error"]);
    expect(Object.keys(body.error).sort()).toEqual(
      ["blockReasons", "code", "message"].sort(),
    );
    expect(body.error.message).toBe("アーカイブ条件を満たしていません");
    expect(body.error.code).toBe("ARCHIVE_BLOCKED");
  });

  // 2026-12-11 発注者: 画面で作った所有者(取り込みの行が0件)もアーカイブできる。
  it("取り込みの行が0件(画面で作った所有者) → dryRun=false で実行される", async () => {
    setupEligible();
    pm.importJobRow.findMany.mockResolvedValue([]);
    pm._tx.importJobRow.findMany.mockResolvedValue([]);
    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.executed).toBe(true);
    expect(pm._tx.owner.updateMany).toHaveBeenCalledTimes(1);
  });

  // 2026-12-11 夕方(実機確認 341): 貼り付けて物件化で作った所有者=取り込みの行0件・登記上の住所は空・現住所あり。
  it("取り込みの行0件・登記上の住所は空・現住所あり・つながり無し → 実行される", async () => {
    const pasted = { ...eligibleOwner, address: null, currentAddress: "架空の現住所1-1" };
    setupEligible();
    pm.owner.findUnique.mockResolvedValue(pasted);
    pm._tx.owner.findUnique.mockResolvedValue(pasted);
    pm.importJobRow.findMany.mockResolvedValue([]);
    pm._tx.importJobRow.findMany.mockResolvedValue([]);
    const res = await POST(makeRequest({ version: 1, dryRun: false }), makeParams());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.executed).toBe(true);
    expect(pm._tx.owner.updateMany).toHaveBeenCalledTimes(1);
  });

  it("取り込みの行0件・現住所あり・でもメモがある → 422 + owner_memo_exists・実行されない", async () => {
    const pasted = { ...eligibleOwner, address: null, currentAddress: "架空の現住所1-1" };
    setupEligible();
    pm.owner.findUnique.mockResolvedValue(pasted);
    pm._tx.owner.findUnique.mockResolvedValue(pasted);
    pm.importJobRow.findMany.mockResolvedValue([]);
    pm._tx.importJobRow.findMany.mockResolvedValue([]);
    pm.ownerMemo.count.mockResolvedValue(1);
    pm._tx.ownerMemo.count.mockResolvedValue(1);
    const res = await POST(makeRequest({ version: 1, dryRun: false }), makeParams());
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.error.blockReasons).toContain("owner_memo_exists");
    expect(pm._tx.owner.updateMany).not.toHaveBeenCalled();
  });

  it("取り込みの行0件・登記上の住所も現住所も空 → 422 + address_missing", async () => {
    const empty = { ...eligibleOwner, address: null, currentAddress: null };
    setupEligible();
    pm.owner.findUnique.mockResolvedValue(empty);
    pm._tx.owner.findUnique.mockResolvedValue(empty);
    pm.importJobRow.findMany.mockResolvedValue([]);
    pm._tx.importJobRow.findMany.mockResolvedValue([]);
    const res = await POST(makeRequest({ version: 1, dryRun: false }), makeParams());
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.error.blockReasons).toContain("address_missing");
    expect(pm._tx.owner.updateMany).not.toHaveBeenCalled();
  });

  it("取り込みの行が1件で失敗(status≠success) → 422 + import_source_unsafe・実行されない", async () => {
    setupEligible();
    pm.importJobRow.findMany.mockResolvedValue([{ id: "row-1", status: "error" }]);
    pm._tx.importJobRow.findMany.mockResolvedValue([{ id: "row-1", status: "error" }]);
    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.error.blockReasons).toContain("import_source_unsafe");
    expect(pm._tx.owner.updateMany).not.toHaveBeenCalled();
  });

  it("dryRun=false で複数 ImportJobRow → 422 + import_source_unsafe", async () => {
    pm.owner.findUnique.mockResolvedValue(eligibleOwner);
    pm.changeLog.count.mockResolvedValue(0);
    pm.importJobRow.findMany.mockResolvedValue([
      { id: "row-1", status: "success" },
      { id: "row-2", status: "success" },
    ]);

    const res = await POST(
      makeRequest({ version: 1, dryRun: false }),
      makeParams(),
    );
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.error.blockReasons).toContain("import_source_unsafe");
  });
});
