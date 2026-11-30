/**
 * CSV取込ロールバックの行分類ロジック。
 * Prisma 非依存でテスト可能な純関数のみを置く。
 *
 * 重要: 依存は Prisma-free モジュールに限る。
 *  - ./import-row-display       (純関数)
 *  - ./property-field-constants (Prisma-free 定数)
 *  - ./import-dedupe            (純関数)
 * change-log.ts (Prisma を import) には直接依存しないこと。
 */

import { isUpdateMessage } from "./import-row-display";
import { PROPERTY_TRACKED_FIELDS } from "./property-field-constants";
import { UPDATABLE_PROPERTY_FIELDS } from "./import-dedupe";

export type RollbackCategory = "delete" | "restore" | "skip";

interface RowInput {
  id: string;
  rowNumber: number;
  // "pending"（registry_pdf_bulk 由来の「未処理」行）は rollback 対象の
  // property_csv ジョブでは発生しないが、Prisma の ImportRowStatus enum 全体を
  // 受け取れるよう union に含める（classifyRowsForRollback 側で明示的に skip 扱い）。
  status: "success" | "error" | "skipped" | "needs_review" | "pending";
  errorMessage: string | null;
  createdId: string | null;
}

export interface ClassifiedRow {
  rowId: string;
  rowNumber: number;
  createdId: string | null;
  category: RollbackCategory;
}

/**
 * - delete: success + 新規作成 (errorMessage が「更新」で始まらない) + createdId あり
 * - restore: success + 更新 (isUpdateMessage true) + createdId あり
 * - skip: 上記以外（needs_review / error / skipped / pending、または createdId なし）
 *   pending は「未処理」行（registry_pdf_bulk 由来）を表す。rollback 対応は
 *   property_csv ジョブのみで、現状 pending 行がこの関数に渡ることはないが、
 *   万一渡っても作成物が無い（createdId なし）ため自然に skip 分類され、かつ
 *   ここでも意図的に安全側（skip）へ倒すことを明示しておく。
 */
export function classifyRowsForRollback(rows: RowInput[]): ClassifiedRow[] {
  return rows.map((r) => {
    if (r.status === "success" && r.createdId) {
      return {
        rowId: r.id,
        rowNumber: r.rowNumber,
        createdId: r.createdId,
        category: isUpdateMessage(r.errorMessage) ? "restore" : "delete",
      };
    }
    // r.status が "pending"（未処理）を含む success 以外のケースはすべてここに
    // 到達し、skip 分類になる。
    return {
      rowId: r.id,
      rowNumber: r.rowNumber,
      createdId: r.createdId,
      category: "skip",
    };
  });
}

// ---------------------------------------------------------------------------
// Phase 2: property_csv 更新行の field 復元判定（純関数）
// ---------------------------------------------------------------------------

/** Phase 2 復元対象 = UPDATABLE_PROPERTY_FIELDS ∩ PROPERTY_TRACKED_FIELDS */
export const RESTORABLE_PROPERTY_FIELDS = UPDATABLE_PROPERTY_FIELDS.filter(
  (f) => (PROPERTY_TRACKED_FIELDS as readonly string[]).includes(f),
) as readonly string[];

/**
 * CSV の重複更新が区分の部屋を棟へつないだ分(2026-10-05)。取込は変更ログ(csv_import)に
 * 前の値を残すので、他の項目と同じ規則で戻せる。⚠2つは**組で**扱う(片方だけ戻せないときは
 * もう片方も戻さない=棟と物件名を食い違わせない)。
 */
export const RESTORABLE_BUILDING_LINK_FIELDS = ["buildingId", "buildingName"] as const;

/**
 * CSV の重複更新で導入ルートが一括査定以外になったとき、一括査定の会社も空にする(2026-11-30)。
 * ⚠会社は**導入ルートと組で**戻す(導入ルートを戻せないのに会社だけ戻すと、一括査定でない物件に
 *   会社が付く)。
 */
export const RESTORABLE_ROUTE_SITE_FIELD = "bulkAssessmentSite";

function isRestorableField(f: string): boolean {
  return (
    RESTORABLE_PROPERTY_FIELDS.includes(f) ||
    (RESTORABLE_BUILDING_LINK_FIELDS as readonly string[]).includes(f) ||
    f === RESTORABLE_ROUTE_SITE_FIELD
  );
}

type FieldType = "string" | "int" | "decimal";

/** 復元対象 field の Prisma 型マップ（型変換に利用）。schema.prisma 準拠。 */
export const RESTORABLE_PROPERTY_FIELD_TYPES: Record<string, FieldType> = {
  address: "string",
  postalCode: "string",
  lotNumber: "string",
  buildingNumber: "string",
  introductionRoute: "string",
  zoningDistrict: "string",
  note: "string",
  rosenkaValue: "int",
  gpsLat: "decimal",
  gpsLng: "decimal",
  floorNo: "int",
  exclusiveArea: "decimal",
  balconyArea: "decimal",
  layoutType: "string",
  orientation: "string",
  managementFee: "int",
  repairReserveFee: "int",
  ownershipShareNote: "string",
  buildingId: "string",
  buildingName: "string",
  bulkAssessmentSite: "string",
};

