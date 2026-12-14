import { describe, it, expect } from "vitest";
import {
  isVariantFrozen,
  variantFrozenReason,
  lpVariantEditLockedReason,
  lpVariantOptionsLockedMessage,
  LP_VARIANT_OPTIONS_LOCKED_MESSAGE,
  LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE,
  LP_VARIANT_SENT_LOCKED_MESSAGE,
} from "../freeze";

// 型の凍結は**二重判定**（設計 §2.4 @codex R13→R22）:
//   列 template_frozen_at が立っている **OR** 配下に confirmed/sent の draft がある。
// 列は「割当で証拠(confirmed draft)が型から離れても残る」永続の根拠、
// 派生は「列がまだ立っていない窓（照合スクリプト完了前）」を塞ぐ即効の根拠。
// 互いの穴を補完するので、どちらか一方だけにしない。

describe("isVariantFrozen", () => {
  it("列が立っていれば凍結(配下に確定が無くても)", () => {
    expect(
      isVariantFrozen({ templateFrozenAt: new Date(), settledCount: 0 }),
    ).toBe(true);
  });

  it("配下に確定/送付済みがあれば凍結(列がまだ立っていなくても)", () => {
    expect(isVariantFrozen({ templateFrozenAt: null, settledCount: 1 })).toBe(
      true,
    );
  });

  it("どちらも無ければ未凍結", () => {
    expect(isVariantFrozen({ templateFrozenAt: null, settledCount: 0 })).toBe(
      false,
    );
  });

  it("両方あっても凍結", () => {
    expect(
      isVariantFrozen({ templateFrozenAt: new Date(), settledCount: 3 }),
    ).toBe(true);
  });
});

describe("variantFrozenReason(案内の文を選ぶための凍結の理由・2026-12-14 発注者)", () => {
  it("宛先が無く印だけ → marked", () => {
    expect(variantFrozenReason({ templateFrozenAt: new Date(), settledCount: 0 })).toBe("marked");
  });
  it("確定・送付済みの宛先がある → settled(印があっても settled を優先)", () => {
    expect(variantFrozenReason({ templateFrozenAt: null, settledCount: 1 })).toBe("settled");
    expect(variantFrozenReason({ templateFrozenAt: new Date(), settledCount: 2 })).toBe("settled");
  });
  it("止まらないとき → null(isVariantFrozen と必ず一致する)", () => {
    expect(variantFrozenReason({ templateFrozenAt: null, settledCount: 0 })).toBeNull();
    for (const t of [null, new Date()]) {
      for (const c of [0, 1, 3]) {
        expect(variantFrozenReason({ templateFrozenAt: t, settledCount: c }) != null).toBe(
          isVariantFrozen({ templateFrozenAt: t, settledCount: c }),
        );
      }
    }
  });
  it("文体の設定を変えられない文を理由で選ぶ", () => {
    expect(lpVariantOptionsLockedMessage("settled")).toBe(LP_VARIANT_OPTIONS_LOCKED_MESSAGE);
    expect(lpVariantOptionsLockedMessage("marked")).toBe(LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE);
    expect(LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE).toContain("一度確定したLP型は");
    expect(LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE).toContain("ラベルは変えられます");
    expect(LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE).not.toContain("宛先がある");
  });
});

describe("lpVariantEditLockedReason(LP型の編集を保存できない理由・2026-12-12 実機確認・@codex)", () => {
  const reason = (templateFrozenAt: string | null, recipientStatuses: string[], optionChanged: boolean) =>
    lpVariantEditLockedReason({ templateFrozenAt, recipientStatuses, optionChanged });

  it("確定だけの宛先があれば、文体の設定を変えるとき確認文の前に理由を返す(ラベルは変えられる文)", () => {
    expect(reason(null, ["confirmed", "draft"], true)).toBe(LP_VARIANT_OPTIONS_LOCKED_MESSAGE);
  });

  it("確定だけの宛先なら、ラベルだけの変更は止めない(サーバーも通す)", () => {
    expect(reason(null, ["confirmed", "draft"], false)).toBeNull();
    expect(reason("2026-12-01T00:00:00.000Z", ["confirmed"], false)).toBeNull();
  });

  it("送付済みの宛先があれば、文体の設定を変えるときは送付済みの理由を返す(「ラベルは変えられます」と言わない)", () => {
    expect(reason(null, ["sent"], true)).toBe(LP_VARIANT_SENT_LOCKED_MESSAGE);
    expect(reason("2026-12-01T00:00:00.000Z", ["confirmed", "sent"], true)).toBe(LP_VARIANT_SENT_LOCKED_MESSAGE);
  });

  it("送付済みの宛先があれば、ラベルだけの変更でも止める(サーバーは送付済みならラベルも 409)", () => {
    expect(reason(null, ["draft", "sent"], false)).toBe(LP_VARIANT_SENT_LOCKED_MESSAGE);
  });

  it("凍結の印があれば、今の宛先が未確定だけでも文体の設定の変更を止める(サーバーと同じ二重の判定)", () => {
    // 宛先は無く一度確定した印だけで止まる=「確定済みの宛先がある」とは言わない(2026-12-14 発注者)。
    expect(reason("2026-12-01T00:00:00.000Z", ["draft"], true)).toBe(LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE);
    expect(reason("2026-12-01T00:00:00.000Z", [], true)).toBe(LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE);
    // 印と確定の両方 → 今ある宛先のほうの文。
    expect(reason("2026-12-01T00:00:00.000Z", ["confirmed"], true)).toBe(LP_VARIANT_OPTIONS_LOCKED_MESSAGE);
  });

  it("未確定の宛先だけ・印なしなら止めない(今までどおり確認文を出す)", () => {
    expect(reason(null, ["draft", "draft"], true)).toBeNull();
    expect(reason(null, [], true)).toBeNull();
    expect(reason(null, [], false)).toBeNull();
  });

  it("文の中身: 確定済みの文はラベルを変えられると言い、送付済みの文はラベルも変えられないと言う", () => {
    expect(LP_VARIANT_OPTIONS_LOCKED_MESSAGE).toContain("確定済み");
    expect(LP_VARIANT_OPTIONS_LOCKED_MESSAGE).toContain("ラベルは変えられます");
    expect(LP_VARIANT_OPTIONS_LOCKED_MESSAGE).not.toContain("送付済み");
    expect(LP_VARIANT_SENT_LOCKED_MESSAGE).toContain("送付済み");
    expect(LP_VARIANT_SENT_LOCKED_MESSAGE).toContain("ラベルも含めて変えられません");
    expect(LP_VARIANT_SENT_LOCKED_MESSAGE).not.toContain("ラベルは変えられます");
  });
});
