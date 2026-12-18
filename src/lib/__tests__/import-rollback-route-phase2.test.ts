/**
 * Phase 2: rollback route source-assertion テスト
 *
 * route 全体の prisma を mock する integration は既存 Phase 1 でも採用していない。
 * Phase 2 の方針確認は route ソースの構造を assert することで担保する。
 *
 * - AuditLog detail に old/new/current 値を入れない
 * - AuditLog detail は propertyId・fieldNames まで
 * - property_csv 以外は restore も実行しない（Phase 1 のガードを維持）
 * - 二重実行防止は維持（tx 内で status 再確認）
 * - recordChanges を api source で呼ぶ（rollback 実行者の API 操作扱い）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import * as fs from "fs";
import * as path from "path";

const routeSrc = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "src/app/api/import/jobs/[jobId]/rollback/route.ts",
  ),
  "utf8",
);

describe("rollback route Phase 2 — source-assertion", () => {
  it("AuditLog detail に old/new/current の値そのものを入れない", () => {
    // detail: {...} のブロックを取り出して厳格に検査
    const detailMatch = routeSrc.match(
      /writeAuditLog\(\{[\s\S]*?detail:\s*\{([\s\S]*?)\n\s*\},/,
    );
    expect(detailMatch).not.toBeNull();
    const detailBody = detailMatch![1];
    expect(detailBody).not.toMatch(/\boldValue\b/);
    expect(detailBody).not.toMatch(/\bnewValue\b/);
    expect(detailBody).not.toMatch(/\bcurrentValue\b/);
    expect(detailBody).not.toMatch(/\boldValues\b/);
    expect(detailBody).not.toMatch(/\bnewValues\b/);
    expect(detailBody).not.toMatch(/restoreValue/);
  });

  it("AuditLog detail に restoredFields (propertyId, fieldNames) を含める", () => {
    const detailMatch = routeSrc.match(
      /writeAuditLog\(\{[\s\S]*?detail:\s*\{([\s\S]*?)\n\s*\},/,
    );
    const detailBody = detailMatch![1];
    expect(detailBody).toMatch(/restoredFields/);
    expect(detailBody).toMatch(/fieldNames/);
    expect(detailBody).toMatch(/propertyId/);
    expect(detailBody).toMatch(/restoredPropertyCount/);
    expect(detailBody).toMatch(/restoredFieldCount/);
  });

  it("property_csv 以外は Phase 2 restore も走らない（既存 jobType ガードを維持）", () => {
    // 「jobType !== "property_csv"」の early-return ガードが存在し、
    // ガード後に restore 処理が始まる構造を確認する。
    expect(routeSrc).toMatch(/job\.jobType\s*!==\s*"property_csv"/);
    const guardIdx = routeSrc.search(/job\.jobType\s*!==\s*"property_csv"/);
    const restoreIdx = routeSrc.search(/restorePlans/);
    expect(guardIdx).toBeGreaterThan(0);
    expect(restoreIdx).toBeGreaterThan(guardIdx);
  });

  it("二重実行防止: tx 内で fresh.status !== 'completed' を確認している", () => {
    expect(routeSrc).toMatch(
      /tx\.importJob\.findUnique[\s\S]*?fresh[\s\S]*?status\s*!==\s*"completed"/,
    );
  });

  it("Phase 1 の delete 経路が維持されている（tx.property.delete）", () => {
    expect(routeSrc).toMatch(/tx\.property\.delete\(\{\s*where:\s*\{\s*id:/);
  });

  it("復元自体の ChangeLog は source=api で記録（rollback API 操作扱い）", () => {
    // recordChanges 呼び出し全体を取り出して source の値が "api" になっていることを検証
    const recordMatch = routeSrc.match(/recordChanges\(\{[\s\S]*?\}\);/);
    expect(recordMatch).not.toBeNull();
    expect(recordMatch![0]).toMatch(/source:\s*"api"/);
  });

  it("classifyUpdateFieldsForRestore (Phase 2 純関数) を利用している", () => {
    expect(routeSrc).toMatch(/classifyUpdateFieldsForRestore/);
  });

  it("dryRun レスポンスに restoreDetails と restorableFieldCount を含める", () => {
    // dryRun 時の response 構築 (executed: false) を取り出して検査
    const dryRunResponseMatch = routeSrc.match(
      /if\s*\(dryRun\)\s*\{[\s\S]*?return apiResponse\(\{([\s\S]*?)\n\s*\}\);/,
    );
    expect(dryRunResponseMatch).not.toBeNull();
    const body = dryRunResponseMatch![1];
    expect(body).toMatch(/restoreDetails/);
    expect(body).toMatch(/restorableFieldCount/);
    expect(body).toMatch(/restorable:/);
  });

  // ---- Codex P1#2: JobWindow 形式 (job 開始〜完了 + 小許容) ----
  it("Codex P1#2: JobWindow を構築 (startMs/endMs/executedBy) して helper に渡す", () => {
    expect(routeSrc).toMatch(/JobWindow/);
    expect(routeSrc).toMatch(/startMs\s*:/);
    expect(routeSrc).toMatch(/endMs\s*:/);
    expect(routeSrc).toMatch(/executedBy\s*:/);
    // startMs は job.startedAt または createdAt から取る
    expect(routeSrc).toMatch(/job\.startedAt[\s\S]{0,80}job\.createdAt/);
    expect(routeSrc).toMatch(/ROLLBACK_WINDOW_UPPER_TOLERANCE_MS/);
    // classifyUpdateFieldsForRestore は window 形式で呼ばれる (3rd 引数 allowedFields 追加後も jobWindow を含む)
    expect(routeSrc).toMatch(
      /classifyUpdateFieldsForRestore\([\s\S]{0,200}jobWindow/,
    );
  });

  it("Codex P1#2: completedAt ±5s を ChangeLog の絞り込みに使っていない", () => {
    // 旧実装の hint: 関数引数として completedAtMs を渡す呼び出しは無いはず
    expect(routeSrc).not.toMatch(
      /classifyUpdateFieldsForRestore\([\s\S]{0,200}completedAtMs\s*[,)]/,
    );
  });

  it("Codex P1#2: ChangeLog 取得で changedBy を select に含める (executedBy 絞り込み用)", () => {
    const findManyMatch = routeSrc.match(
      /prisma\.changeLog\.findMany\(\{[\s\S]*?select:\s*\{([\s\S]*?)\n\s*\},/,
    );
    expect(findManyMatch).not.toBeNull();
    expect(findManyMatch![1]).toMatch(/changedBy/);
  });

  // ---- Codex round 2 P1: Property.updatedAt post-import guard for restore ----
  it("Codex P1: restore 側にも prop.updatedAt > completedAt+TOLERANCE のガードがある (post_import_update_detected)", () => {
    expect(routeSrc).toMatch(/post_import_update_detected/);
    // ガードは action:"restore" の blockedDetails として記録される
    const guardBlock = routeSrc.match(
      /prop\.updatedAt\.getTime\(\)\s*>\s*completedAtMs\s*\+\s*TOLERANCE_MS[\s\S]{0,400}action:\s*"restore"/,
    );
    expect(guardBlock).not.toBeNull();
  });

  it("Codex P1: post-import guard の reason に値そのもの (PII) を含めない", () => {
    const reasonMatch = routeSrc.match(
      /post_import_update_detected[\s\S]{0,200}/,
    );
    expect(reasonMatch).not.toBeNull();
    expect(reasonMatch![0]).not.toMatch(/oldValue/);
    expect(reasonMatch![0]).not.toMatch(/newValue/);
    expect(reasonMatch![0]).not.toMatch(/currentValue/);
  });

  // ---- Codex round 2 P2: propertyId 単位への集約 + 重複排除 ----
  it("Codex P2: restoreRows を propertyId 単位に集約してから判定する", () => {
    // Map<propertyId, ClassifiedRow[]> 形式の集約コードが存在する
    expect(routeSrc).toMatch(/rowsByProperty\s*=\s*new Map<string,\s*ClassifiedRow\[\]>/);
    // 集約ループは for...of で propertyId をキーに回す
    expect(routeSrc).toMatch(
      /for\s*\(\s*const\s*\[\s*propertyId\s*,\s*rowsForProp\s*\]\s*of\s+rowsByProperty\s*\)/,
    );
  });

  it("Codex P2: RestorePlan は row ではなく rowNumbers を保持する", () => {
    expect(routeSrc).toMatch(
      /interface\s+RestorePlan\s*\{[\s\S]{0,200}rowNumbers:\s*number\[\]/,
    );
    // 旧形 (row: ClassifiedRow) を残していない
    expect(routeSrc).not.toMatch(
      /interface\s+RestorePlan\s*\{[\s\S]{0,200}row:\s*ClassifiedRow/,
    );
  });

  it("Codex P2: restoreDetails にも rowNumbers が含まれる", () => {
    expect(routeSrc).toMatch(
      /interface\s+RestoreFieldDetail\s*\{[\s\S]{0,300}rowNumbers:\s*number\[\]/,
    );
    // restoreDetails の map で rowNumbers を渡している
    expect(routeSrc).toMatch(
      /restoreDetails[\s\S]{0,300}rowNumbers:\s*p\.rowNumbers/,
    );
  });

  it("Codex P2: AuditLog detail の restoredFields に rowNumbers が入り、PII 値は無い", () => {
    const detailMatch = routeSrc.match(
      /writeAuditLog\(\{[\s\S]*?detail:\s*\{([\s\S]*?)\n\s*\},/,
    );
    expect(detailMatch).not.toBeNull();
    const detailBody = detailMatch![1];
    expect(detailBody).toMatch(/restoredFields/);
    expect(detailBody).toMatch(/rowNumbers/);
    expect(detailBody).not.toMatch(/\boldValue\b/);
    expect(detailBody).not.toMatch(/\bnewValue\b/);
    expect(detailBody).not.toMatch(/restoreValue/);
  });

  it("Codex P2: execute は propertyId 単位で property.update(Many) を呼ぶ (row 単位ではない)", () => {
    // P1 round 5 で update → updateMany に変わったので、どちらの呼び出しでも
    // plan.propertyId を使っていることを許容する。
    const restoreUpdateBlock = routeSrc.match(
      /for\s*\(\s*const\s+plan\s+of\s+restorePlans\s*\)[\s\S]*?await\s+tx\.importJob\.update/,
    );
    expect(restoreUpdateBlock).not.toBeNull();
    // restore loop 内に plan.propertyId を where.id に使う update / updateMany がある
    expect(restoreUpdateBlock![0]).toMatch(
      /tx\.property\.(update|updateMany)\(\{\s*where:\s*\{[\s\S]{0,200}id:\s*plan\.propertyId/,
    );
    // 集約前の row.createdId をそのまま restore update に渡していない
    // (delete 側は row.createdId を使うため、restoreData 文脈に限定して検査)
    expect(restoreUpdateBlock![0]).not.toMatch(
      /tx\.property\.(update|updateMany)\(\{\s*where:\s*\{\s*id:\s*row\./,
    );
  });

  // ---- Codex round 3 P2: execute summary を実適用件数ベースにする ----
  it("Codex P2 (round 3): execute response の summary.restorable は restoredPropertyCount を使う", () => {
    // 2 つの apiResponse がある。後者が execute 用 (executed: true)。
    // executed: true を含む方の summary.restorable が事前計画の restorePlans.length を
    // 使っていないことを確認する。
    const responses = routeSrc.match(/apiResponse\(\{[\s\S]*?\}\);/g);
    expect(responses).not.toBeNull();
    const executedResponse = responses!.find((r) => /executed:\s*true/.test(r));
    expect(executedResponse).toBeDefined();
    expect(executedResponse!).toMatch(/restorable:\s*restoredPropertyCount/);
    expect(executedResponse!).toMatch(
      /restorableFieldCount:\s*restoredFieldCount/,
    );
    // 実適用ベースなので、事前計画の restorePlans.length / restorableFieldCount を
    // executed: true ブロックで使っていない
    expect(executedResponse!).not.toMatch(/restorable:\s*restorePlans\.length/);
  });

  it("Codex P2 (round 3): dryRun response の summary は事前計画ベース (restorePlans.length)", () => {
    // ineligible (baseSummary) 系の早期 return も executed: false なので、
    // 事前計画 summary を持つ dryRun response は「restorable: restorePlans.length」を
    // 含む方を特定する。
    const responses = routeSrc.match(/apiResponse\(\{[\s\S]*?\}\);/g);
    expect(responses).not.toBeNull();
    const dryRunPrePlanned = responses!.find(
      (r) =>
        /executed:\s*false/.test(r) &&
        /restorable:\s*restorePlans\.length/.test(r),
    );
    expect(dryRunPrePlanned).toBeDefined();
    // 同じ block 内に事前計画用の restorableFieldCount 変数も使われる
    expect(dryRunPrePlanned!).toMatch(/restorableFieldCount,/);
  });

  it("Codex P2 (round 3): execute 内で currentValues null の plan は blockedDetails に property_missing_at_execute で追加される", () => {
    // if (!currentValues) ブロック直後に blockedDetails.push があり、
    // reason に property_missing_at_execute が含まれる
    expect(routeSrc).toMatch(
      /if\s*\(!currentValues\)\s*\{[\s\S]{0,400}blockedDetails\.push\(\{[\s\S]{0,200}property_missing_at_execute/,
    );
    // 旧実装の `if (!currentValues) continue;` 単独形が残っていない
    expect(routeSrc).not.toMatch(/if\s*\(!currentValues\)\s*continue\s*;/);
  });

  it("Codex P2 (round 3): execute response の restoreDetails は restoreRecordPayloads ベース (実適用)", () => {
    // restoreDetailsApplied は restoreRecordPayloads.map で構築される
    expect(routeSrc).toMatch(/restoreDetailsApplied[\s\S]{0,200}restoreRecordPayloads\.map/);
    // executed: true の response 内で restoreDetails: restoreDetailsApplied
    const responses = routeSrc.match(/apiResponse\(\{[\s\S]*?\}\);/g);
    const executedResponse = responses!.find((r) => /executed:\s*true/.test(r));
    expect(executedResponse!).toMatch(/restoreDetails:\s*restoreDetailsApplied/);
  });

  it("Codex P2 (round 3): property_missing_at_execute の reason に PII 値が含まれない", () => {
    const reasonMatch = routeSrc.match(
      /property_missing_at_execute[\s\S]{0,200}/,
    );
    expect(reasonMatch).not.toBeNull();
    expect(reasonMatch![0]).not.toMatch(/\boldValue\b/);
    expect(reasonMatch![0]).not.toMatch(/\bnewValue\b/);
    expect(reasonMatch![0]).not.toMatch(/currentValue/);
    expect(reasonMatch![0]).not.toMatch(/restoreValue/);
  });

  it("Codex P2 (round 3): AuditLog の restoredPropertyCount / restoredFieldCount は実適用カウント変数を使う", () => {
    const detailMatch = routeSrc.match(
      /writeAuditLog\(\{[\s\S]*?detail:\s*\{([\s\S]*?)\n\s*\},/,
    );
    expect(detailMatch).not.toBeNull();
    const detailBody = detailMatch![1];
    // restoredPropertyCount, restoredFieldCount を変数として参照（事前計画ベースの
    // restorePlans.length / restorableFieldCount を直接使っていない）
    expect(detailBody).toMatch(/restoredPropertyCount/);
    expect(detailBody).toMatch(/restoredFieldCount/);
    expect(detailBody).not.toMatch(/restorePlans\.length/);
    expect(detailBody).not.toMatch(/\brestorableFieldCount\b/);
  });

  // ---- Codex round 4 P1: row-level field evidence (allowedFields) ----
  it("Codex P1 (round 4): import-row-display の extractUpdatedFields を import している", () => {
    expect(routeSrc).toMatch(
      /import\s*\{\s*extractUpdatedFields\s*\}\s*from\s+("|')@\/lib\/import-row-display\1/,
    );
  });

  it("Codex P1 (round 4): job.rows を rowId Map に索引化している", () => {
    expect(routeSrc).toMatch(/rowById\s*=\s*new Map\(job\.rows\.map/);
  });

  it("Codex P1 (round 4): rowsForProp から extractUpdatedFields で allowedFieldsForProp を Set に union している", () => {
    expect(routeSrc).toMatch(
      /allowedFieldsForProp\s*=\s*new Set<string>\(\)/,
    );
    // 各 row の errorMessage から fields を抽出して add している
    expect(routeSrc).toMatch(
      /extractUpdatedFields\(\s*fullRow\.errorMessage\s*\)[\s\S]{0,200}allowedFieldsForProp\.add/,
    );
  });

  it("Codex P1 (round 4): allowedFieldsForProp が空なら property 全体を block (missing_row_field_evidence)", () => {
    expect(routeSrc).toMatch(
      /allowedFieldsForProp\.size\s*===\s*0[\s\S]{0,400}missing_row_field_evidence/,
    );
    // そのブロックは action:"restore" の blockedDetails に行く
    const evidenceBlock = routeSrc.match(
      /allowedFieldsForProp\.size\s*===\s*0[\s\S]{0,400}action:\s*"restore"/,
    );
    expect(evidenceBlock).not.toBeNull();
  });

  it("Codex P1 (round 4): classifyUpdateFieldsForRestore に allowedFieldsForProp を渡す", () => {
    expect(routeSrc).toMatch(
      /classifyUpdateFieldsForRestore\([\s\S]{0,200}jobWindow,\s*allowedFieldsForProp/,
    );
  });

  it("Codex P1 (round 4): missing_row_field_evidence の reason に PII 値が含まれない", () => {
    const reasonMatch = routeSrc.match(
      /missing_row_field_evidence[\s\S]{0,200}/,
    );
    expect(reasonMatch).not.toBeNull();
    expect(reasonMatch![0]).not.toMatch(/\boldValue\b/);
    expect(reasonMatch![0]).not.toMatch(/\bnewValue\b/);
    expect(reasonMatch![0]).not.toMatch(/currentValue/);
    expect(reasonMatch![0]).not.toMatch(/restoreValue/);
  });

  // ---- Codex round 5 P1: tx 内 stale guard (updateMany + updatedAt where) ----
  it("Codex P1 (round 5): RestorePlan に expectedUpdatedAt: Date が含まれる", () => {
    expect(routeSrc).toMatch(
      /interface\s+RestorePlan\s*\{[\s\S]{0,1000}expectedUpdatedAt:\s*Date/,
    );
    // restorePlans.push で prop.updatedAt を expectedUpdatedAt に渡している
    expect(routeSrc).toMatch(
      /restorePlans\.push\(\{[\s\S]{0,400}expectedUpdatedAt:\s*prop\.updatedAt/,
    );
  });

  it("Codex P1 (round 5): tx 内では tx.property.update ではなく tx.property.updateMany を使う", () => {
    // restorePlans loop 内の更新は updateMany
    const restoreBlock = routeSrc.match(
      /for\s*\(\s*const\s+plan\s+of\s+restorePlans\s*\)[\s\S]*?await\s+tx\.importJob\.update/,
    );
    expect(restoreBlock).not.toBeNull();
    expect(restoreBlock![0]).toMatch(
      /tx\.property\.updateMany\(\{\s*where:\s*\{[\s\S]{0,200}updatedAt:\s*plan\.expectedUpdatedAt/,
    );
    // 旧 unconditional update は restore loop 内に残っていない
    expect(restoreBlock![0]).not.toMatch(
      /tx\.property\.update\(\{\s*where:\s*\{\s*id:\s*plan\.propertyId\s*\}\s*,\s*data:/,
    );
  });

  it("Codex P1 (round 5): updateMany.count === 0 で stale 検出し property_stale_at_execute で skip する", () => {
    expect(routeSrc).toMatch(/property_stale_at_execute/);
    // stale check の構造: const ... = updateMany(...); if (count === 0) { blockedDetails.push }
    expect(routeSrc).toMatch(
      /tx\.property\.updateMany[\s\S]{0,400}\.count\s*===\s*0[\s\S]{0,300}property_stale_at_execute/,
    );
  });

  it("Codex P1 (round 5): property_stale_at_execute の reason に PII 値を含めない", () => {
    const reasonMatch = routeSrc.match(
      /property_stale_at_execute[\s\S]{0,200}/,
    );
    expect(reasonMatch).not.toBeNull();
    expect(reasonMatch![0]).not.toMatch(/\boldValue\b/);
    expect(reasonMatch![0]).not.toMatch(/\bnewValue\b/);
    expect(reasonMatch![0]).not.toMatch(/currentValue/);
    expect(reasonMatch![0]).not.toMatch(/restoreValue/);
  });

  it("Codex P1 (round 5): stale 検出 → continue (restoredPropertyCount/restoredFieldCount に計上しない)", () => {
    // property_stale_at_execute push 直後に continue があり、restoredPropertyCount++ までいかない
    const staleBlockToCounter = routeSrc.match(
      /property_stale_at_execute[\s\S]{0,300}continue;[\s\S]{0,200}restoredPropertyCount\+\+/,
    );
    expect(staleBlockToCounter).not.toBeNull();
  });
});

// ---- 査定申込がある物件は削除側で blocked(has_dm_inquiries)・他の行は続行 ----
// dm_inquiries.draft_id は RESTRICT(申込の個人情報は消さない)。消そうとすると P2003 で tx 全体が落ち、
// 無関係な行のロールバックまで巻き添えになるため、事前分類でも tx 内でも blocked に振り分ける。
const rb = vi.hoisted(() => {
  const tx = {
    importJob: { findUnique: vi.fn(), update: vi.fn() },
    dmInquiry: { count: vi.fn() },
    dmRecipientDraft: { findMany: vi.fn() },
    propertyRoomFile: { findMany: vi.fn(async () => []) },
    propertyRoom: { findMany: vi.fn() },
    agentInquiry: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
    property: { delete: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  };
  return {
    tx,
    jobFindUnique: vi.fn(),
    propertyFindMany: vi.fn(),
    lockPropertyRow: vi.fn(),
    order: [] as string[],
  };
});

vi.mock("next/server", () => ({ NextRequest: Request }));
vi.mock("@/lib/prisma", () => ({
  default: {
    importJob: { findUnique: rb.jobFindUnique },
    property: { findMany: rb.propertyFindMany },
    changeLog: { findMany: vi.fn().mockResolvedValue([]) },
    auditLog: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(rb.tx)),
  },
}));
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
    getApiSession: vi.fn().mockResolvedValue({ id: "user-1", email: "a@a", name: "A", role: "admin" }),
    getUserPermissions: vi.fn().mockResolvedValue([]),
    handleApiError: vi.fn((error: unknown) => {
      if (error instanceof MockApiError) {
        return Response.json({ error: { message: error.message, code: error.code } }, { status: error.status });
      }
      return Response.json({ error: { message: "Server error", code: "INTERNAL_ERROR" } }, { status: 500 });
    }),
    apiResponse: vi.fn((data: unknown, status = 200) => Response.json(data, { status })),
  };
});
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/change-log", () => ({ recordChanges: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ hasPermission: vi.fn(() => true) }));
vi.mock("@/lib/import-job-guard", () => ({ assertImportJobMutable: vi.fn() }));
vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRow: rb.lockPropertyRow }));

import { POST as rollbackPOST } from "@/app/api/import/jobs/[jobId]/rollback/route";

describe("rollback: 査定申込がある物件は削除しない(has_dm_inquiries)", () => {
  const completedAt = new Date("2026-09-01T00:00:00Z");
  const zeroCounts = {
    photos: 0, attachments: 0, propertyOwners: 0, comments: 0, nextActions: 0, dmLogs: 0,
    investigationLogs: 0, dmRecipientDrafts: 0, agentInquiries: 0, rooms: 0,
  };
  const row = (n: number, createdId: string) => ({
    id: `r${n}`, rowNumber: n, status: "success", createdId, errorMessage: null,
  });
  const call = (dryRun: boolean) =>
    rollbackPOST(
      new Request("http://localhost/api/import/jobs/j1/rollback", {
        method: "POST",
        body: JSON.stringify({ dryRun }),
      }) as never,
      { params: Promise.resolve({ jobId: "j1" }) },
    );

  beforeEach(() => {
    vi.clearAllMocks();
    rb.order.length = 0;
    rb.jobFindUnique.mockResolvedValue({
      id: "j1", jobType: "property_csv", status: "completed", executedBy: "user-1",
      createdAt: completedAt, startedAt: completedAt, completedAt,
      rows: [row(1, "p-inq"), row(2, "p-ok"), row(3, "p-late")],
    });
    rb.propertyFindMany.mockResolvedValue([
      { id: "p-inq", updatedAt: completedAt, _count: { ...zeroCounts, dmRecipientDrafts: 1 } },
      { id: "p-ok", updatedAt: completedAt, _count: zeroCounts },
      { id: "p-late", updatedAt: completedAt, _count: zeroCounts },
    ]);
    rb.tx.importJob.findUnique.mockResolvedValue({ status: "completed" });
    rb.lockPropertyRow.mockImplementation(async (_tx: unknown, id: string) => {
      rb.order.push(`lock:${id}`);
    });
    rb.tx.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      rb.order.push(`lock:${JSON.stringify(values[0])}`);
      return [];
    });
    // p-late は事前分類の後(実行直前)に申込が入ったケース
    rb.tx.dmRecipientDraft.findMany.mockImplementation(async () => {
      rb.order.push("inquiries");
      return [{ propertyId: "p-late" }];
    });
    rb.tx.property.delete.mockImplementation(async ({ where }: { where: { id: string } }) => {
      rb.order.push(`delete:${where.id}`);
    });
    rb.tx.agentInquiry.findMany.mockResolvedValue([]);
    rb.tx.propertyRoom.findMany.mockResolvedValue([]);
  });

  const AGENT_REASON = "業者からの反響があるため削除できません (has_agent_inquiries)";
  it("事前分類: 業者からの反響がある物件も blocked(has_agent_inquiries・@codex #454 R8)", async () => {
    rb.propertyFindMany.mockResolvedValue([
      { id: "p-inq", updatedAt: completedAt, _count: zeroCounts },
      { id: "p-ok", updatedAt: completedAt, _count: { ...zeroCounts, agentInquiries: 1 } },
      { id: "p-late", updatedAt: completedAt, _count: zeroCounts },
    ]);
    const json = await (await call(true)).json();
    expect(json.blockedDetails).toEqual([{ rowNumber: 2, action: "delete", reason: AGENT_REASON }]);
    expect(rb.propertyFindMany.mock.calls[0][0].select._count.select.agentInquiries).toBe(true);
  });
  it("実行: tx 内で反響が付いた物件も消さず blocked・他の行は続行・鍵の後始末も実削除分だけ", async () => {
    rb.propertyFindMany.mockResolvedValue([
      { id: "p-inq", updatedAt: completedAt, _count: zeroCounts },
      { id: "p-ok", updatedAt: completedAt, _count: zeroCounts },
      { id: "p-late", updatedAt: completedAt, _count: zeroCounts },
    ]);
    rb.tx.dmRecipientDraft.findMany.mockResolvedValue([]);
    rb.tx.agentInquiry.findMany.mockResolvedValue([{ propertyId: "p-inq" }]);
    const json = await (await call(false)).json();
    expect(rb.tx.agentInquiry.findMany).toHaveBeenCalledWith({
      where: { propertyId: { in: ["p-inq", "p-ok", "p-late"] } },
      select: { propertyId: true },
      distinct: ["propertyId"],
    });
    expect(rb.tx.property.delete.mock.calls.map((c) => c[0].where.id).sort()).toEqual(["p-late", "p-ok"]);
    expect(json.blockedDetails).toEqual([{ rowNumber: 1, action: "delete", reason: AGENT_REASON }]);
    expect(rb.tx.$queryRaw.mock.calls[1][2]).toEqual(["p-ok", "p-late"]);
  });

  it("事前分類: 取込のあとに部屋(間取り・3D)が足された物件は消さない(@codex #852 P1)", async () => {
    rb.propertyFindMany.mockResolvedValue([
      { id: "p-inq", updatedAt: completedAt, _count: { ...zeroCounts, rooms: 1 } },
      { id: "p-ok", updatedAt: completedAt, _count: zeroCounts },
      { id: "p-late", updatedAt: completedAt, _count: zeroCounts },
    ]);
    const json = await (await call(true)).json();
    expect(json.blockedDetails).toEqual([
      { rowNumber: 1, action: "delete", reason: "子データ(写真/添付/所有者/部屋など)があるため削除できません" },
    ]);
    expect(rb.propertyFindMany.mock.calls[0][0].select._count.select.rooms).toBe(true);
  });

  it("実行: 事前分類のあとに部屋が足された物件も、行ロックの後に拾って消さない(@codex #852 P1)", async () => {
    rb.propertyFindMany.mockResolvedValue([
      { id: "p-inq", updatedAt: completedAt, _count: zeroCounts },
      { id: "p-ok", updatedAt: completedAt, _count: zeroCounts },
      { id: "p-late", updatedAt: completedAt, _count: zeroCounts },
    ]);
    rb.tx.dmRecipientDraft.findMany.mockResolvedValue([]);
    rb.tx.agentInquiry.findMany.mockResolvedValue([]);
    rb.tx.propertyRoom.findMany.mockResolvedValue([{ propertyId: "p-inq" }]);
    const json = await (await call(false)).json();
    expect(rb.tx.propertyRoom.findMany).toHaveBeenCalledWith({
      where: { propertyId: { in: ["p-inq", "p-ok", "p-late"] } },
      select: { propertyId: true },
      distinct: ["propertyId"],
    });
    expect(rb.tx.property.delete.mock.calls.map((c) => c[0].where.id).sort()).toEqual(["p-late", "p-ok"]);
    expect(json.blockedDetails).toEqual([
      { rowNumber: 1, action: "delete", reason: "取込のあとに部屋(間取り・3D)が足されたため削除できません (has_rooms)" },
    ]);
  });

  it("事前分類: 申込のある物件は blocked(has_dm_inquiries)で、申込の有無は宛先の件数(申込あり)で数える", async () => {
    const res = await call(true);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.summary.deletable).toBe(2);
    expect(json.blockedDetails).toEqual([
      { rowNumber: 1, action: "delete", reason: "査定申込があるため削除できません (has_dm_inquiries)" },
    ]);
    const select = rb.propertyFindMany.mock.calls[0][0].select;
    expect(select._count.select.dmRecipientDrafts).toEqual({ where: { inquiries: { some: {} } } });
  });

  it("実行: 申込のある物件は消さず blocked に載せ、他の行は削除を続ける(tx 内は 一括ロック→一括照会→削除)", async () => {
    const res = await call(false);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(rb.tx.property.delete).toHaveBeenCalledTimes(1);
    expect(rb.tx.property.delete).toHaveBeenCalledWith({ where: { id: "p-ok" } });
    expect(json.deletedCount).toBe(1);
    expect(json.summary.deletable).toBe(1);
    expect(json.blockedDetails).toEqual([
      { rowNumber: 1, action: "delete", reason: "査定申込があるため削除できません (has_dm_inquiries)" },
      { rowNumber: 3, action: "delete", reason: "査定申込があるため削除できません (has_dm_inquiries)" },
    ]);
    // 行ごとの往復をしない(対話 tx の既定 5 秒で大きなロールバックが落ちるため): ロック1文 →
    // 一括照会 → 削除。⚠2026-09-21 edit-lock 合流: 削除の直前に「鍵の後始末」
    // (deleteEditLocksFor)が増え、これも一括 DELETE 文を1本 tx.$queryRaw に投げる
    // (行ごとには回らない)。よって $queryRaw の呼び出しは合計2回になった:
    //   1回目 = 物件の一括行ロック(lockPropertiesForUpdate, FOR UPDATE)
    //   2回目 = 鍵の一括後始末(deleteEditLocksFor, DELETE FROM edit_locks)
    // どちらも対象件数に関わらず1文でまとまっている、という main の意図(行ごとの
    // 往復をしない)は変わらない。
    //
    // ⚠2026-09-21 外部レビュー(@codex P2)対応: 鍵の後始末は「申込の照会の後」に
    // 移し、対象も「事前分類の deleteIds 全件」ではなく「実際に削除する id
    // (= p-late を除いた p-ok だけ)」に絞った。申込の照会より前に全件の鍵を
    // 消すと、tx の中で新たに申込が付いて生き残る p-late からも鍵を消してしまい、
    // 物件は残ったまま編集中の人だけ鍵を失う事故になるため。
    expect(rb.tx.$queryRaw).toHaveBeenCalledTimes(2);
    const lockSql = (rb.tx.$queryRaw.mock.calls[0][0] as TemplateStringsArray).join("?");
    expect(lockSql).toMatch(/FROM properties WHERE id = ANY\(\?::uuid\[\]\) ORDER BY id FOR UPDATE/);
    expect(rb.tx.$queryRaw.mock.calls[0][1]).toEqual(["p-late", "p-ok"]);
    const editLockDeleteSql = (rb.tx.$queryRaw.mock.calls[1][0] as TemplateStringsArray).join("?");
    expect(editLockDeleteSql).toMatch(/DELETE FROM "edit_locks"/);
    // ⚠核心: 鍵の後始末は実際に削除する p-ok だけを対象にする。生き残る p-late の
    // 鍵は対象に含まれない。
    expect(rb.tx.$queryRaw.mock.calls[1][1]).toEqual(["property"]);
    expect(rb.tx.$queryRaw.mock.calls[1][2]).toEqual(["p-ok"]);
    expect(rb.tx.dmRecipientDraft.findMany).toHaveBeenCalledTimes(1);
    expect(rb.tx.dmRecipientDraft.findMany).toHaveBeenCalledWith({
      where: { propertyId: { in: ["p-ok", "p-late"] }, inquiries: { some: {} } },
      select: { propertyId: true },
    });
    expect(rb.tx.dmInquiry.count).not.toHaveBeenCalled();
    expect(rb.lockPropertyRow).not.toHaveBeenCalled();
    // 行ロック → 申込の一括照会 → 鍵の後始末(実削除対象のみ・2本目の $queryRaw)→ 削除。
    expect(rb.order).toEqual([
      'lock:["p-late","p-ok"]',
      "inquiries",
      'lock:["property"]',
      "delete:p-ok",
    ]);
    expect(rb.tx.importJob.update).toHaveBeenCalledWith({ where: { id: "j1" }, data: { status: "rolled_back" } });
  });

  it("実行: 削除候補が0件なら ロックも申込の照会もしない", async () => {
    rb.propertyFindMany.mockResolvedValue([
      { id: "p-inq", updatedAt: completedAt, _count: { ...zeroCounts, dmRecipientDrafts: 1 } },
    ]);
    rb.jobFindUnique.mockResolvedValue({
      id: "j1", jobType: "property_csv", status: "completed", executedBy: "user-1",
      createdAt: completedAt, startedAt: completedAt, completedAt,
      rows: [row(1, "p-inq")],
    });
    const res = await call(false);
    expect(res.status).toBe(200);
    expect(rb.tx.$queryRaw).not.toHaveBeenCalled();
    expect(rb.tx.dmRecipientDraft.findMany).not.toHaveBeenCalled();
    expect(rb.tx.property.delete).not.toHaveBeenCalled();
  });
});