export type FieldRestoreStatus =
  | "restorable"
  | "skip_no_changelog"
  | "skip_not_restorable_field"
  | "skip_subsequent_edit"
  | "skip_ambiguous_changelog"
  | "skip_no_row_field_evidence"
  | "skip_type_conversion_failed";

export interface FieldRestoreDecision {
  fieldName: string;
  status: FieldRestoreStatus;
  /** 復元時に Prisma.update に渡す値（type 変換済み）。restorable のときのみ非 null */
  restoreValue: string | number | null;
  /** restorable === false のときの理由（UI / blockedDetails 用、PII を含まない） */
  reason?: string;
}

interface ChangeLogInput {
  fieldName: string;
  oldValue: string | null;
  newValue: string | null;
  source: "manual" | "api" | "csv_import" | "pdf_import" | "auto";
  changedAt: Date;
  /** 任意。指定があれば JobWindow.executedBy と一致するもののみ候補にする */
  changedBy?: string;
}

/**
 * rollback 対象 Job の「実行範囲」を表す時間窓 + 実行者。
 *
 * ChangeLog に importJobId がないため、Job 内で書かれた csv_import ChangeLog を
 * job.startedAt (or createdAt) 〜 job.completedAt + 小さな許容 で絞り込む。
 * executedBy が分かれば changedBy 一致でさらに絞り込み、別ジョブの混入を防ぐ。
 */
export interface JobWindow {
  /** 包含。通常 job.startedAt?.getTime() ?? job.createdAt.getTime() */
  startMs: number;
  /** 包含。通常 (job.completedAt ?? job.createdAt).getTime() + TOLERANCE_MS */
  endMs: number;
  /** changedBy 絞り込み（一致しない ChangeLog は候補から除外） */
  executedBy?: string;
}

/** ChangeLog の文字列値を Prisma に渡す型に変換。失敗時は throw。 */
function convertOldValueToFieldType(
  rawOldValue: string | null,
  type: FieldType,
): string | number | null {
  if (rawOldValue == null) return null;
  if (type === "string") return rawOldValue;
  if (type === "int") {
    const n = Number(rawOldValue);
    if (!Number.isFinite(n) || !Number.isInteger(n)) {
      throw new Error(`int parse failed: ${rawOldValue}`);
    }
    return n;
  }
  // decimal: Prisma は number でも文字列でも受け付けるが、Number に通る値かだけ検証
  const n = Number(rawOldValue);
  if (!Number.isFinite(n)) {
    throw new Error(`decimal parse failed: ${rawOldValue}`);
  }
  return rawOldValue;
}

/** rollback 実行範囲の upper 側に付ける小さな許容（completedAt 後の同 tick の書き込み吸収） */
export const ROLLBACK_WINDOW_UPPER_TOLERANCE_MS = 5000;

/**
 * 1 Property の更新行に対し、復元可能な field の集合を判定する。
 *
 * 復元可能条件（per field）:
 *  - field が RESTORABLE_PROPERTY_FIELDS に含まれる
 *  - **allowedFields に含まれる** (P1 round 4 追加: rollback 対象 Job の ImportJobRow が
 *    実際にその field を更新したという row-level evidence)
 *  - JobWindow 内 (startMs ≦ changedAt ≦ endMs) に source=csv_import の ChangeLog が **ちょうど 1 件** 存在する
 *    （複数あれば skip_ambiguous_changelog: ChangeLog に importJobId がないため、
 *     別ジョブの csv_import を確実に区別できず推測復元はしない）
 *  - その csv_import 以降に同 field の **任意 source の編集** がない
 *    （後続の csv_import / manual / api / pdf_import いずれも復元しない安全側ルール）
 *  - oldValue を Prisma 型に変換できる
 *
 * PII を返さないため、UI/AuditLog 側で「field 名」のみを利用する想定。
 *
 * @param changeLogs    対象 Property の ChangeLog（target_table=properties, target_id=propertyId）
 * @param window        rollback 対象 Job の実行時間窓と executedBy
 * @param allowedFields rollback 対象 Job の ImportJobRow から抽出した「この Job で
 *                      確実に更新した field」の集合。undefined の場合は evidence が
 *                      存在しないとみなし、対象 field をすべて skip_no_row_field_evidence
 *                      にする (Codex P1 round 4: 別 Job の csv_import ChangeLog が
 *                      time window 内に紛れ込んだ場合の誤 restore を防ぐ)。
 */
