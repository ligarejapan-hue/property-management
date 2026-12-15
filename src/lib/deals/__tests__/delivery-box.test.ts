import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { DEFAULT_DELIVERY_BOX, DELIVERY_BOX_LIMITS, deliveryBoxSchema, readDeliveryBox, withDeliveryBox } from "../delivery-box";
import { dealUpdateSchema } from "../schemas";
import { DEAL_TRACKED_FIELDS, toDealUpdateData } from "../change-values";

describe("宅配ボックス(取引の checklist_state.deliveryBox・2026-12-15 発注者)", () => {
  it("無い・壊れた値は初めの値(無)で読む", () => {
    expect(DEFAULT_DELIVERY_BOX).toEqual({ present: false, method: null });
    for (const s of [null, undefined, [], "x", {}, { deliveryBox: "有" }, { deliveryBox: { present: "yes" } }, { deliveryBox: { present: true, method: null, extra: 1 } }]) {
      expect(readDeliveryBox(s)).toEqual(DEFAULT_DELIVERY_BOX);
    }
    expect(readDeliveryBox({ deliveryBox: { present: true, method: "暗証番号 0000" } })).toEqual({ present: true, method: "暗証番号 0000" });
  });
  it("「無」なら解錠方法は残さない・空白だけは空にする", () => {
    expect(deliveryBoxSchema.parse({ present: false, method: "0000" })).toEqual({ present: false, method: null });
    expect(readDeliveryBox({ deliveryBox: { present: false, method: "0000" } })).toEqual({ present: false, method: null });
    expect(deliveryBoxSchema.parse({ present: true, method: "   " })).toEqual({ present: true, method: null });
  });
  it("解錠方法は200字まで", () => {
    expect(DELIVERY_BOX_LIMITS.method).toBe(200);
    expect(deliveryBoxSchema.safeParse({ present: true, method: "あ".repeat(200) }).success).toBe(true);
    expect(deliveryBoxSchema.safeParse({ present: true, method: "あ".repeat(201) }).success).toBe(false);
    expect(dealUpdateSchema.parse({ version: 1, deliveryBox: { present: true, method: "0000" } }).deliveryBox).toEqual({ present: true, method: "0000" });
  });
  it("checklist_state のほかの鍵(集合ポスト・鍵)は残して deliveryBox だけ差し替える", () => {
    const b = { present: true, method: "0000" };
    expect(withDeliveryBox({ mailbox: { status: "none" }, keys: [], deliveryBox: DEFAULT_DELIVERY_BOX }, b)).toEqual({ mailbox: { status: "none" }, keys: [], deliveryBox: b });
    expect(withDeliveryBox([1], b)).toEqual({ deliveryBox: b });
  });
  it("解錠方法の値は変更履歴に入らない(追跡する項目に無い・列の更新にならない)", () => {
    expect(DEAL_TRACKED_FIELDS).not.toContain("deliveryBox");
    expect(DEAL_TRACKED_FIELDS).not.toContain("checklistState");
    expect(toDealUpdateData({ deliveryBox: { present: true, method: "0000" } }, "brokerage")).toEqual({});
  });
  it("PATCH は checklist_state を差し替えでつなぎ、監査には項目名だけを残す", () => {
    const src = readFileSync("src/app/api/deals/[id]/route.ts", "utf8");
    expect(src).toContain("if (patch.deliveryBox !== undefined) next = withDeliveryBox(next, patch.deliveryBox)");
    expect(src).toContain("detail: { fields: Object.keys(patch).sort() }");
  });
});
