/**
 * 「謄本から所有者をまとめて反映」の受付。
 *
 * ⚠ここで守りたい事故:
 *  1. **権限の抜け**             → 管理者+取込+所有者の編集+氏名・住所の項目権限が必須
 *  2. **件数の取り違え**         → 既定100件・不正な件数は受け付けない・**物件単位**で数える
 *  3. **所有者がいる物件に入れる** → 対象は「所有者が空」かつ「所有者事項の謄本あり」
 *  4. **二重に走らせる**         → 助言ロック+終わっていないジョブの確認を1つのtxで
 *  5. **取込記録にPIIを残す**     → 行に残すのは物件IDと物件の住所だけ
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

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
  apiResponse: vi.fn((body: unknown, status = 200) =>
    Response.json(body as object, { status }),
  ),
  handleApiError: vi.fn((e: { status?: number; message?: string; code?: string }) =>
    Response.json(
      { error: { message: e?.message, code: e?.code } },
      { status: e?.status ?? 500 },
    ),
  ),
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/registry-pdf-bulk/worker", () => ({
  enqueueRegistryPdfBulkJob: vi.fn(),
  isRegistryPdfBulkWorkerBusy: vi.fn(() => false),
}));

/** トランザクションの中で使われるクライアント(受付の判定と作成は全部ここを通る)。 */
const tx = {
  $queryRaw: vi.fn(),
  importJob: { findFirst: vi.fn(), create: vi.fn() },
  importJobRow: { createMany: vi.fn() },
};

vi.mock("@/lib/prisma", () => ({
  default: {
    property: { count: vi.fn() },
    // ⚠受付の判定と作成は必ずトランザクションの中。素のクライアントで作らせない。
    importJob: { findFirst: vi.fn(), create: vi.fn() },
    importJobRow: { createMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import {
  enqueueRegistryPdfBulkJob,
  isRegistryPdfBulkWorkerBusy,
} from "@/lib/registry-pdf-bulk/worker";
import { GET, POST } from "@/app/api/import/registry-owner-apply/route";

const pm = prisma as unknown as {
  property: { count: Mock };
  importJob: { findFirst: Mock; create: Mock };
  importJobRow: { createMany: Mock };
  $transaction: Mock;
};

const ALL_PERMS = [
  { resource: "property", action: "read", granted: true },
  { resource: "registry_pdf", action: "preview", granted: true },
  { resource: "import", action: "write", granted: true },
  { resource: "owner", action: "write", granted: true },
  { resource: "owner_name", action: "edit", granted: true },
  { resource: "owner_address", action: "edit", granted: true },
];

const postRequest = (body?: unknown) =>
  new Request("http://localhost/x", {
    method: "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }) as never;

/** 物件単位の対象(生SQLの戻り)。 */
const targetRows = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `1111111${i}-1111-4111-8111-11111111111${i}`,
    address: `東京都渋谷区神宮前三丁目${i + 1}-1`,
  }));

/** 生SQLの呼び出し: 1回目=助言ロック / 2回目=対象の取り出し。 */
function setRawResults(options: { locked?: boolean; targets?: number } = {}) {
  const locked = options.locked ?? true;
  const targets = targetRows(options.targets ?? 2);
  tx.$queryRaw.mockReset();
  tx.$queryRaw
    .mockResolvedValueOnce([{ locked }])
    .mockResolvedValueOnce(targets);
}

/** 生SQLの文面(テンプレートの断片をつないだもの)。 */
const rawSql = (callIndex: number) =>
  ((tx.$queryRaw.mock.calls[callIndex] as unknown as [TemplateStringsArray])[0] ?? []).join("?");

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as unknown as Mock).mockResolvedValue({ id: "user-1", role: "admin" });
  (getUserPermissions as unknown as Mock).mockResolvedValue(ALL_PERMS);
  (isRegistryPdfBulkWorkerBusy as unknown as Mock).mockReturnValue(false);
  pm.property.count.mockResolvedValue(1821);
  pm.$transaction.mockImplementation(async (fn: (c: typeof tx) => unknown) => fn(tx));
  tx.importJob.findFirst.mockResolvedValue(null);
  tx.importJob.create.mockResolvedValue({ id: "job-1" });
  tx.importJobRow.createMany.mockResolvedValue({ count: 2 });
  setRawResults();
});

describe("GET（対象件数）", () => {
  it("対象の件数と既定の件数を返す", async () => {
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.targetCount).toBe(1821);
    expect(body.defaultLimit).toBe(100);
    expect(body.maxLimit).toBeGreaterThanOrEqual(1821);
    expect(body.busy).toBe(false);
  });

  it("⚠対象は「所有者が空」かつ「所有者事項か全部事項の謄本あり」だけ(種類が空の謄本は入れない)", async () => {
    await GET();
    const where = pm.property.count.mock.calls[0][0].where;
    expect(where.propertyOwners).toEqual({ none: {} });
    expect(where.attachments.some).toMatchObject({
      type: "registry",
      isDeleted: false,
      registryCertificateType: { in: ["owner", "all"] },
    });
  });

  it("管理者以外は 403", async () => {
    (getApiSession as unknown as Mock).mockResolvedValue({ id: "user-1", role: "office_staff" });
    const res = await GET();
    expect(res.status).toBe(403);
  });
});

