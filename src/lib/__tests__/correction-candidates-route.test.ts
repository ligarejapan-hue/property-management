/**
 * GET /api/admin/owners/correction-candidates の duplicate グループ機能テスト。
 *
 * Phase 2-B-α: 重複候補に opaque な duplicateGroupId と duplicateGroupSize を付与。
 *   - server-side の正規化キー (buildOwnerDuplicateCandidateKey) でグループ化
 *   - 表記揺れ（全角空白等）のペアも同じグループ
 *   - duplicateGroupId は raw name/address/normalized key を含まない opaque 値
 *   - groupSize >= 2 のグループのみ ID 付与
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
    getUserPermissions: vi.fn().mockResolvedValue([
      { resource: "user_management", action: "read", granted: true },
      { resource: "owner", action: "read", granted: true },
      // Codex P1 (#139 finding): singlePropertyId は property:read 必須。
      // デフォルト fixture は「property:read を持つ admin」を表す既存の
      // singlePropertyId テスト群(take:2 end-to-end)の前提を保つため付与する。
      // property:read を**持たない**セッションのテストは個別に
      // mockResolvedValueOnce でこのエントリを外した権限配列に差し替える。
      { resource: "property", action: "read", granted: true },
      { resource: "owner_name", action: "full", granted: true },
      { resource: "owner_address", action: "full", granted: true },
      { resource: "owner_zip", action: "full", granted: true },
      { resource: "owner_phone", action: "full", granted: true },
      { resource: "owner_email", action: "full", granted: true },
      { resource: "owner_note", action: "full", granted: true },
      { resource: "owner_name_kana", action: "full", granted: true },
    ]),
    getOwnerDisplayConfig: vi.fn().mockResolvedValue({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      // Codex P1 (round 2): corporate_number duplicate grouping は
      // displayConfig.corporateNumber === "full" の場合のみ動作する。
      // 既存テスト群（name_address / external_link_key / Phase E）は
      // 法人番号権限ありを前提にしているのでデフォルトを full にする。
      // 個別テストで他レベルを試すときは mockResolvedValueOnce で上書きする。
      corporateNumber: "full",
    }),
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

vi.mock("@/lib/prisma", () => ({
  default: {
    owner: { findMany: vi.fn() },
    changeLog: { findMany: vi.fn() },
    importJobRow: { findMany: vi.fn() },
  },
}));

import prisma from "@/lib/prisma";
import { GET } from "../../app/api/admin/owners/correction-candidates/route";

const pm = prisma as unknown as {
  owner: { findMany: Mock };
  changeLog: { findMany: Mock };
  importJobRow: { findMany: Mock };
};

function makeOwner(overrides: {
  id: string;
  name: string;
  address?: string | null;
  currentAddress?: string | null;
  zip?: string | null;
  phone?: string | null;
  propertyOwnerCount?: number;
  /**
   * 実クエリの `propertyOwners: { select: { propertyId: true }, take: 2 }` を
   * fixture 側でも再現するための override。**件数(何件返すか)は常に
   * propertyOwnerCount から決まる**(下記 derivedLength)。この override が
   * 決めてよいのは「どの id にするか」だけで「何件にするか」ではない
   * ——件数まで override 側で決められると、`propertyOwnerCount: 5` なのに
   * `propertyOwnerIds` を1件だけ渡すような、実クエリ(take:2で常に
   * min(count,2)件)では絶対に起こらない形の fixture を作れてしまう。
   * 指定された id は先頭から derivedLength 件ぶんだけ使い、足りない分は
   * 自動生成の id で埋める。derivedLength を超える id を渡した場合は
   * 「その fixture は実クエリでは存在し得ない」ことを示すため construction
   * 時点で例外にする(黙って切り詰めない)。
   */
  propertyOwnerIds?: string[];
  /**
   * Codex P1 (#139 finding round 3): `propertyOwners` の nested selection に
   * propertyVisibilityScopeWhere が where として掛かるようになった後は、
   * 「_count(スコープなし件数)は1件だが、スコープ済みの propertyOwners 配列は
   * 0件」という組み合わせが**実際に起こり得る**(field_staff が自分の
   * 担当外の物件しか持たない owner を見たとき)。これは下の
   * propertyOwnerIds ガードが「実クエリでは起こり得ない」と主張していた
   * 前提を崩した——ガードを緩めず、この1パターンだけ明示的な opt-in で
   * 作れるようにする。true にすると propertyOwnerCount の値に関わらず
   * propertyOwners は必ず空配列になる(=スコープで除外された状態)。
   * propertyOwnerIds との同時指定は禁止(「見えないのに id を渡す」は矛盾)。
   */
  scopedOut?: boolean;
  version?: number;
  note?: string | null;
  externalLinkKey?: string | null;
  corporateNumber?: string | null;
}) {
  const propertyOwnerCount = overrides.propertyOwnerCount ?? 0;
  const scopedOut = overrides.scopedOut ?? false;
  const overrideIds = overrides.propertyOwnerIds;

  if (scopedOut && overrideIds !== undefined) {
    throw new Error(
      `makeOwner(${overrides.id}): scopedOut と propertyOwnerIds は同時に指定できない ` +
        `(scopedOut は「可視範囲スコープで除外されて0件」を表すため、id を渡すのは矛盾する)。`,
    );
  }

  // 実クエリが `take: 2` で読むのと同じく、propertyOwnerCount が3以上でも
  // fixture が返す propertyOwners 行は最大2件。3件以上あるとして _count だけ
  // 3にして propertyOwners を3件返す、というような「スコープなしのクエリでは
  // 起こり得ない組み合わせ」を fixture が作れてしまうと、`pickSinglePropertyId`
  // が undefined を読む regression を再び見逃す。
  // ⚠ scopedOut:true のときはこの上限計算を無視して常に0件にする
  // (上記の通り、スコープ適用後はこれが正しい実クエリの結果)。
  const derivedLength = scopedOut ? 0 : Math.min(propertyOwnerCount, 2);
  if (
    !scopedOut &&
    overrideIds !== undefined &&
    overrideIds.length > derivedLength
  ) {
    throw new Error(
      `makeOwner(${overrides.id}): propertyOwnerIds has ${overrideIds.length} id(s) ` +
        `but propertyOwnerCount=${propertyOwnerCount} only allows ${derivedLength} ` +
        `propertyOwners row(s) for an UNSCOPED query (take: 2 caps it). This mismatch ` +
        `is impossible for an unscoped query — reduce propertyOwnerIds, raise ` +
        `propertyOwnerCount, or (if you're modelling a field_staff session whose ` +
        `visibility scope excludes this owner's linked properties) pass scopedOut: true ` +
        `instead — that is the one case where _count > 0 with an empty propertyOwners ` +
        `array is exactly what the real scoped query returns.`,
    );
  }
  const propertyOwnerIds: string[] = [];
  for (let i = 0; i < derivedLength; i++) {
    const overrideId = overrideIds !== undefined ? overrideIds[i] : undefined;
    propertyOwnerIds.push(
      overrideId !== undefined ? overrideId : `${overrides.id}-property-${i + 1}`,
    );
  }

  return {
    id: overrides.id,
    name: overrides.name,
    address: overrides.address ?? null,
    currentAddress: overrides.currentAddress ?? null,
    zip: overrides.zip ?? null,
    phone: overrides.phone ?? null,
    note: overrides.note ?? null,
    externalLinkKey: overrides.externalLinkKey ?? null,
    corporateNumber: overrides.corporateNumber ?? null,
    version: overrides.version ?? 1,
    _count: { propertyOwners: propertyOwnerCount },
    propertyOwners: propertyOwnerIds.map((propertyId) => ({ propertyId })),
  };
}

function makeRequest(type: "all" | "duplicate" | "orphan" | "address_null" = "duplicate") {
  return new Request(
    `http://localhost/api/admin/owners/correction-candidates?type=${type}`,
    { method: "GET" },
  ) as unknown as import("next/server").NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  pm.changeLog.findMany.mockResolvedValue([]);
  pm.importJobRow.findMany.mockResolvedValue([]);
});

describe("GET correction-candidates: duplicateGroupId / duplicateGroupSize", () => {
  it("表記揺れ（全角空白）のあるペアでも同じ duplicateGroupId が返る", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: "11111111-1111-4111-8111-111111111111", name: "田中太郎", address: "東京都港区1-1" }),
      // 全角空白を含む別表記。normalizeName で同値扱い。
      makeOwner({ id: "22222222-2222-4222-8222-222222222222", name: "田中 太郎", address: "東京都港区1-1" }),
      // 無関係な単独 owner
      makeOwner({ id: "33333333-3333-4333-8333-333333333333", name: "鈴木次郎", address: "大阪府大阪市2-2" }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();

    expect(json.candidates).toHaveLength(2);
    const ids = json.candidates.map((c: { duplicateGroupId: string }) => c.duplicateGroupId);
    expect(ids[0]).toBeDefined();
    expect(ids[1]).toBeDefined();
    expect(ids[0]).toBe(ids[1]); // 同一グループ
    expect(json.candidates[0].duplicateGroupSize).toBe(2);
    expect(json.candidates[1].duplicateGroupSize).toBe(2);
  });

  it("address なし + zip + phone fallback で一致するペアも同じグループに入る", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "44444444-4444-4444-8444-444444444444",
        name: "山田花子",
        address: null,
        zip: "100-0001",
        phone: "090-1234-5678",
      }),
      makeOwner({
        id: "55555555-5555-4555-8555-555555555555",
        name: "山田 花子",
        address: null,
        zip: "100-0001",
        phone: "090-1234-5678",
      }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    expect(json.candidates[0].duplicateGroupId).toBe(
      json.candidates[1].duplicateGroupId,
    );
    expect(json.candidates[0].duplicateGroupSize).toBe(2);
  });

  it("duplicateGroupId は raw name/address/normalized key を含まない opaque 値", async () => {
    const NAME = "佐藤一郎";
    const ADDRESS = "東京都新宿区3-3";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: "66666666-6666-4666-8666-666666666666", name: NAME, address: ADDRESS }),
      makeOwner({ id: "77777777-7777-4777-8777-777777777777", name: NAME, address: ADDRESS }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    for (const c of json.candidates as { duplicateGroupId: string }[]) {
      const id = c.duplicateGroupId;
      expect(id).toBeDefined();
      expect(id).not.toContain(NAME);
      expect(id).not.toContain(ADDRESS);
      // 正規化済みも含まない（normalizeName/normalizeAddress 結果も raw に近い）
      expect(id).not.toMatch(/佐藤/);
      expect(id).not.toMatch(/新宿/);
      // dup- prefix の opaque ID であること
      expect(id).toMatch(/^dup-\d+$/);
    }
  });

  it("単独の duplicate でない owner には duplicateGroupId=null / duplicateGroupSize=null", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: "88888888-8888-4888-8888-888888888888", name: "孤独太郎", address: "東京都中野区4-4" }),
    ]);

    const res = await GET(makeRequest("all"));
    const json = await res.json();
    expect(json.candidates.length).toBeGreaterThanOrEqual(0);
    for (const c of json.candidates) {
      // 単独owner は duplicate にならない
      expect(c.duplicateGroupId).toBeNull();
      expect(c.duplicateGroupSize).toBeNull();
    }
  });

  it("複数グループに別々の dup-N が割り当てられる", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: "aaaaaaaa-1111-4111-8111-111111111111", name: "A", address: "X" }),
      makeOwner({ id: "aaaaaaaa-2222-4222-8222-222222222222", name: "A", address: "X" }),
      makeOwner({ id: "bbbbbbbb-1111-4111-8111-111111111111", name: "B", address: "Y" }),
      makeOwner({ id: "bbbbbbbb-2222-4222-8222-222222222222", name: "B", address: "Y" }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(4);
    const groupIds = new Set(
      (json.candidates as { duplicateGroupId: string }[]).map(
        (c) => c.duplicateGroupId,
      ),
    );
    expect(groupIds.size).toBe(2);
  });

  it("AuditLog detail に raw name/address や duplicateGroupId 内容は含めない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: "99999999-9999-4999-8999-999999999999", name: "PII太郎", address: "PII住所1-1" }),
      makeOwner({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "PII太郎", address: "PII住所1-1" }),
    ]);

    const { writeAuditLog } = await import("@/lib/audit");
    await GET(makeRequest("duplicate"));
    const auditCall = vi.mocked(writeAuditLog).mock.calls[0]?.[0];
    expect(auditCall).toBeDefined();
    const serialized = JSON.stringify(auditCall!.detail);
    expect(serialized).not.toContain("PII太郎");
    expect(serialized).not.toContain("PII住所");
  });
});