export function classifyUpdateFieldsForRestore(
  changeLogs: ChangeLogInput[],
  window: JobWindow,
  allowedFields?: ReadonlySet<string>,
): FieldRestoreDecision[] {
  const byField = new Map<string, ChangeLogInput[]>();
  for (const log of changeLogs) {
    const arr = byField.get(log.fieldName) ?? [];
    arr.push(log);
    byField.set(log.fieldName, arr);
  }
  // 時系列昇順に並べる（同時刻は配列順）
  for (const arr of byField.values()) {
    arr.sort((a, b) => a.changedAt.getTime() - b.changedAt.getTime());
  }

  const decisions: FieldRestoreDecision[] = [];
  for (const fieldName of byField.keys()) {
    const logs = byField.get(fieldName)!;

    if (!isRestorableField(fieldName)) {
      decisions.push({
        fieldName,
        status: "skip_not_restorable_field",
        restoreValue: null,
        reason: "復元対象外フィールド",
      });
      continue;
    }

    // P1 round 4: rollback 対象 Job の ImportJobRow が実際に更新した field か。
    // allowedFields に含まれない場合は別 Job 由来の ChangeLog の可能性があるため復元しない。
    // allowedFields が undefined の場合は「evidence 無し」とみなし全 field skip。
    if (!allowedFields || !allowedFields.has(fieldName)) {
      decisions.push({
        fieldName,
        status: "skip_no_row_field_evidence",
        restoreValue: null,
        reason:
          "rollback対象ジョブがこのフィールドを更新した証拠がありません (missing_row_field_evidence)",
      });
      continue;
    }

    // job window 内に source=csv_import の ChangeLog を抽出。
    // executedBy が指定されていれば changedBy 一致のみ採用。
    const candidates = logs.filter((l) => {
      if (l.source !== "csv_import") return false;
      const at = l.changedAt.getTime();
      if (at < window.startMs || at > window.endMs) return false;
      if (window.executedBy && l.changedBy && l.changedBy !== window.executedBy) {
        return false;
      }
      return true;
    });

    if (candidates.length === 0) {
      decisions.push({
        fieldName,
        status: "skip_no_changelog",
        restoreValue: null,
        reason: "このジョブが記録した変更ログが見つかりません",
      });
      continue;
    }
    if (candidates.length > 1) {
      // 同 propertyId / field で window 内に複数の csv_import 候補。
      // ChangeLog に importJobId が無いため、どれが当ジョブかを確定できない → 推測復元しない。
      decisions.push({
        fieldName,
        status: "skip_ambiguous_changelog",
        restoreValue: null,
        reason: "復元対象の変更ログが特定できないため復元しません",
      });
      continue;
    }

    const csvLog = candidates[0];

    // P1#1 修正: csv_import より後の任意 source の編集をすべて後続更新としてブロックする。
    // 別ジョブの csv_import で上書きされたケースを Job A の oldValue で戻してしまう事故を防ぐ。
    const subsequent = logs.find(
      (l) => l.changedAt.getTime() > csvLog.changedAt.getTime(),
    );
    if (subsequent) {
      decisions.push({
        fieldName,
        status: "skip_subsequent_edit",
        restoreValue: null,
        reason: "取込後に別の更新があるため復元しません",
      });
      continue;
    }

    const fieldType = RESTORABLE_PROPERTY_FIELD_TYPES[fieldName];
    try {
      const restoreValue = convertOldValueToFieldType(
        csvLog.oldValue,
        fieldType,
      );
      decisions.push({
        fieldName,
        status: "restorable",
        restoreValue,
      });
    } catch {
      decisions.push({
        fieldName,
        status: "skip_type_conversion_failed",
        restoreValue: null,
        reason: "値の型変換に失敗したため復元できません",
      });
    }
  }

  // 棟と物件名は組で戻す: 片方に記録があって戻せないなら、もう片方も同じ理由で戻さない。
  const linkDecisions = decisions.filter((d) =>
    (RESTORABLE_BUILDING_LINK_FIELDS as readonly string[]).includes(d.fieldName),
  );
  const blockedLink = linkDecisions.find((d) => d.status !== "restorable");
  if (blockedLink) {
    for (const d of linkDecisions) {
      if (d.status !== "restorable") continue;
      d.status = blockedLink.status;
      d.restoreValue = null;
      d.reason = blockedLink.reason;
    }
  }

  // 一括査定の会社は導入ルートと組で戻す(導入ルートを戻せないなら会社も戻さない)。
  const siteDecision = decisions.find((d) => d.fieldName === RESTORABLE_ROUTE_SITE_FIELD);
  if (siteDecision && siteDecision.status === "restorable") {
    const routeDecision = decisions.find((d) => d.fieldName === "introductionRoute");
    if (!routeDecision || routeDecision.status !== "restorable") {
      siteDecision.status = routeDecision?.status ?? "skip_not_restorable_field";
      siteDecision.restoreValue = null;
      siteDecision.reason = routeDecision?.reason ?? "導入ルートと組で戻す項目のため復元しません";
    }
  }

  return decisions;
}