describe("POST（実行）", () => {
  it("取込ジョブを作り、裏の処理に渡す", async () => {
    const res = await POST(postRequest({ limit: 2 }));
    const body = await res.json();
    expect(res.status).toBe(202);
    expect(body.jobId).toBe("job-1");
    expect(body.totalRows).toBe(2);
    expect(enqueueRegistryPdfBulkJob).toHaveBeenCalledWith("job-1");
  });

  it("⚠受付の判定と作成は1つのトランザクションの中で行う（素のクライアントで作らない）", async () => {
    await POST(postRequest({ limit: 2 }));
    expect(pm.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.importJob.create).toHaveBeenCalledTimes(1);
    expect(tx.importJobRow.createMany).toHaveBeenCalledTimes(1);
    expect(pm.importJob.create).not.toHaveBeenCalled();
    expect(pm.importJobRow.createMany).not.toHaveBeenCalled();
  });

  it("⚠同時に押されても1本だけ通す（助言ロックを取れなければ 409）", async () => {
    setRawResults({ locked: false });
    const res = await POST(postRequest({ limit: 2 }));
    expect(res.status).toBe(409);
    expect(tx.importJob.create).not.toHaveBeenCalled();
    expect(enqueueRegistryPdfBulkJob).not.toHaveBeenCalled();
    // ⚠ロックは取れるまで待たない(待つと画面が固まる)
    expect(rawSql(0)).toContain("pg_try_advisory_xact_lock");
  });

  it("⚠既存の「所有者事項PDF一括」に相乗りし、生ファイル名ではない固定の名前で残す", async () => {
    await POST(postRequest({ limit: 2 }));
    const data = tx.importJob.create.mock.calls[0][0].data;
    expect(data.jobType).toBe("registry_pdf_bulk");
    expect(data.fileName).toBe("謄本から所有者をまとめて反映");
    expect(data.executedBy).toBe("user-1");
    expect(data.totalRows).toBe(2);
  });

  it("⚠行に残すのは物件IDと物件の住所だけ（所有者の氏名・住所は残さない）", async () => {
    await POST(postRequest({ limit: 2 }));
    const rows = tx.importJobRow.createMany.mock.calls[0][0].data as Array<
      Record<string, unknown>
    >;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.jobId).toBe("job-1");
      expect(row.status).toBe("pending");
      const raw = row.rawData as Record<string, string>;
      expect(Object.keys(raw).sort()).toEqual(["__kind", "address", "propertyId"].sort());
    }
    expect(rows.map((r) => r.rowNumber)).toEqual([1, 2]);
  });

  it("⚠件数は物件単位で数える（同じ物件の謄本が複数あっても取りこぼさない）", async () => {
    await POST(postRequest({ limit: 100 }));
    const sql = rawSql(1);
    // 物件でまとめてから件数を絞る
    expect(sql).toContain("GROUP BY");
    expect(sql).toContain("LIMIT");
    // 謄本(添付)がいちばん古い順
    expect(sql).toContain("MIN(a.created_at)");
    expect(sql).toContain("ORDER BY");
    // 所有者が空 + 所有者事項の謄本あり
    expect(sql).toContain("property_owners");
    expect(sql).toContain("registry_certificate_type");
    expect(sql).toContain("is_deleted");
    // 件数はパラメータとして渡す(文字列に混ぜない)
    const params = (tx.$queryRaw.mock.calls[1] as unknown[]).slice(1);
    expect(params).toContain(100);
  });

  it("件数の指定が無ければ既定（100件）", async () => {
    await POST(postRequest({}));
    expect((tx.$queryRaw.mock.calls[1] as unknown[]).slice(1)).toContain(100);
  });

  it("本文が無くても既定で動く", async () => {
    const res = await POST(postRequest());
    expect(res.status).toBe(202);
    expect((tx.$queryRaw.mock.calls[1] as unknown[]).slice(1)).toContain(100);
  });

  /**
   * ⚠なぜ必要か(@codex 第7R P2): 読めない本文を「指定なし」と同じに扱うと、壊れた
   *   リクエストで既定の100件ぶんの書き込みが始まってしまう(取り消せない)。
   */
  it("⚠本文が読めない(壊れたJSON)ときは 400（既定の件数で始めない）", async () => {
    for (const bad of ['{"limit": 5', "not json", "[1,2]", "100", "null"]) {
      vi.clearAllMocks();
      (getApiSession as unknown as Mock).mockResolvedValue({ id: "user-1", role: "admin" });
      (getUserPermissions as unknown as Mock).mockResolvedValue(ALL_PERMS);
      pm.$transaction.mockImplementation(async (fn: (c: typeof tx) => unknown) => fn(tx));
      setRawResults();
      const res = await POST(
        new Request("http://localhost/x", { method: "POST", body: bad }) as never,
      );
      expect(res.status).toBe(400);
      expect(pm.$transaction).not.toHaveBeenCalled();
    }
  });

  /**
   * ⚠なぜ必要か(@codex 第7R P2): 読み取れず「要確認」になった物件は、所有者が空で謄本も
   *   残るので毎回また選ばれ、謄本の古い順で未着手の物件より先に並ぶ。読めない謄本が
   *   100件たまると、100件ずつの実行が前に進まなくなる。要確認になった物件は後ろに回す。
   */
  it("⚠前に「要確認」になった物件は、まだ手をつけていない物件より後ろに回す", async () => {
    await POST(postRequest({ limit: 100 }));
    const sql = rawSql(1);
    expect(sql).toContain("import_job_rows");
    expect(sql).toContain("needs_review");
    // ⚠「スキップ」「エラー確定」で状態が変わっても、残る印で見分ける(@codex 第8R)。
    //   試して失敗した行も同じ印で後ろに回す(@codex 第9R)
    expect(sql).toContain("jr.raw_data->>'attempted' = '1'");
    // 並べ替えの先頭キーが「要確認になったことがあるか」
    expect(sql).toMatch(/ORDER BY\s+\(r\.property_id IS NOT NULL\)\s+ASC,\s+MIN\(a\.created_at\)/);
    // ⚠この機能の行だけを見る(印と種別で絞る・定数はパラメータで渡す)
    const params = (tx.$queryRaw.mock.calls[1] as unknown[]).slice(1);
    expect(params).toContain("__kind");
    expect(params).toContain("registry_owner_apply");
    expect(params).toContain("registry_pdf_bulk");
  });

  it("⚠不正な件数は 400（黙って直さない）", async () => {
    for (const bad of [0, -5, 1.5, "100", 99999]) {
      vi.clearAllMocks();
      (getApiSession as unknown as Mock).mockResolvedValue({ id: "user-1", role: "admin" });
      (getUserPermissions as unknown as Mock).mockResolvedValue(ALL_PERMS);
      pm.$transaction.mockImplementation(async (fn: (c: typeof tx) => unknown) => fn(tx));
      setRawResults();
      const res = await POST(postRequest({ limit: bad }));
      expect(res.status).toBe(400);
      expect(pm.$transaction).not.toHaveBeenCalled();
    }
  });

  it("⚠管理者以外・権限が足りないときは 403（ジョブを作らない）", async () => {
    const cases: Array<[string, unknown]> = [
      ["office_staff", ALL_PERMS],
      // ⚠閲覧側(物件を見る・謄本を見る)も必須。1件ずつのボタンと同じ線にそろえる。
      ["admin", ALL_PERMS.filter((p) => p.resource !== "property")],
      ["admin", ALL_PERMS.filter((p) => p.resource !== "registry_pdf")],
      ["admin", ALL_PERMS.filter((p) => p.resource !== "import")],
      ["admin", ALL_PERMS.filter((p) => p.resource !== "owner")],
      ["admin", ALL_PERMS.filter((p) => p.resource !== "owner_name")],
      ["admin", ALL_PERMS.filter((p) => p.resource !== "owner_address")],
    ];
    for (const [role, perms] of cases) {
      vi.clearAllMocks();
      (getApiSession as unknown as Mock).mockResolvedValue({ id: "user-1", role });
      (getUserPermissions as unknown as Mock).mockResolvedValue(perms);
      pm.$transaction.mockImplementation(async (fn: (c: typeof tx) => unknown) => fn(tx));
      setRawResults();
      const res = await POST(postRequest({ limit: 2 }));
      expect(res.status).toBe(403);
      expect(pm.$transaction).not.toHaveBeenCalled();
      expect(enqueueRegistryPdfBulkJob).not.toHaveBeenCalled();
    }
  });

  it("⚠まだ終わっていない反映があるときは受け付けない（二重に走らせない）", async () => {
    tx.importJob.findFirst.mockResolvedValue({ id: "job-old" });
    const res = await POST(postRequest({ limit: 2 }));
    expect(res.status).toBe(409);
    expect(tx.importJob.create).not.toHaveBeenCalled();
  });

  it("⚠失敗したまま未処理の行が残るジョブも塞ぐ（再開ボタンで動きうる）", async () => {
    await POST(postRequest({ limit: 2 }));
    const where = tx.importJob.findFirst.mock.calls[0][0].where;
    // 印のある行を持つ「まとめて反映」のジョブだけを見る
    expect(where.jobType).toBe("registry_pdf_bulk");
    expect(where.rows.some.rawData).toMatchObject({ equals: "registry_owner_apply" });
    // 進行中 + 「失敗だが未処理の行が残っている」の2通りを塞ぐ
    expect(where.OR).toEqual([
      { status: { in: ["pending", "processing"] } },
      { status: "failed", rows: { some: { status: "pending" } } },
    ]);
  });

  it("⚠ほかの取込が処理中のときは受け付けない（同時に走らせない）", async () => {
    (isRegistryPdfBulkWorkerBusy as unknown as Mock).mockReturnValue(true);
    const res = await POST(postRequest({ limit: 2 }));
    expect(res.status).toBe(409);
    expect(pm.$transaction).not.toHaveBeenCalled();
  });

  it("対象が0件ならジョブを作らない", async () => {
    setRawResults({ targets: 0 });
    const res = await POST(postRequest({ limit: 2 }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.totalRows).toBe(0);
    expect(body.jobId).toBeNull();
    expect(tx.importJob.create).not.toHaveBeenCalled();
    expect(enqueueRegistryPdfBulkJob).not.toHaveBeenCalled();
  });

  it("⚠監査記録に氏名・住所を残さない（件数とジョブIDだけ）", async () => {
    await POST(postRequest({ limit: 2 }));
    expect(writeAuditLog).toHaveBeenCalledTimes(1);
    const call = (writeAuditLog as unknown as Mock).mock.calls[0][0];
    expect(call.userId).toBe("user-1");
    expect(call.targetTable).toBe("import_jobs");
    expect(call.targetId).toBe("job-1");
    expect(Object.keys(call.detail).sort()).toEqual(["jobId", "totalRows"].sort());
    expect(JSON.stringify(call)).not.toContain("神宮前");
  });
});