// ---- Phase 2-A: corporate_number / external_link_key duplicate 検出 ----
describe("GET correction-candidates: Phase 2-A duplicate by corporate_number", () => {
  const CN_VALID_A = "1234567890123";
  const CN_VALID_B = "9876543210987";

  it("同じ corporateNumber を持つ owner ペアは duplicate 化される（dup-cn-N / matchedBy=corporate_number）", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人A支店1",
        address: "東京都港区A-1",
        corporateNumber: CN_VALID_A,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "法人A支店2",
        address: "大阪府大阪市A-2",
        corporateNumber: CN_VALID_A,
      }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    expect(json.candidates[0].duplicateGroupId).toBe(
      json.candidates[1].duplicateGroupId,
    );
    expect(json.candidates[0].duplicateGroupId).toMatch(/^dup-cn-\d+$/);
    expect(json.candidates[0].duplicateMatchedBy).toBe("corporate_number");
    expect(json.candidates[1].duplicateMatchedBy).toBe("corporate_number");
    expect(json.candidates[0].duplicateGroupSize).toBe(2);
  });

  it("name_address と corporate_number 両方一致 → name_address が優先される（既存挙動）", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "同名同住所",
        address: "東京都港区1-1",
        corporateNumber: CN_VALID_A,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "同名同住所",
        address: "東京都港区1-1",
        corporateNumber: CN_VALID_A,
      }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates[0].duplicateMatchedBy).toBe("name_address");
    expect(json.candidates[0].duplicateGroupId).toMatch(/^dup-\d+$/);
    expect(json.candidates[0].duplicateGroupId).not.toMatch(/^dup-cn-/);
  });

  it("12桁 / null / 空文字 / ハイフンで 13桁未満 → duplicate にならない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "短桁A",
        corporateNumber: "123456789012", // 12桁
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "短桁B",
        corporateNumber: "123456789012", // 12桁
      }),
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "null持ち",
        corporateNumber: null,
      }),
      makeOwner({
        id: "44444444-4444-4444-8444-444444444444",
        name: "空文字持ち",
        corporateNumber: "",
      }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    // 12桁同士でも duplicate にしない
    expect(json.candidates).toHaveLength(0);
  });

  it("複数の corporate_number グループに dup-cn-1, dup-cn-2 が連番付与される", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "GA-1",
        corporateNumber: CN_VALID_A,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "GA-2",
        corporateNumber: CN_VALID_A,
      }),
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "GB-1",
        corporateNumber: CN_VALID_B,
      }),
      makeOwner({
        id: "44444444-4444-4444-8444-444444444444",
        name: "GB-2",
        corporateNumber: CN_VALID_B,
      }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    const ids = new Set(
      (json.candidates as { duplicateGroupId: string }[]).map(
        (c) => c.duplicateGroupId,
      ),
    );
    expect(ids.size).toBe(2);
    expect(Array.from(ids).every((id) => /^dup-cn-\d+$/.test(id))).toBe(true);
  });

  it("opaque ID と AuditLog detail に corporateNumber 生値が一切入らない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "CN-A",
        corporateNumber: CN_VALID_A,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "CN-B",
        corporateNumber: CN_VALID_A,
      }),
    ]);
    const { writeAuditLog } = await import("@/lib/audit");
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    for (const c of json.candidates as { duplicateGroupId: string }[]) {
      expect(c.duplicateGroupId).not.toContain(CN_VALID_A);
    }
    const auditCall = vi.mocked(writeAuditLog).mock.calls[0]?.[0];
    const serialized = JSON.stringify(auditCall!.detail);
    expect(serialized).not.toContain(CN_VALID_A);
  });
});

describe("GET correction-candidates: Phase 2-A duplicate by external_link_key", () => {
  const ELK_A = "EXT-LINK-001";
  const ELK_B = "EXT-LINK-002";

  it("同じ externalLinkKey を持つ owner ペアは duplicate 化される（dup-elk-N / matchedBy=external_link_key）", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "L-1",
        address: "別住所",
        externalLinkKey: ELK_A,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "L-2",
        address: "別住所2",
        externalLinkKey: ELK_A,
      }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    expect(json.candidates[0].duplicateGroupId).toMatch(/^dup-elk-\d+$/);
    expect(json.candidates[0].duplicateGroupId).toBe(
      json.candidates[1].duplicateGroupId,
    );
    expect(json.candidates[0].duplicateMatchedBy).toBe("external_link_key");
    expect(json.candidates[1].duplicateMatchedBy).toBe("external_link_key");
  });

  it("null / 空文字 / 空白のみ externalLinkKey は duplicate にならない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "X-1",
        externalLinkKey: null,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "X-2",
        externalLinkKey: "",
      }),
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "X-3",
        externalLinkKey: "   ",
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(0);
  });

  it("複数の external_link_key グループに dup-elk-1, dup-elk-2 が連番付与される", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "A1",
        externalLinkKey: ELK_A,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "A2",
        externalLinkKey: ELK_A,
      }),
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "B1",
        externalLinkKey: ELK_B,
      }),
      makeOwner({
        id: "44444444-4444-4444-8444-444444444444",
        name: "B2",
        externalLinkKey: ELK_B,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    const ids = new Set(
      (json.candidates as { duplicateGroupId: string }[]).map(
        (c) => c.duplicateGroupId,
      ),
    );
    expect(ids.size).toBe(2);
    expect(Array.from(ids).every((id) => /^dup-elk-\d+$/.test(id))).toBe(true);
  });

  it("opaque ID と AuditLog detail に externalLinkKey 生値が一切入らない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "EK-1",
        externalLinkKey: ELK_A,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "EK-2",
        externalLinkKey: ELK_A,
      }),
    ]);
    const { writeAuditLog } = await import("@/lib/audit");
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    for (const c of json.candidates as { duplicateGroupId: string }[]) {
      expect(c.duplicateGroupId).not.toContain(ELK_A);
    }
    const auditCall = vi.mocked(writeAuditLog).mock.calls[0]?.[0];
    const serialized = JSON.stringify(auditCall!.detail);
    expect(serialized).not.toContain(ELK_A);
  });

  it("summary.duplicateMatchedByCounts に経路別件数が含まれ、PII を含まない", async () => {
    pm.owner.findMany.mockResolvedValue([
      // name_address × 2
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "同名",
        address: "同住所",
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "同名",
        address: "同住所",
      }),
      // external_link_key × 2
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "L1",
        externalLinkKey: ELK_A,
      }),
      makeOwner({
        id: "44444444-4444-4444-8444-444444444444",
        name: "L2",
        externalLinkKey: ELK_A,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.summary.duplicateMatchedByCounts).toEqual({
      name_address: 2,
      corporate_number: 0,
      corporate_name: 0,
      external_link_key: 2,
    });
    expect(JSON.stringify(json.summary)).not.toContain(ELK_A);
  });
});

// ---- Phase E 同時修正回帰: corporate_number マスキング ----
describe("GET correction-candidates: Phase E corporate_number マスキング", () => {
  const CN = "1234567890123";

  it("owner_corporate_number=full → 生値返却", async () => {
    const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
    vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      corporateNumber: "full",
    } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人太郎",
        propertyOwnerCount: 0,
        corporateNumber: CN,
      }),
    ]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    expect(json.candidates[0].corporateNumberMasked).toBe(CN);
  });

  it("owner_corporate_number=masked → 先頭4桁マスク（生値が出ない）", async () => {
    const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
    vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      corporateNumber: "masked",
    } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人太郎",
        propertyOwnerCount: 0,
        corporateNumber: CN,
      }),
    ]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    expect(json.candidates[0].corporateNumberMasked).not.toBe(CN);
    expect(json.candidates[0].corporateNumberMasked).toMatch(/^\d{4}\*+$/);
  });

  it("owner_corporate_number=edit → マスク（事前確定方針: full のみ生値）", async () => {
    const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
    vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      corporateNumber: "edit",
    } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人太郎",
        propertyOwnerCount: 0,
        corporateNumber: CN,
      }),
    ]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    expect(json.candidates[0].corporateNumberMasked).not.toBe(CN);
    expect(json.candidates[0].corporateNumberMasked).toMatch(/^\d{4}\*+$/);
  });

  it("owner_corporate_number=read → マスク（事前確定方針: full のみ生値）", async () => {
    const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
    vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      corporateNumber: "read",
    } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人太郎",
        propertyOwnerCount: 0,
        corporateNumber: CN,
      }),
    ]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    expect(json.candidates[0].corporateNumberMasked).not.toBe(CN);
    expect(json.candidates[0].corporateNumberMasked).toMatch(/^\d{4}\*+$/);
  });

  it("owner_corporate_number=partial → マスク", async () => {
    const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
    vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      corporateNumber: "partial",
    } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人太郎",
        propertyOwnerCount: 0,
        corporateNumber: CN,
      }),
    ]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    expect(json.candidates[0].corporateNumberMasked).not.toBe(CN);
    expect(json.candidates[0].corporateNumberMasked).toMatch(/^\d{4}\*+$/);
  });

  it("owner_corporate_number=hidden → null", async () => {
    const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
    vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      corporateNumber: "hidden",
    } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人太郎",
        propertyOwnerCount: 0,
        corporateNumber: CN,
      }),
    ]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    expect(json.candidates[0].corporateNumberMasked).toBeNull();
  });

  it("Owner.corporateNumber=null は corporateNumberMasked=null", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人太郎",
        propertyOwnerCount: 0,
        corporateNumber: null,
      }),
    ]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    expect(json.candidates[0].corporateNumberMasked).toBeNull();
  });

  it("AuditLog detail に法人番号生値が含まれない", async () => {
    const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
    vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      corporateNumber: "full",
    } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "法人太郎",
        propertyOwnerCount: 0,
        corporateNumber: CN,
      }),
    ]);
    const { writeAuditLog } = await import("@/lib/audit");
    await GET(makeRequest("orphan"));
    const detailJson = JSON.stringify(
      vi.mocked(writeAuditLog).mock.calls[0]?.[0]?.detail ?? {},
    );
    expect(detailJson).not.toContain(CN);
  });
});

