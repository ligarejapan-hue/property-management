/**
 * CSV の重複更新で導入ルートが一括査定以外になると、一括査定の会社も空になる(2026-11-30)。
 * 取り消し(rollback)では会社を**導入ルートと組で**戻す。
 */
import { describe, it, expect } from "vitest";
import {
  classifyUpdateFieldsForRestore,
  RESTORABLE_ROUTE_SITE_FIELD,
  ROLLBACK_WINDOW_UPPER_TOLERANCE_MS,
  type JobWindow,
} from "@/lib/import-rollback";

const T0 = new Date("2026-11-30T10:00:00.000Z").getTime();
const WINDOW: JobWindow = { startMs: T0, endMs: T0 + 60_000 + ROLLBACK_WINDOW_UPPER_TOLERANCE_MS, executedBy: "user-1" };
const ALLOWED = new Set(["introductionRoute", RESTORABLE_ROUTE_SITE_FIELD]);

const log = (fieldName: string, oldValue: string | null, at: number, source: "csv_import" | "manual" = "csv_import") => ({
  fieldName,
  oldValue,
  newValue: null,
  source,
  changedAt: new Date(at),
  changedBy: source === "csv_import" ? "user-1" : "user-2",
});

describe("取り消し: 一括査定の会社は導入ルートと組で戻す", () => {
  it("★導入ルートを戻せるなら、会社も前の値に戻す", () => {
    const d = classifyUpdateFieldsForRestore(
      [log("introductionRoute", "bulk_assessment", T0 + 1000), log(RESTORABLE_ROUTE_SITE_FIELD, "home4u", T0 + 1000)],
      WINDOW,
      ALLOWED,
    );
    expect(d.find((x) => x.fieldName === "introductionRoute")).toMatchObject({ status: "restorable", restoreValue: "bulk_assessment" });
    expect(d.find((x) => x.fieldName === RESTORABLE_ROUTE_SITE_FIELD)).toMatchObject({ status: "restorable", restoreValue: "home4u" });
  });

  it("★導入ルートを戻せない(取込のあとに人が変えた)なら、会社も戻さない", () => {
    const d = classifyUpdateFieldsForRestore(
      [
        log("introductionRoute", "bulk_assessment", T0 + 1000),
        log("introductionRoute", "web_inquiry", T0 + 2000, "manual"),
        log(RESTORABLE_ROUTE_SITE_FIELD, "home4u", T0 + 1000),
      ],
      WINDOW,
      ALLOWED,
    );
    expect(d.find((x) => x.fieldName === "introductionRoute")?.status).toBe("skip_subsequent_edit");
    expect(d.find((x) => x.fieldName === RESTORABLE_ROUTE_SITE_FIELD)).toMatchObject({ status: "skip_subsequent_edit", restoreValue: null });
  });

  it("★導入ルートの記録が無いのに会社だけ戻すことはしない", () => {
    const d = classifyUpdateFieldsForRestore([log(RESTORABLE_ROUTE_SITE_FIELD, "home4u", T0 + 1000)], WINDOW, ALLOWED);
    expect(d.find((x) => x.fieldName === RESTORABLE_ROUTE_SITE_FIELD)?.status).not.toBe("restorable");
  });
});