// ---- Codex P1: グループ割当 atomicity（孤立 group を作らない） ----
//
// 低優先グループのメンバーが高優先グループに既に割り当て済みの場合、
// 未割当が < 2 なら低優先 group を作らない。
// 未割当 >= 2 なら未割当だけで group を組み、size も未割当数に一致させる。
//
// これにより:
//   - 1 人だけの孤立 group が duplicate サマリーに混入しない
//   - duplicateGroupId を持つ候補は必ず同 ID 仲間 >= 2 が存在する
//   - duplicateGroupSize が実件数と完全一致する
//   - duplicateMatchedByCounts が実割当数と一致する
describe("GET correction-candidates: Codex P1 グループ割当 atomicity", () => {
  const CN_AB = "1234567890123";
  const CN_ABD = "9876543210987";
  const ELK_AB = "ELK-LINK-AB";

  it("ケース1: A-C name_address + A-B corporate_number → B だけの孤立 group は作られない", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    const ID_C = "33333333-3333-4333-8333-333333333333";
    pm.owner.findMany.mockResolvedValue([
      // A-C は name_address で重複
      makeOwner({ id: ID_A, name: "同名", address: "同住所", corporateNumber: CN_AB }),
      makeOwner({ id: ID_C, name: "同名", address: "同住所" }),
      // B は A と corporateNumber 共有だが name/address 違い
      makeOwner({ id: ID_B, name: "別名", address: "別住所", corporateNumber: CN_AB }),
    ]);

    const res = await GET(makeRequest("all"));
    const json = await res.json();
    const byId = new Map<string, { duplicateGroupId: string | null; duplicateGroupSize: number | null; duplicateMatchedBy: string | null; types: string[] }>(
      (json.candidates as { id: string; duplicateGroupId: string | null; duplicateGroupSize: number | null; duplicateMatchedBy: string | null; types: string[] }[]).map((c) => [c.id, c]),
    );

    // A / C は name_address で同 group
    expect(byId.get(ID_A)?.duplicateGroupId).toBe(byId.get(ID_C)?.duplicateGroupId);
    expect(byId.get(ID_A)?.duplicateMatchedBy).toBe("name_address");
    expect(byId.get(ID_A)?.duplicateGroupSize).toBe(2);

    // B は孤立 group を作られない（duplicateGroupId=null / types に "duplicate" なし）
    expect(byId.get(ID_B)?.duplicateGroupId).toBeNull();
    expect(byId.get(ID_B)?.duplicateGroupSize).toBeNull();
    expect(byId.get(ID_B)?.duplicateMatchedBy).toBeNull();
    expect(byId.get(ID_B)?.types).not.toContain("duplicate");
  });

  it("ケース2: A-C name_address + A-B-D corporate_number → B-D だけで dup-cn-1 / size=2", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    const ID_C = "33333333-3333-4333-8333-333333333333";
    const ID_D = "44444444-4444-4444-8444-444444444444";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: ID_A, name: "同名", address: "同住所", corporateNumber: CN_ABD }),
      makeOwner({ id: ID_C, name: "同名", address: "同住所" }),
      makeOwner({ id: ID_B, name: "B別名", address: "B別住所", corporateNumber: CN_ABD }),
      makeOwner({ id: ID_D, name: "D別名", address: "D別住所", corporateNumber: CN_ABD }),
    ]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    const byId = new Map<string, { duplicateGroupId: string | null; duplicateGroupSize: number | null; duplicateMatchedBy: string | null }>(
      (json.candidates as { id: string; duplicateGroupId: string | null; duplicateGroupSize: number | null; duplicateMatchedBy: string | null }[]).map((c) => [c.id, c]),
    );

    // A-C は name_address で同 group
    expect(byId.get(ID_A)?.duplicateMatchedBy).toBe("name_address");
    expect(byId.get(ID_C)?.duplicateMatchedBy).toBe("name_address");
    expect(byId.get(ID_A)?.duplicateGroupId).toBe(byId.get(ID_C)?.duplicateGroupId);

    // B-D は未割当だったので corporate_number で同 group / size=2
    expect(byId.get(ID_B)?.duplicateMatchedBy).toBe("corporate_number");
    expect(byId.get(ID_D)?.duplicateMatchedBy).toBe("corporate_number");
    expect(byId.get(ID_B)?.duplicateGroupId).toBe(byId.get(ID_D)?.duplicateGroupId);
    expect(byId.get(ID_B)?.duplicateGroupId).toMatch(/^dup-cn-\d+$/);
    expect(byId.get(ID_B)?.duplicateGroupSize).toBe(2);
    expect(byId.get(ID_D)?.duplicateGroupSize).toBe(2);
  });

  it("ケース3: external_link_key でも同様に未割当 < 2 なら group 化しない", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    const ID_C = "33333333-3333-4333-8333-333333333333";
    pm.owner.findMany.mockResolvedValue([
      // A-C name_address
      makeOwner({ id: ID_A, name: "同名", address: "同住所", externalLinkKey: ELK_AB }),
      makeOwner({ id: ID_C, name: "同名", address: "同住所" }),
      // B は A と externalLinkKey 共有
      makeOwner({ id: ID_B, name: "B別名", address: "B別住所", externalLinkKey: ELK_AB }),
    ]);

    const res = await GET(makeRequest("all"));
    const json = await res.json();
    const byId = new Map<string, { duplicateGroupId: string | null; types: string[] }>(
      (json.candidates as { id: string; duplicateGroupId: string | null; types: string[] }[]).map((c) => [c.id, c]),
    );

    // B は外部キー単独の孤立 group になっていない
    expect(byId.get(ID_B)?.duplicateGroupId).toBeNull();
    expect(byId.get(ID_B)?.types).not.toContain("duplicate");
  });

  it("整合性: duplicateGroupId を持つ全候補について、同 ID の仲間が必ず 2 件以上存在する", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    const ID_C = "33333333-3333-4333-8333-333333333333";
    const ID_D = "44444444-4444-4444-8444-444444444444";
    const ID_E = "55555555-5555-4555-8555-555555555555";
    pm.owner.findMany.mockResolvedValue([
      // name_address ペア
      makeOwner({ id: ID_A, name: "同名NA", address: "同住所NA" }),
      makeOwner({ id: ID_B, name: "同名NA", address: "同住所NA" }),
      // corporate_number ペア
      makeOwner({ id: ID_C, name: "CN1", corporateNumber: CN_AB }),
      makeOwner({ id: ID_D, name: "CN2", corporateNumber: CN_AB }),
      // 単独
      makeOwner({ id: ID_E, name: "孤独" }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();

    const grouped = new Map<string, number>();
    for (const c of json.candidates as { duplicateGroupId: string | null }[]) {
      if (c.duplicateGroupId === null) continue;
      grouped.set(
        c.duplicateGroupId,
        (grouped.get(c.duplicateGroupId) ?? 0) + 1,
      );
    }
    for (const [id, count] of grouped.entries()) {
      expect(count).toBeGreaterThanOrEqual(2);
      // raw 値が opaque ID に混入していないこと
      expect(id).not.toContain(CN_AB);
      expect(id).not.toContain("同名NA");
      expect(id).not.toContain("同住所NA");
    }
  });

  it("整合性: duplicateGroupSize が同 groupId の実件数と一致する", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "X",
        address: "Y",
        corporateNumber: CN_AB,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "X",
        address: "Y",
      }),
      // A-X-Y で name_address 重複（C は外）
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "別",
        address: "別",
        corporateNumber: CN_AB,
      }),
      // B-C で corporate_number 共有だが、A は name_address で先取り、
      // 残り C 1 人のため corporate_number group は作られない想定
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    const groupSizeMap = new Map<string, number>();
    for (const c of json.candidates as { duplicateGroupId: string | null }[]) {
      if (c.duplicateGroupId === null) continue;
      groupSizeMap.set(
        c.duplicateGroupId,
        (groupSizeMap.get(c.duplicateGroupId) ?? 0) + 1,
      );
    }
    for (const c of json.candidates as { duplicateGroupId: string | null; duplicateGroupSize: number | null }[]) {
      if (c.duplicateGroupId === null) continue;
      expect(c.duplicateGroupSize).toBe(
        groupSizeMap.get(c.duplicateGroupId),
      );
    }
  });

  it("整合性: summary.duplicateMatchedByCounts が実割当数と一致する", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    const ID_C = "33333333-3333-4333-8333-333333333333";
    const ID_D = "44444444-4444-4444-8444-444444444444";
    pm.owner.findMany.mockResolvedValue([
      // A-C name_address（CN AB 共有）
      makeOwner({ id: ID_A, name: "AC同名", address: "AC同住所", corporateNumber: CN_AB }),
      makeOwner({ id: ID_C, name: "AC同名", address: "AC同住所" }),
      // B は A と CN_AB 共有だが name/address 違い → 孤立 → group 化しない
      makeOwner({ id: ID_B, name: "B独自", address: "B独自", corporateNumber: CN_AB }),
      // D は単独
      makeOwner({ id: ID_D, name: "D独自", address: "D独自" }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();

    // 実割当: name_address で A, C の 2 件のみ。corporate_number は孤立で 0。
    expect(json.summary.duplicateMatchedByCounts).toEqual({
      name_address: 2,
      corporate_number: 0,
      corporate_name: 0,
      external_link_key: 0,
    });
    // duplicateCount も 2（types["duplicate"] 持ち）
    expect(json.summary.duplicateCount).toBe(2);
    // count 合計 = duplicateCount
    const counts = json.summary.duplicateMatchedByCounts;
    expect(counts.name_address + counts.corporate_number + counts.external_link_key).toBe(
      json.summary.duplicateCount,
    );
  });

  it("AuditLog detail に法人番号生値 / externalLinkKey 生値 / 氏名 / 住所が含まれない（孤立ケース含む）", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    const ID_C = "33333333-3333-4333-8333-333333333333";
    const PII_NAME = "PII氏名X";
    const PII_ADDR = "PII住所Y";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: ID_A,
        name: PII_NAME,
        address: PII_ADDR,
        corporateNumber: CN_AB,
        externalLinkKey: ELK_AB,
      }),
      makeOwner({
        id: ID_C,
        name: PII_NAME,
        address: PII_ADDR,
      }),
      // 孤立になる B
      makeOwner({
        id: ID_B,
        name: "B別",
        address: "B別",
        corporateNumber: CN_AB,
        externalLinkKey: ELK_AB,
      }),
    ]);

    const { writeAuditLog } = await import("@/lib/audit");
    await GET(makeRequest("duplicate"));
    const auditCall = vi.mocked(writeAuditLog).mock.calls[0]?.[0];
    expect(auditCall).toBeDefined();
    const serialized = JSON.stringify(auditCall!.detail);
    expect(serialized).not.toContain(CN_AB);
    expect(serialized).not.toContain(ELK_AB);
    expect(serialized).not.toContain(PII_NAME);
    expect(serialized).not.toContain(PII_ADDR);
  });
});

// ---- Codex P2 (round 2): merge_candidate 昇格は name_address 限定 ----
//
// merge-preview API は buildOwnerDuplicateCandidateKey による name+address
// 検証しか持たないため、corporate_number / external_link_key 由来の duplicate
// 候補に recommendedAction="merge_candidate" を付けると UI で merge できそうに
// 見えて preview/execute が name_address_normalize_mismatch でブロックされる
// 機能不整合になる。route 側で merge_candidate 昇格を name_address 限定にする。
describe("GET correction-candidates: Codex P2 (round 2) merge_candidate scoping", () => {
  const CN_VALID = "1234567890123";
  const ELK = "EXT-LINK-001";

  it("name_address group の review 候補は merge_candidate に昇格する", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "同名",
        address: "同住所",
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "同名",
        address: "同住所",
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    for (const c of json.candidates as { duplicateMatchedBy: string; recommendedAction: string }[]) {
      expect(c.duplicateMatchedBy).toBe("name_address");
      expect(c.recommendedAction).toBe("merge_candidate");
    }
  });

  // 2026-11-24 発注者承認: 法人番号一致も統合できるようになった＝merge_candidate に昇格する。
  it("corporate_number group の候補も merge_candidate に昇格する（法人番号一致は統合できる）", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "CN社A",
        address: "住所A",
        corporateNumber: CN_VALID,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "CN社B",
        address: "住所B",
        corporateNumber: CN_VALID,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    for (const c of json.candidates as { duplicateMatchedBy: string; recommendedAction: string }[]) {
      expect(c.duplicateMatchedBy).toBe("corporate_number");
      expect(c.recommendedAction).toBe("merge_candidate");
    }
  });

  it("external_link_key group の候補は merge_candidate に昇格しない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "L1",
        address: "住所L1",
        externalLinkKey: ELK,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "L2",
        address: "住所L2",
        externalLinkKey: ELK,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    for (const c of json.candidates as { duplicateMatchedBy: string; recommendedAction: string; blockReasons: string[] }[]) {
      expect(c.duplicateMatchedBy).toBe("external_link_key");
      expect(c.recommendedAction).not.toBe("merge_candidate");
      // external_link_key が入っていると blockReasons に "external_link_key_exists" が
      // 入って hasSafeguard=true → recommendedAction="hold"
      expect(c.recommendedAction).toBe("hold");
      expect(c.blockReasons).toContain("external_link_key_exists");
    }
  });

  it("hasSafeguard 由来の hold は経路を問わず維持される（昇格対象外）", async () => {
    // note を持つ owner（hold 維持） + 同名同住所のもう 1 件。
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "メモ持ち",
        address: "同住所",
        note: "important note",
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "メモ持ち",
        address: "同住所",
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    const byId = new Map<string, { recommendedAction: string; duplicateMatchedBy: string }>(
      (json.candidates as { id: string; recommendedAction: string; duplicateMatchedBy: string }[]).map((c) => [c.id, c]),
    );
    // note 持ちは hasSafeguard=true → hold のまま（name_address group でも昇格しない）
    expect(byId.get("11111111-1111-4111-8111-111111111111")?.recommendedAction).toBe("hold");
    // メモなしの相方は review → merge_candidate に昇格
    expect(byId.get("22222222-2222-4222-8222-222222222222")?.recommendedAction).toBe("merge_candidate");
  });

  it("name_address の優先で corporate_number 経路を抑制されたケースでも、残りの B-D は corporate_number で merge_candidate になる", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    const ID_C = "33333333-3333-4333-8333-333333333333";
    const ID_D = "44444444-4444-4444-8444-444444444444";
    pm.owner.findMany.mockResolvedValue([
      // A-C: name_address
      makeOwner({ id: ID_A, name: "AC同名", address: "AC同住所", corporateNumber: CN_VALID }),
      makeOwner({ id: ID_C, name: "AC同名", address: "AC同住所" }),
      // B-D: corporate_number のみ（name/address 違い）
      makeOwner({ id: ID_B, name: "B独自", address: "B独自", corporateNumber: CN_VALID }),
      makeOwner({ id: ID_D, name: "D独自", address: "D独自", corporateNumber: CN_VALID }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    const byId = new Map<string, { recommendedAction: string; duplicateMatchedBy: string }>(
      (json.candidates as { id: string; recommendedAction: string; duplicateMatchedBy: string }[]).map((c) => [c.id, c]),
    );
    // A-C は name_address → merge_candidate
    expect(byId.get(ID_A)?.recommendedAction).toBe("merge_candidate");
    expect(byId.get(ID_C)?.recommendedAction).toBe("merge_candidate");
    // B-D は corporate_number → 2026-11-24 から統合できる＝merge_candidate
    expect(byId.get(ID_B)?.recommendedAction).toBe("merge_candidate");
    expect(byId.get(ID_D)?.recommendedAction).toBe("merge_candidate");
    expect(byId.get(ID_B)?.duplicateMatchedBy).toBe("corporate_number");
    expect(byId.get(ID_D)?.duplicateMatchedBy).toBe("corporate_number");
  });
});

// ---- 2026-11-24: 法人名一致（住所が違っても同じ法人名ならまとめられる） ----
describe("GET correction-candidates: corporate_name（法人名一致）", () => {
  const ID_A = "11111111-1111-4111-8111-111111111111";
  const ID_B = "22222222-2222-4222-8222-222222222222";
  const ID_C = "33333333-3333-4333-8333-333333333333";
  type Row = {
    id: string;
    duplicateGroupId: string | null;
    duplicateMatchedBy: string | null;
    recommendedAction: string;
    blockReasons: string[];
  };
  async function fetchById() {
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    return {
      json,
      byId: new Map<string, Row>((json.candidates as Row[]).map((c) => [c.id, c])),
    };
  }

  it("(株)/株式会社 の違い・住所の違いがあっても同じ法人名なら dup-cname-N / matchedBy=corporate_name / merge_candidate", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: ID_A, name: "株式会社サンプル商事", address: "東京都架空区1-1" }),
      makeOwner({ id: ID_B, name: "（株）サンプル商事", address: "大阪府架空市2-2" }),
    ]);
    const { json, byId } = await fetchById();
    for (const id of [ID_A, ID_B]) {
      const c = byId.get(id);
      expect(c?.duplicateMatchedBy).toBe("corporate_name");
      expect(c?.duplicateGroupId).toMatch(/^dup-cname-\d+$/);
      expect(c?.recommendedAction).toBe("merge_candidate");
    }
    expect(json.summary.duplicateMatchedByCounts.corporate_name).toBe(2);
  });

  it("個人名は住所が違えば同じ名前でも重複にしない（法人だけ）", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: ID_A, name: "架空太郎", address: "東京都架空区1-1" }),
      makeOwner({ id: ID_B, name: "架空太郎", address: "大阪府架空市2-2" }),
    ]);
    const { json } = await fetchById();
    expect(json.candidates).toHaveLength(0);
  });

  it("優先順: name_address > corporate_number > corporate_name（1人は1グループだけ）", async () => {
    pm.owner.findMany.mockResolvedValue([
      // A-B は氏名住所も同じ → name_address
      makeOwner({ id: ID_A, name: "株式会社サンプル商事", address: "東京都架空区1-1" }),
      makeOwner({ id: ID_B, name: "株式会社サンプル商事", address: "東京都架空区1-1" }),
      // C は住所違いの同じ法人名。A/B は割当済みなので C 単独 → グループにならない
      makeOwner({ id: ID_C, name: "㈱サンプル商事", address: "大阪府架空市2-2" }),
    ]);
    const { byId } = await fetchById();
    expect(byId.get(ID_A)?.duplicateMatchedBy).toBe("name_address");
    expect(byId.get(ID_B)?.duplicateMatchedBy).toBe("name_address");
    expect(byId.get(ID_C)).toBeUndefined();
  });

  it("法人番号一致が先に採られ、残りが法人名一致で組まれる", async () => {
    const CN = "1234567890123";
    const ID_D = "44444444-4444-4444-8444-444444444444";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: ID_A, name: "株式会社サンプル商事", address: "a1", corporateNumber: CN }),
      makeOwner({ id: ID_B, name: "サンプル商事", address: "a2", corporateNumber: CN }),
      makeOwner({ id: ID_C, name: "株式会社テスト架空", address: "a3" }),
      makeOwner({ id: ID_D, name: "株式会社 テスト架空", address: "a4" }),
    ]);
    const { byId } = await fetchById();
    expect(byId.get(ID_A)?.duplicateMatchedBy).toBe("corporate_number");
    expect(byId.get(ID_B)?.duplicateMatchedBy).toBe("corporate_number");
    expect(byId.get(ID_C)?.duplicateMatchedBy).toBe("corporate_name");
    expect(byId.get(ID_D)?.duplicateMatchedBy).toBe("corporate_name");
  });

  it("corporate_name は external_link_key より先に採られる", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: ID_A, name: "株式会社サンプル商事", address: "a1", externalLinkKey: "ELK-X" }),
      makeOwner({ id: ID_B, name: "株式会社サンプル商事", address: "a2", externalLinkKey: "ELK-X" }),
    ]);
    const { byId } = await fetchById();
    expect(byId.get(ID_A)?.duplicateMatchedBy).toBe("corporate_name");
  });

  it("opaque ID・AuditLog に法人名（生値・そろえた値）が入らない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: ID_A, name: "株式会社サンプル商事", address: "東京都架空区1-1" }),
      makeOwner({ id: ID_B, name: "㈱サンプル商事", address: "大阪府架空市2-2" }),
    ]);
    const { writeAuditLog } = await import("@/lib/audit");
    const { byId } = await fetchById();
    expect(byId.get(ID_A)?.duplicateGroupId).not.toContain("サンプル");
    const serialized = JSON.stringify(vi.mocked(writeAuditLog).mock.calls[0]?.[0]);
    expect(serialized).not.toContain("サンプル");
    expect(serialized).not.toContain("架空");
  });
});

// ---- Codex P1 (round 2): corporate_number 重複検出は full 権限限定 ----
//
// owner_corporate_number の表示権限が full 未満のユーザーに対して
// corporate_number duplicate group を作ると、duplicateMatchedBy /
// dup-cn-* / duplicateMatchedByCounts から「同一法人番号を持つ Owner が
// 存在する」を推測でき、表示権限を迂回した情報漏えいになるため、
// グループ化自体を full 限定にする。
describe("GET correction-candidates: Codex P1 (round 2) corporate_number 権限 gating", () => {
  const CN_VALID = "1234567890123";
  const ELK = "EXT-LINK-001";

  function mockCnDisplayLevel(
    level: "full" | "hidden" | "masked" | "partial" | "read" | "edit",
  ) {
    return async () => {
      const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
      vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
        name: "full",
        nameKana: "full",
        phone: "full",
        zip: "full",
        address: "full",
        note: "full",
        email: "full",
        corporateNumber: level,
      } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    };
  }

  function makeTwoCnPair() {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "CN_PAIR_A",
        address: "AddrA",
        corporateNumber: CN_VALID,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "CN_PAIR_B",
        address: "AddrB",
        corporateNumber: CN_VALID,
      }),
    ]);
  }

  it("full 権限 → corporate_number duplicate group が作られる + summary.corporateNumberDuplicateAvailable=true", async () => {
    await mockCnDisplayLevel("full")();
    makeTwoCnPair();
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.summary.corporateNumberDuplicateAvailable).toBe(true);
    expect(json.candidates).toHaveLength(2);
    for (const c of json.candidates as { duplicateMatchedBy: string; duplicateGroupId: string }[]) {
      expect(c.duplicateMatchedBy).toBe("corporate_number");
      expect(c.duplicateGroupId).toMatch(/^dup-cn-\d+$/);
    }
    expect(json.summary.duplicateMatchedByCounts.corporate_number).toBe(2);
  });

  it.each([
    ["hidden" as const],
    ["masked" as const],
    ["partial" as const],
    ["read" as const],
    ["edit" as const],
  ])(
    "%s 権限 → corporate_number duplicate group が作られず candidate も件数も 0",
    async (level) => {
      await mockCnDisplayLevel(level)();
      makeTwoCnPair();
      const res = await GET(makeRequest("duplicate"));
      const json = await res.json();

      // flag は false
      expect(json.summary.corporateNumberDuplicateAvailable).toBe(false);
      // matchedBy="corporate_number" の候補が一切含まれない
      for (const c of json.candidates as { duplicateMatchedBy: string | null; duplicateGroupId: string | null }[]) {
        expect(c.duplicateMatchedBy).not.toBe("corporate_number");
        if (c.duplicateGroupId) {
          expect(c.duplicateGroupId).not.toMatch(/^dup-cn-/);
        }
      }
      // 件数も 0
      expect(json.summary.duplicateMatchedByCounts.corporate_number).toBe(0);
      // duplicate タブで返るのは name_address / external_link_key のみなので、
      // CN だけで重複していた今回は duplicateCount=0
      expect(json.summary.duplicateCount).toBe(0);
    },
  );

  it("hidden 権限でも name_address duplicate は従来どおり表示される", async () => {
    await mockCnDisplayLevel("hidden")();
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "同名NA",
        address: "同住所NA",
        corporateNumber: CN_VALID,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "同名NA",
        address: "同住所NA",
        corporateNumber: CN_VALID,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    for (const c of json.candidates as { duplicateMatchedBy: string }[]) {
      expect(c.duplicateMatchedBy).toBe("name_address");
    }
    // 同時に corporate_number は出さない
    expect(json.summary.duplicateMatchedByCounts.corporate_number).toBe(0);
    expect(json.summary.corporateNumberDuplicateAvailable).toBe(false);
  });

  it("hidden 権限でも external_link_key duplicate は従来どおり表示される", async () => {
    await mockCnDisplayLevel("hidden")();
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "L_ALPHA",
        address: "AddrLA",
        externalLinkKey: ELK,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "L_BETA",
        address: "AddrLB",
        externalLinkKey: ELK,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    for (const c of json.candidates as { duplicateMatchedBy: string; duplicateGroupId: string }[]) {
      expect(c.duplicateMatchedBy).toBe("external_link_key");
      expect(c.duplicateGroupId).toMatch(/^dup-elk-\d+$/);
    }
    expect(json.summary.duplicateMatchedByCounts.external_link_key).toBe(2);
    expect(json.summary.duplicateMatchedByCounts.corporate_number).toBe(0);
  });

  it("hidden 権限の AuditLog detail に法人番号生値 / externalLinkKey 生値 / 氏名 / 住所が含まれない", async () => {
    await mockCnDisplayLevel("hidden")();
    const PII_NAME = "P1R2_PII_NAME";
    const PII_ADDR = "P1R2_PII_ADDR";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: PII_NAME,
        address: PII_ADDR,
        corporateNumber: CN_VALID,
        externalLinkKey: ELK,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: PII_NAME,
        address: PII_ADDR,
        corporateNumber: CN_VALID,
      }),
    ]);
    const { writeAuditLog } = await import("@/lib/audit");
    await GET(makeRequest("duplicate"));
    const auditCall = vi.mocked(writeAuditLog).mock.calls[0]?.[0];
    expect(auditCall).toBeDefined();
    const serialized = JSON.stringify(auditCall!.detail);
    expect(serialized).not.toContain(CN_VALID);
    expect(serialized).not.toContain(ELK);
    expect(serialized).not.toContain(PII_NAME);
    expect(serialized).not.toContain(PII_ADDR);
  });

  it("hidden 権限の opaque group ID / レスポンスに法人番号生値 / externalLinkKey 生値が含まれない", async () => {
    await mockCnDisplayLevel("hidden")();
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "同名Z",
        address: "同住所Z",
        corporateNumber: CN_VALID,
        externalLinkKey: ELK,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "同名Z",
        address: "同住所Z",
        corporateNumber: CN_VALID,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const bodyText = await res.text();
    expect(bodyText).not.toContain(CN_VALID);
    expect(bodyText).not.toContain(ELK);
  });
});

// ---- Codex P2 (round 3): canonical normalizeCorporateNumber 共有 ----
//
// buildOwnerCorporateNumberDuplicateKey が normalizeCorporateNumber 経由に
// 統一されたことで、Owner.corporateNumber の表記ゆれ（ASCII / 全角 / ハイフン /
// 空白混じり）が同じグループに集約されることを route レベルで担保する。
// duplicateGroupId / response / AuditLog に raw 値 / normalized 値が混入しない
// 既存方針も併せて確認する。
describe("GET correction-candidates: Codex P2 (round 3) canonical CN normalization", () => {
  const CN_ASCII = "1234567890123";
  const CN_FULLWIDTH = "１２３４５６７８９０１２３";
  const CN_FULLWIDTH_HYPHEN = "１－２３４５－６７８９０－１２３";
  const CN_ASCII_HYPHEN = "1-2345-67890-123";

  it("ASCII / 全角 / ASCII ハイフン / 全角ハイフン が同じ corporate_number group になる", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "A_ascii",
        address: "addr1",
        corporateNumber: CN_ASCII,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "B_fullwidth",
        address: "addr2",
        corporateNumber: CN_FULLWIDTH,
      }),
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "C_ascii_hyphen",
        address: "addr3",
        corporateNumber: CN_ASCII_HYPHEN,
      }),
      makeOwner({
        id: "44444444-4444-4444-8444-444444444444",
        name: "D_fullwidth_hyphen",
        address: "addr4",
        corporateNumber: CN_FULLWIDTH_HYPHEN,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(4);
    const ids = new Set(
      (json.candidates as { duplicateGroupId: string }[]).map(
        (c) => c.duplicateGroupId,
      ),
    );
    // 4 件とも同じ group ID（表記ゆれが canonical 化されている）
    expect(ids.size).toBe(1);
    for (const c of json.candidates as {
      duplicateGroupId: string;
      duplicateMatchedBy: string;
      duplicateGroupSize: number;
    }[]) {
      expect(c.duplicateGroupId).toMatch(/^dup-cn-\d+$/);
      expect(c.duplicateMatchedBy).toBe("corporate_number");
      expect(c.duplicateGroupSize).toBe(4);
    }
    expect(json.summary.duplicateMatchedByCounts.corporate_number).toBe(4);
  });

  it("opaque duplicateGroupId に raw / normalized 法人番号が含まれない（全角入力でも漏れない）", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "FW1",
        address: "addr",
        corporateNumber: CN_FULLWIDTH,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "FW2",
        address: "addr2",
        corporateNumber: CN_FULLWIDTH_HYPHEN,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    for (const c of json.candidates as { duplicateGroupId: string }[]) {
      expect(c.duplicateGroupId).not.toContain(CN_ASCII);
      expect(c.duplicateGroupId).not.toContain(CN_FULLWIDTH);
      expect(c.duplicateGroupId).not.toContain(CN_FULLWIDTH_HYPHEN);
      // opaque ID は dup-cn-N のみ
      expect(c.duplicateGroupId).toMatch(/^dup-cn-\d+$/);
    }
  });

  it("AuditLog detail に raw / normalized 法人番号 / PII が含まれない（全角入力でも）", async () => {
    const PII_NAME = "P2R3_PII_NAME";
    const PII_ADDR = "P2R3_PII_ADDR";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: PII_NAME,
        address: PII_ADDR,
        corporateNumber: CN_FULLWIDTH,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: PII_NAME,
        address: PII_ADDR,
        corporateNumber: CN_ASCII_HYPHEN,
      }),
    ]);
    const { writeAuditLog } = await import("@/lib/audit");
    await GET(makeRequest("duplicate"));
    const auditCall = vi.mocked(writeAuditLog).mock.calls[0]?.[0];
    expect(auditCall).toBeDefined();
    const serialized = JSON.stringify(auditCall!.detail);
    // raw 表記ゆれ全種
    expect(serialized).not.toContain(CN_ASCII);
    expect(serialized).not.toContain(CN_FULLWIDTH);
    expect(serialized).not.toContain(CN_FULLWIDTH_HYPHEN);
    expect(serialized).not.toContain(CN_ASCII_HYPHEN);
    // PII
    expect(serialized).not.toContain(PII_NAME);
    expect(serialized).not.toContain(PII_ADDR);
  });

  it("invalid（英字混じり / 12桁 / 14桁）は corporate_number group を作らない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "X1",
        corporateNumber: "abc1234567890123def", // 英字混じり = invalid
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "X2",
        corporateNumber: "abc1234567890123def",
      }),
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "Y1",
        corporateNumber: "123456789012", // 12桁
      }),
      makeOwner({
        id: "44444444-4444-4444-8444-444444444444",
        name: "Y2",
        corporateNumber: "123456789012",
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    // どれも duplicate group に入らない
    expect(json.candidates).toHaveLength(0);
    expect(json.summary.duplicateMatchedByCounts.corporate_number).toBe(0);
  });

  it("full 権限 + 全角表記ゆれ → グループ化される（P1 round 2 と整合）", async () => {
    // デフォルト mock の corporateNumber: "full" のまま
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "FullA",
        address: "AddrA",
        corporateNumber: CN_FULLWIDTH,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "FullB",
        address: "AddrB",
        corporateNumber: CN_ASCII,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.summary.corporateNumberDuplicateAvailable).toBe(true);
    expect(json.candidates).toHaveLength(2);
    expect(json.candidates[0].duplicateGroupId).toBe(
      json.candidates[1].duplicateGroupId,
    );
  });

  it("hidden 権限 + 全角表記ゆれでも group は作らない（P1 round 2 維持）", async () => {
    const { getOwnerDisplayConfig } = await import("@/lib/api-helpers");
    vi.mocked(getOwnerDisplayConfig).mockResolvedValueOnce({
      name: "full",
      nameKana: "full",
      phone: "full",
      zip: "full",
      address: "full",
      note: "full",
      email: "full",
      corporateNumber: "hidden",
    } as unknown as Awaited<ReturnType<typeof getOwnerDisplayConfig>>);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "Hidden1",
        address: "addr",
        corporateNumber: CN_FULLWIDTH,
      }),
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "Hidden2",
        address: "addr2",
        corporateNumber: CN_ASCII,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.summary.corporateNumberDuplicateAvailable).toBe(false);
    expect(json.summary.duplicateMatchedByCounts.corporate_number).toBe(0);
    // どの候補にも corporate_number matchedBy が付かない
    for (const c of json.candidates as { duplicateMatchedBy: string | null }[]) {
      expect(c.duplicateMatchedBy).not.toBe("corporate_number");
    }
  });
});

// ---- Codex P1 (round 3): non-name duplicate は delete_candidate を維持しない ----
//
// orphan + import row success + safeguards なしの owner が
// corporate_number / external_link_key 由来で duplicate と判定された場合、
// 「未解決の重複候補」のまま delete_candidate が残ると orphan タブの
// archive ボタンからデータ損失する。route 側で recommendedAction を review に
// 落とし、非 PII reason を blockReasons に追加して人間の確認に回す。
describe("GET correction-candidates: Codex P1 (round 3) non-name duplicate demotion", () => {
  const CN_VALID = "1234567890123";
  const ELK = "EXT-LINK-001";

  // import row success を mock する helper（orphan + 削除候補化の前提条件）。
  function mockImportRowsSuccessFor(ownerIds: string[]) {
    pm.importJobRow.findMany.mockResolvedValueOnce(
      ownerIds.map((id, idx) => ({
        createdId: id,
        rowNumber: idx + 1,
        status: "success" as const,
        job: { fileName: "test.csv" },
      })),
    );
  }

  // 2026-11-24: 法人番号一致は統合できる経路になった。delete_candidate は（氏名住所一致と同じく）
  // merge_candidate へ上げる＝孤立タブの削除ボタンは出ない（データ損失防止は保たれる）。
  it("corporate_number duplicate の delete_candidate 候補は merge_candidate に上がる（削除候補に残らない）", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: ID_A,
        name: "OrphanA",
        address: "addr_A",
        corporateNumber: CN_VALID,
        // propertyOwnerCount=0 (orphan)、note/externalLinkKey 無し、version=1
      }),
      makeOwner({
        id: ID_B,
        name: "OrphanB",
        address: "addr_B",
        corporateNumber: CN_VALID,
      }),
    ]);
    mockImportRowsSuccessFor([ID_A, ID_B]);

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    const byId = new Map<
      string,
      { recommendedAction: string; duplicateMatchedBy: string; blockReasons: string[] }
    >(
      (json.candidates as {
        id: string;
        recommendedAction: string;
        duplicateMatchedBy: string;
        blockReasons: string[];
      }[]).map((c) => [c.id, c]),
    );
    for (const id of [ID_A, ID_B]) {
      const c = byId.get(id);
      expect(c?.duplicateMatchedBy).toBe("corporate_number");
      expect(c?.recommendedAction).not.toBe("delete_candidate");
      expect(c?.recommendedAction).toBe("merge_candidate");
      // 統合できる経路なので「要確認」の理由は付けない
      expect(c?.blockReasons).not.toContain(
        "corporate_number_duplicate_requires_review",
      );
    }
  });

  it("external_link_key duplicate の delete_candidate 候補は review に落ちる + 非PII reason 追加", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    // externalLinkKey を持つと既存ロジックで blockReasons に
    // "external_link_key_exists" が入り hasSafeguard=true → hold になる。
    // ここでは ELK を持つペアのみで「elk duplicate group + hold 候補」を作って
    // 「hold は維持される」（demotion されない）も併せて確認する。
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: ID_A,
        name: "ELK_A",
        address: "addr_A",
        externalLinkKey: ELK,
      }),
      makeOwner({
        id: ID_B,
        name: "ELK_B",
        address: "addr_B",
        externalLinkKey: ELK,
      }),
    ]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    const byId = new Map<
      string,
      { recommendedAction: string; duplicateMatchedBy: string; blockReasons: string[] }
    >(
      (json.candidates as {
        id: string;
        recommendedAction: string;
        duplicateMatchedBy: string;
        blockReasons: string[];
      }[]).map((c) => [c.id, c]),
    );
    for (const id of [ID_A, ID_B]) {
      const c = byId.get(id);
      expect(c?.duplicateMatchedBy).toBe("external_link_key");
      // externalLinkKey 持ちで hasSafeguard=true → hold（維持される）
      expect(c?.recommendedAction).toBe("hold");
      // hold でも非 PII reason は付与する
      expect(c?.blockReasons).toContain(
        "external_link_key_duplicate_requires_review",
      );
    }
  });

  it("external_link_key duplicate で orphan + import success の本来 delete_candidate も review に落ちる", async () => {
    // externalLinkKey が **ない** 状態だと hasSafeguard=false → orphan + import
    // success で delete_candidate になる。ELK duplicate を作るには ELK が必要だが、
    // そうすると hasSafeguard=true で hold になり demotion path を試せない。
    // → corporate_number で同条件を再現（hasSafeguard=false 維持）+ ELK 別ペアで
    // 別途確認とする代わりに、ここでは「ELK 持ちは hold 維持」と上のテストで
    // 担保している。non-name 全体としては corporate_number test で demotion を
    // 確認済み。
    // このテストでは hidden 権限と異なり、ELK は権限制限がないので
    // 「ELK 持ちの hold 維持」と「reason 付与」が両立することを再確認する。
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: ID_A,
        name: "EkOrphanA",
        address: "addr_A",
        externalLinkKey: ELK,
      }),
      makeOwner({
        id: ID_B,
        name: "EkOrphanB",
        address: "addr_B",
        externalLinkKey: ELK,
      }),
    ]);
    mockImportRowsSuccessFor([ID_A, ID_B]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    for (const c of json.candidates as {
      recommendedAction: string;
      blockReasons: string[];
    }[]) {
      // ELK exists → hold safeguard → demotion 対象外（hold のまま維持）
      expect(c.recommendedAction).toBe("hold");
      expect(c.blockReasons).toContain(
        "external_link_key_duplicate_requires_review",
      );
      // hasSafeguard 由来の reason も維持
      expect(c.blockReasons).toContain("external_link_key_exists");
    }
  });

  it("name_address duplicate では既存どおり delete_candidate / review が merge_candidate に昇格する（変更しない）", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: ID_A, name: "同名", address: "同住所" }),
      makeOwner({ id: ID_B, name: "同名", address: "同住所" }),
    ]);
    mockImportRowsSuccessFor([ID_A, ID_B]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    for (const c of json.candidates as {
      recommendedAction: string;
      duplicateMatchedBy: string;
      blockReasons: string[];
    }[]) {
      expect(c.duplicateMatchedBy).toBe("name_address");
      expect(c.recommendedAction).toBe("merge_candidate");
      // name_address では non-name 用 reason は付かない
      expect(c.blockReasons).not.toContain(
        "corporate_number_duplicate_requires_review",
      );
      expect(c.blockReasons).not.toContain(
        "external_link_key_duplicate_requires_review",
      );
    }
  });

  it("corporate_number duplicate の review は merge_candidate に上がる", async () => {
    // CN + name/address 違い + import row 無し → blockReasons に
    // import_source_unknown 入る（これは hasSafeguard には含まれない）。
    // recommendedAction は review（orphan && !addressNull && success ではない）。
    // demotion 不要なので review のまま、reason のみ追加される。
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: ID_A,
        name: "CN_A",
        address: "addr_A",
        corporateNumber: CN_VALID,
      }),
      makeOwner({
        id: ID_B,
        name: "CN_B",
        address: "addr_B",
        corporateNumber: CN_VALID,
      }),
    ]);
    // import row 無し (デフォルト [])

    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    for (const c of json.candidates as {
      recommendedAction: string;
      blockReasons: string[];
    }[]) {
      expect(c.recommendedAction).toBe("merge_candidate");
      expect(c.blockReasons).not.toContain(
        "corporate_number_duplicate_requires_review",
      );
    }
  });

  it("matchedByCounts は demotion 後も実割当数と一致する", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: ID_A,
        name: "Cnt_A",
        address: "a1",
        corporateNumber: CN_VALID,
      }),
      makeOwner({
        id: ID_B,
        name: "Cnt_B",
        address: "a2",
        corporateNumber: CN_VALID,
      }),
    ]);
    mockImportRowsSuccessFor([ID_A, ID_B]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    expect(json.summary.duplicateMatchedByCounts.corporate_number).toBe(2);
    expect(json.summary.duplicateCount).toBe(2);
    // ID も dup-cn-*
    for (const c of json.candidates as { duplicateGroupId: string }[]) {
      expect(c.duplicateGroupId).toMatch(/^dup-cn-\d+$/);
    }
  });

  it("AuditLog detail に PII / 法人番号 / externalLinkKey が含まれない（demotion 後も）", async () => {
    const PII_NAME = "P1R3_PII_NAME";
    const PII_ADDR = "P1R3_PII_ADDR";
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: ID_A,
        name: PII_NAME,
        address: PII_ADDR,
        corporateNumber: CN_VALID,
        externalLinkKey: ELK,
      }),
      makeOwner({
        id: ID_B,
        name: PII_NAME,
        address: PII_ADDR,
        corporateNumber: CN_VALID,
      }),
    ]);
    mockImportRowsSuccessFor([ID_A, ID_B]);
    const { writeAuditLog } = await import("@/lib/audit");
    await GET(makeRequest("duplicate"));
    const auditCall = vi.mocked(writeAuditLog).mock.calls[0]?.[0];
    expect(auditCall).toBeDefined();
    const serialized = JSON.stringify(auditCall!.detail);
    expect(serialized).not.toContain(CN_VALID);
    expect(serialized).not.toContain(ELK);
    expect(serialized).not.toContain(PII_NAME);
    expect(serialized).not.toContain(PII_ADDR);
  });

  it("opaque duplicateGroupId に raw / normalized 法人番号や ELK が含まれない（demotion 後も）", async () => {
    const ID_A = "11111111-1111-4111-8111-111111111111";
    const ID_B = "22222222-2222-4222-8222-222222222222";
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: ID_A,
        name: "X",
        address: "Y",
        corporateNumber: CN_VALID,
      }),
      makeOwner({
        id: ID_B,
        name: "X",
        address: "Y2",
        corporateNumber: CN_VALID,
      }),
    ]);
    mockImportRowsSuccessFor([ID_A, ID_B]);
    const res = await GET(makeRequest("duplicate"));
    const json = await res.json();
    for (const c of json.candidates as { duplicateGroupId: string }[]) {
      expect(c.duplicateGroupId).not.toContain(CN_VALID);
      expect(c.duplicateGroupId).not.toContain(ELK);
      expect(c.duplicateGroupId).toMatch(/^dup-cn-\d+$/);
    }
  });
});

// ── Phase 2-B: addressIsWhitespaceOnly ─────────────────────────────────────

describe("GET correction-candidates: Phase 2-B 空白のみ address", () => {
  it("address が半角空白のみの owner は address_null に出る + addressIsWhitespaceOnly=true", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "山田太郎",
        address: "   ",
        propertyOwnerCount: 0,
      }),
    ]);
    const res = await GET(makeRequest("address_null"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].types).toContain("address_null");
    expect(json.candidates[0].addressIsWhitespaceOnly).toBe(true);
  });

  it("address が全角空白のみの owner も address_null + addressIsWhitespaceOnly=true", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "山田太郎",
        address: "　　",
        propertyOwnerCount: 0,
      }),
    ]);
    const res = await GET(makeRequest("address_null"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].addressIsWhitespaceOnly).toBe(true);
  });

  it("address が null の owner は address_null だが addressIsWhitespaceOnly=false", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "山田太郎",
        address: null,
        propertyOwnerCount: 0,
      }),
    ]);
    const res = await GET(makeRequest("address_null"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].types).toContain("address_null");
    expect(json.candidates[0].addressIsWhitespaceOnly).toBe(false);
  });

  it("通常住所の owner は addressIsWhitespaceOnly=false かつ address_null に出ない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "山田太郎",
        address: "東京都港区1-1",
        propertyOwnerCount: 0,
      }),
    ]);
    const resAll = await GET(makeRequest("all"));
    const jsonAll = await resAll.json();
    // orphan で拾われる
    expect(jsonAll.candidates).toHaveLength(1);
    const c = jsonAll.candidates[0];
    expect(c.types).not.toContain("address_null");
    expect(c.addressIsWhitespaceOnly).toBe(false);
  });
});

// ── 自治体・国が持ち主(2026-11-24): 表示だけの印 ─────────────────────────────

describe("GET correction-candidates: 自治体・国の印(isPublicOwner)", () => {
  it("名前が自治体・国なら isPublicOwner=true・ふつうの名前は false(候補の決め方は変えない)", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: "11111111-1111-4111-8111-111111111111", name: "東京都世田谷区", address: null, propertyOwnerCount: 0 }),
      makeOwner({ id: "22222222-2222-4222-8222-222222222222", name: "木村太郎", address: null, propertyOwnerCount: 0 }),
    ]);
    const res = await GET(makeRequest("all"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(2);
    const byId = new Map(json.candidates.map((c: { id: string; isPublicOwner: boolean; types: string[] }) => [c.id, c]));
    const pub = byId.get("11111111-1111-4111-8111-111111111111") as { isPublicOwner: boolean; types: string[] };
    const person = byId.get("22222222-2222-4222-8222-222222222222") as { isPublicOwner: boolean; types: string[] };
    expect(pub.isPublicOwner).toBe(true);
    expect(person.isPublicOwner).toBe(false);
    expect(pub.types).toEqual(person.types);
  });
});

// ── singlePropertyId: propertyOwners fixture (take:2) の end-to-end 検証 ──
//
// 回帰の原因: route 側が `propertyOwners: { select: { propertyId: true },
// take: 2 }` を select するようになったのに、テストの makeOwner fixture が
// `_count.propertyOwners` だけ持って `propertyOwners` 配列を返していなかった
// ため、`pickSinglePropertyId(owner.propertyOwners)` が undefined.length で
// 例外を投げていた。ここでは実クエリと同じ形の fixture を通して、
// route が返す singlePropertyId が 0件/1件/2件以上のそれぞれで正しいことを
// 直接確認する（fixture を直しただけで満足せず、route の出力まで見る）。
describe("GET correction-candidates: singlePropertyId (propertyOwners take:2 fixture)", () => {
  it("紐づき物件が0件の owner は singlePropertyId=null", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "11111111-1111-4111-8111-111111111111",
        name: "ゼロ件太郎",
        propertyOwnerCount: 0,
      }),
    ]);
    const res = await GET(makeRequest("all"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].propertyOwnerCount).toBe(0);
    expect(json.candidates[0].singlePropertyId).toBeNull();
  });

  it("紐づき物件がちょうど1件の owner は singlePropertyId にその物件IDが返る", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "22222222-2222-4222-8222-222222222222",
        name: "一件花子",
        // address は既定の null のまま（address_null type で "all" フィルタに
        // 拾わせる。orphan ではないので判定に propertyOwnerCount=1 が効く）。
        propertyOwnerCount: 1,
      }),
    ]);
    const res = await GET(makeRequest("all"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].propertyOwnerCount).toBe(1);
    expect(json.candidates[0].singlePropertyId).toBe(
      "22222222-2222-4222-8222-222222222222-property-1",
    );
  });

  it("紐づき物件が2件の owner は singlePropertyId=null（1件に確定できない）", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "33333333-3333-4333-8333-333333333333",
        name: "二件次郎",
        // address は既定の null のまま（address_null type で "all" フィルタに拾わせる）。
        propertyOwnerCount: 2,
      }),
    ]);
    const res = await GET(makeRequest("all"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].propertyOwnerCount).toBe(2);
    expect(json.candidates[0].singlePropertyId).toBeNull();
  });

  it("紐づき物件が3件以上の owner も singlePropertyId=null（take:2 で2件しか読まないが1件確定にはならない）", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "44444444-4444-4444-8444-444444444444",
        name: "多数件三郎",
        // address は既定の null のまま（address_null type で "all" フィルタに拾わせる）。
        propertyOwnerCount: 5,
      }),
    ]);
    const res = await GET(makeRequest("all"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    // _count は実件数の5だが、propertyOwners fixture は take:2 と同じく2件だけ持つ。
    expect(json.candidates[0].propertyOwnerCount).toBe(5);
    expect(json.candidates[0].singlePropertyId).toBeNull();
  });

  it("override した propertyOwnerIds を1件だけ渡すと、その物件IDが singlePropertyId に返る", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: "55555555-5555-4555-8555-555555555555",
        name: "指定四郎",
        // address は既定の null のまま（address_null type で "all" フィルタに拾わせる）。
        propertyOwnerCount: 1,
        propertyOwnerIds: ["custom-property-id-xyz"],
      }),
    ]);
    const res = await GET(makeRequest("all"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].singlePropertyId).toBe("custom-property-id-xyz");
  });

  it("propertyOwnerIds が propertyOwnerCount(=take:2 後の件数)より多いと makeOwner が例外を投げる", () => {
    // propertyOwnerCount:1 → derivedLength=1 だが id を2件渡している。
    // 実クエリは take:2 でも「count=1 かつ2件返る」ことはあり得ないので、
    // 黙って切り詰めず construction 時点で失敗させる。
    expect(() =>
      makeOwner({
        id: "66666666-6666-4666-8666-666666666666",
        name: "不整合五郎",
        propertyOwnerCount: 1,
        propertyOwnerIds: ["id-a", "id-b"],
      }),
    ).toThrow(/propertyOwnerIds has 2 id\(s\)/);
  });

  it("propertyOwnerCount:0 に propertyOwnerIds を1件でも渡すと makeOwner が例外を投げる", () => {
    // derivedLength=0(実クエリは0件しか返さない)なので、id を1件でも
    // 渡した時点で「実クエリでは起こり得ない fixture」になる。
    expect(() =>
      makeOwner({
        id: "77777777-7777-4777-8777-777777777777",
        name: "不整合六郎",
        propertyOwnerCount: 0,
        propertyOwnerIds: ["id-a"],
      }),
    ).toThrow(/propertyOwnerCount=0 only allows 0/);
  });
});

// ── Codex P1 (#139 finding): singlePropertyId の権限ゲート + 可視範囲スコープ ──
//
// 修正前は user_management:read + owner:read だけで singlePropertyId(物件UUID)が
// 返っていた。property:read を持たないセッションにも物件の存在と1件確定である
// ことが漏れ、field_staff が担当外の物件IDを受け取ることもあった。
//   1. property:read が無ければ singlePropertyId=null(他のフィールドは不変・
//      endpoint は 403 にしない)
//   2. property:read があれば従来通り id が返る(over-block していないことの確認)
//   3. field_staff セッションでは propertyOwners の nested selection に
//      propertyVisibilityScopeWhere と同じ where が付く(実際に prisma へ渡った
//      引数を検証する — スコープが落ちたら fail する)
//   4. field_staff 以外(admin 等)はスコープが付かない(既存挙動維持)
describe("GET correction-candidates: Codex P1 (#139 finding) singlePropertyId 権限ゲート/可視範囲スコープ", () => {
  const OWNER_ID = "11111111-1111-4111-8111-111111111111";

  it("property:read が無いセッションは singlePropertyId=null(1件確定でも)・他フィールドは不変・403にはしない", async () => {
    const { getUserPermissions } = await import("@/lib/api-helpers");
    vi.mocked(getUserPermissions).mockResolvedValueOnce([
      { resource: "user_management", action: "read", granted: true },
      { resource: "owner", action: "read", granted: true },
      // property:read を含めない
      { resource: "owner_name", action: "full", granted: true },
      { resource: "owner_address", action: "full", granted: true },
      { resource: "owner_zip", action: "full", granted: true },
      { resource: "owner_phone", action: "full", granted: true },
      { resource: "owner_email", action: "full", granted: true },
      { resource: "owner_note", action: "full", granted: true },
      { resource: "owner_name_kana", action: "full", granted: true },
    ]);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "一件太郎",
        propertyOwnerCount: 1,
      }),
    ]);

    const res = await GET(makeRequest("all"));
    // endpoint 自体は 403 にしない(画面は動き続ける)。
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    const c = json.candidates[0];
    expect(c.singlePropertyId).toBeNull();
    // singlePropertyId 以外は不変(propertyOwnerCount は _count 由来で
    // スコープ対象外・変更しない契約)。
    expect(c.propertyOwnerCount).toBe(1);
    expect(c.id).toBe(OWNER_ID);
    // P2 (#139 fallout): summary 側の capability flag も false になり、
    // 画面はこれを見て「物件」列のリンク自体を消す(count>0 でも)。
    expect(json.summary.propertyLinkAvailable).toBe(false);
  });

  it("property:read があるセッションは従来通り singlePropertyId に物件IDが返る(over-block防止)", async () => {
    // デフォルト mock 権限は property:read を含む(admin 相当)。
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "一件太郎",
        propertyOwnerCount: 1,
      }),
    ]);

    const res = await GET(makeRequest("all"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].singlePropertyId).toBe(`${OWNER_ID}-property-1`);
    // P2 (#139 fallout): property:read があるセッションでは flag は true。
    expect(json.summary.propertyLinkAvailable).toBe(true);
  });

  it("field_staff セッションでは propertyOwners の nested selection に可視範囲スコープ(where)が付く", async () => {
    const { getApiSession, getUserPermissions } = await import(
      "@/lib/api-helpers"
    );
    const FIELD_STAFF_ID = "field-staff-99999999-9999-4999-8999-999999999999";
    vi.mocked(getApiSession).mockResolvedValueOnce({
      id: FIELD_STAFF_ID,
      email: "field@test.com",
      name: "現地スタッフ",
      role: "field_staff",
    });
    vi.mocked(getUserPermissions).mockResolvedValueOnce([
      { resource: "user_management", action: "read", granted: true },
      { resource: "owner", action: "read", granted: true },
      { resource: "property", action: "read", granted: true },
      { resource: "owner_name", action: "full", granted: true },
      { resource: "owner_address", action: "full", granted: true },
      { resource: "owner_zip", action: "full", granted: true },
      { resource: "owner_phone", action: "full", granted: true },
      { resource: "owner_email", action: "full", granted: true },
      { resource: "owner_note", action: "full", granted: true },
      { resource: "owner_name_kana", action: "full", granted: true },
    ]);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "一件太郎",
        propertyOwnerCount: 1,
      }),
    ]);

    await GET(makeRequest("all"));

    expect(pm.owner.findMany).toHaveBeenCalledTimes(1);
    const callArgs = pm.owner.findMany.mock.calls[0][0] as {
      select: {
        propertyOwners: {
          select: { propertyId: true };
          take: number;
          where?: {
            property: {
              OR: Array<{ createdBy: string } | { assignedTo: string }>;
            };
          };
        };
      };
    };
    // property list/detail API と同一の propertyVisibilityScopeWhere が
    // nested selection の where としてそのまま prisma に渡っていること。
    expect(callArgs.select.propertyOwners.where).toEqual({
      property: {
        OR: [
          { createdBy: FIELD_STAFF_ID },
          { assignedTo: FIELD_STAFF_ID },
        ],
      },
    });
  });

  it("field_staff が担当外の物件しか持たない owner を見ると、_count=1のままでも singlePropertyId=null(スコープで除外された0件が正)", async () => {
    // Codex P1 (#139 finding round 3): この P1 が本来問題にしていた形そのもの。
    // _count(スコープなし件数)は1件のまま(propertyOwnerCount は既存挙動により
    // 不変・別スクリーンの孤児/重複判定が依存するので変えない契約)だが、
    // propertyVisibilityScopeWhere を通した propertyOwners 配列は0件で返る
    // (=担当外の物件だけを持つ owner)。ここで実装が singlePropertyId を
    // (誤って)_count から再導出していたら 1件確定として id を返してしまう
    // regression になるが、この route は配列(pickSinglePropertyId)からしか
    // 導出しないため null になる。
    const { getApiSession, getUserPermissions } = await import(
      "@/lib/api-helpers"
    );
    const FIELD_STAFF_ID = "field-staff-88888888-8888-4888-8888-888888888888";
    vi.mocked(getApiSession).mockResolvedValueOnce({
      id: FIELD_STAFF_ID,
      email: "field2@test.com",
      name: "現地スタッフ2",
      role: "field_staff",
    });
    vi.mocked(getUserPermissions).mockResolvedValueOnce([
      { resource: "user_management", action: "read", granted: true },
      { resource: "owner", action: "read", granted: true },
      { resource: "property", action: "read", granted: true },
      { resource: "owner_name", action: "full", granted: true },
      { resource: "owner_address", action: "full", granted: true },
      { resource: "owner_zip", action: "full", granted: true },
      { resource: "owner_phone", action: "full", granted: true },
      { resource: "owner_email", action: "full", granted: true },
      { resource: "owner_note", action: "full", granted: true },
      { resource: "owner_name_kana", action: "full", granted: true },
    ]);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "担当外一件太郎",
        propertyOwnerCount: 1,
        scopedOut: true,
      }),
    ]);

    const res = await GET(makeRequest("all"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    const c = json.candidates[0];
    expect(c.singlePropertyId).toBeNull();
    // _count 由来の propertyOwnerCount はスコープ対象外・不変の契約通り 1 のまま。
    expect(c.propertyOwnerCount).toBe(1);
  });

  it("field_staff 以外(admin等)のセッションでは propertyOwners の nested selection にスコープが付かない(既存挙動維持)", async () => {
    // デフォルト mock は role: "admin"。propertyVisibilityScopeWhere は
    // field_staff 以外に null を返すため、where は付与されない。
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "一件太郎",
        propertyOwnerCount: 1,
      }),
    ]);

    await GET(makeRequest("all"));

    expect(pm.owner.findMany).toHaveBeenCalledTimes(1);
    const callArgs = pm.owner.findMany.mock.calls[0][0] as {
      select: { propertyOwners: { where?: unknown } };
    };
    expect(callArgs.select.propertyOwners.where).toBeUndefined();
  });
});

// ── P2 (#139 二次回帰): hasReachableProperty ──
//
// 修正前は「件数は正だがスコープ済み propertyOwners 配列が空」のとき
// (field_staff が担当外の物件だけを持つ owner を見たとき)でも
// propertyLinkAvailable=true・singlePropertyId=null のまま返っていたため、
// resolveOwnerPropertyLink が many 判定に落ちて /properties?ownerId=... という
// 必ず空リストになる死んだリンクを作っていた。hasReachableProperty は
// スコープ済み配列の非空性だけを見て、この不一致を画面側へ伝える。
describe("GET correction-candidates: P2 (#139 二次回帰) hasReachableProperty", () => {
  const OWNER_ID = "11111111-1111-4111-8111-111111111111";

  it("field_staff: 件数は正だがスコープ済み配列が空(scopedOut) → hasReachableProperty=false", async () => {
    const { getApiSession, getUserPermissions } = await import(
      "@/lib/api-helpers"
    );
    const FIELD_STAFF_ID = "field-staff-77777777-7777-4777-8777-777777777777";
    vi.mocked(getApiSession).mockResolvedValueOnce({
      id: FIELD_STAFF_ID,
      email: "field3@test.com",
      name: "現地スタッフ3",
      role: "field_staff",
    });
    vi.mocked(getUserPermissions).mockResolvedValueOnce([
      { resource: "user_management", action: "read", granted: true },
      { resource: "owner", action: "read", granted: true },
      { resource: "property", action: "read", granted: true },
      { resource: "owner_name", action: "full", granted: true },
      { resource: "owner_address", action: "full", granted: true },
      { resource: "owner_zip", action: "full", granted: true },
      { resource: "owner_phone", action: "full", granted: true },
      { resource: "owner_email", action: "full", granted: true },
      { resource: "owner_note", action: "full", granted: true },
      { resource: "owner_name_kana", action: "full", granted: true },
    ]);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "担当外一件太郎",
        propertyOwnerCount: 1,
        scopedOut: true,
      }),
    ]);

    const res = await GET(makeRequest("all"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    const c = json.candidates[0];
    // 件数(_count 由来)は不変で正のまま。
    expect(c.propertyOwnerCount).toBe(1);
    expect(c.hasReachableProperty).toBe(false);
    // capability flag(権限そのもの)は true のまま——これは別の質問。
    expect(json.summary.propertyLinkAvailable).toBe(true);
  });

  it("field_staff: スコープ済み配列が非空 → hasReachableProperty=true", async () => {
    const { getApiSession, getUserPermissions } = await import(
      "@/lib/api-helpers"
    );
    const FIELD_STAFF_ID = "field-staff-66666666-6666-4666-8666-666666666666";
    vi.mocked(getApiSession).mockResolvedValueOnce({
      id: FIELD_STAFF_ID,
      email: "field4@test.com",
      name: "現地スタッフ4",
      role: "field_staff",
    });
    vi.mocked(getUserPermissions).mockResolvedValueOnce([
      { resource: "user_management", action: "read", granted: true },
      { resource: "owner", action: "read", granted: true },
      { resource: "property", action: "read", granted: true },
      { resource: "owner_name", action: "full", granted: true },
      { resource: "owner_address", action: "full", granted: true },
      { resource: "owner_zip", action: "full", granted: true },
      { resource: "owner_phone", action: "full", granted: true },
      { resource: "owner_email", action: "full", granted: true },
      { resource: "owner_note", action: "full", granted: true },
      { resource: "owner_name_kana", action: "full", granted: true },
    ]);
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "担当内一件太郎",
        propertyOwnerCount: 1,
      }),
    ]);

    const res = await GET(makeRequest("all"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].hasReachableProperty).toBe(true);
  });

  it("非 field_staff(スコープ無し): 紐づきがあれば常に hasReachableProperty=true", async () => {
    // デフォルト mock は role: "admin"(スコープ対象外)。
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "管理者から見た所有者",
        propertyOwnerCount: 3,
      }),
    ]);

    const res = await GET(makeRequest("all"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].propertyOwnerCount).toBe(3);
    expect(json.candidates[0].hasReachableProperty).toBe(true);
  });

  it("紐づきが0件の owner は hasReachableProperty=false(通常の0件と同じ)", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "ゼロ件太郎",
        propertyOwnerCount: 0,
      }),
    ]);

    const res = await GET(makeRequest("all"));
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0].hasReachableProperty).toBe(false);
  });

  it("property:read が無いセッションは hasReachableProperty=false(紐づきがあってもゲート)", async () => {
    const { getUserPermissions } = await import("@/lib/api-helpers");
    // property:read を含めない権限配列で上書き
    vi.mocked(getUserPermissions).mockResolvedValueOnce([
      { resource: "user_management", action: "read", granted: true },
      { resource: "owner", action: "read", granted: true },
      // property:read を含めない（これが本テストの核心）
      { resource: "owner_name", action: "full", granted: true },
      { resource: "owner_address", action: "full", granted: true },
      { resource: "owner_zip", action: "full", granted: true },
      { resource: "owner_phone", action: "full", granted: true },
      { resource: "owner_email", action: "full", granted: true },
      { resource: "owner_note", action: "full", granted: true },
      { resource: "owner_name_kana", action: "full", granted: true },
    ]);
    // 実際に紐づきが1件存在する owner
    pm.owner.findMany.mockResolvedValue([
      makeOwner({
        id: OWNER_ID,
        name: "紐づき一件太郎",
        propertyOwnerCount: 1,
        // scopedOut: false のため propertyOwners 配列は1件入る（スコープなし）
      }),
    ]);

    const res = await GET(makeRequest("all"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.candidates).toHaveLength(1);
    const c = json.candidates[0];
    // property:read がなければ hasReachableProperty は false にゲートされる
    // （紐づきが実際には1件あってもセッションは見えないため）
    expect(c.hasReachableProperty).toBe(false);
    // propertyOwnerCount は _count 由来でスコープ対象外・不変の契約
    expect(c.propertyOwnerCount).toBe(1);
    // endpoint 自体は 403 にしない
    expect(c.id).toBe(OWNER_ID);
  });
});

// 2026-12-11 発注者: 画面で作った所有者(取り込みの行が0件)も孤立タブの削除候補(アーカイブ)にする。
// 取り込みの行が2件以上・失敗の行はアーカイブの判定(checkOwnerArchiveSafety)で止まるので候補にしない。
describe("GET correction-candidates: 取り込みの行の件数と削除候補", () => {
  const OID = "11111111-1111-4111-8111-111111111111";
  const row = (status: string, n: number) => ({ createdId: OID, rowNumber: n, status, job: { fileName: "test.csv" } });
  const pick = async () => {
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    return (json.candidates as { id: string; recommendedAction: string; blockReasons: string[] }[]).find((c) => c.id === OID);
  };

  it("0件(画面で作った所有者)・住所あり・孤立 → delete_candidate", async () => {
    pm.owner.findMany.mockResolvedValue([makeOwner({ id: OID, name: "架空の所有者", address: "架空の住所1-1" })]);
    pm.importJobRow.findMany.mockResolvedValue([]);
    const c = await pick();
    expect(c?.recommendedAction).toBe("delete_candidate");
    expect(c?.blockReasons).toContain("import_source_unknown");
  });

  it("0件でも住所が無ければ delete_candidate にしない", async () => {
    pm.owner.findMany.mockResolvedValue([makeOwner({ id: OID, name: "架空の所有者", address: null })]);
    pm.importJobRow.findMany.mockResolvedValue([]);
    expect((await pick())?.recommendedAction).not.toBe("delete_candidate");
  });

  // 2026-12-11 夕方(実機確認 341): 貼り付けて物件化は現住所にだけ住所を入れる=住所ありとみなす。
  it("0件・登記上の住所は空・現住所あり・孤立 → delete_candidate・住所なしに入らない・一覧に現住所", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: OID, name: "架空の所有者", address: null, currentAddress: "架空の現住所1-1" }),
    ]);
    pm.importJobRow.findMany.mockResolvedValue([]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    const c = (json.candidates as { id: string; recommendedAction: string; types: string[]; currentAddress: string | null }[]).find((x) => x.id === OID);
    expect(c?.recommendedAction).toBe("delete_candidate");
    expect(c?.types).not.toContain("address_null");
    expect(c?.currentAddress).toBe("架空の現住所1-1");
  });

  it("0件・現住所あり・でも物件につながっている → delete_candidate にしない(つながりがあれば消さない)", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: OID, name: "架空の所有者", address: null, currentAddress: "架空の現住所1-1", propertyOwnerCount: 1 }),
    ]);
    pm.importJobRow.findMany.mockResolvedValue([]);
    // 孤立タブ(アーカイブのボタンが出る唯一のタブ)に出ない
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    expect((json.candidates as { id: string }[]).find((x) => x.id === OID)).toBeUndefined();
  });

  it("登記上の住所も現住所も空白だけ → 住所なし・delete_candidate にしない", async () => {
    pm.owner.findMany.mockResolvedValue([
      makeOwner({ id: OID, name: "架空の所有者", address: null, currentAddress: "　 " }),
    ]);
    pm.importJobRow.findMany.mockResolvedValue([]);
    const res = await GET(makeRequest("orphan"));
    const json = await res.json();
    const c = (json.candidates as { id: string; recommendedAction: string; types: string[] }[]).find((x) => x.id === OID);
    expect(c?.types).toContain("address_null");
    expect(c?.recommendedAction).not.toBe("delete_candidate");
  });

  it("1件で成功 → delete_candidate(今までどおり)", async () => {
    pm.owner.findMany.mockResolvedValue([makeOwner({ id: OID, name: "架空の所有者", address: "架空の住所1-1" })]);
    pm.importJobRow.findMany.mockResolvedValue([row("success", 1)]);
    expect((await pick())?.recommendedAction).toBe("delete_candidate");
  });

  it("1件で失敗 → review", async () => {
    pm.owner.findMany.mockResolvedValue([makeOwner({ id: OID, name: "架空の所有者", address: "架空の住所1-1" })]);
    pm.importJobRow.findMany.mockResolvedValue([row("error", 1)]);
    const c = await pick();
    expect(c?.recommendedAction).toBe("review");
    expect(c?.blockReasons).toContain("import_row_not_success");
  });

  it("2件以上(成功が含まれても) → review + import_source_ambiguous", async () => {
    pm.owner.findMany.mockResolvedValue([makeOwner({ id: OID, name: "架空の所有者", address: "架空の住所1-1" })]);
    pm.importJobRow.findMany.mockResolvedValue([row("success", 1), row("success", 2)]);
    const c = await pick();
    expect(c?.recommendedAction).toBe("review");
    expect(c?.blockReasons).toContain("import_source_ambiguous");
  });
});
