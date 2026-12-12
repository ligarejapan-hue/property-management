import { describe, it, expect } from "vitest";
import {
  isVariantFrozen,
  lpVariantEditLockedReason,
  LP_VARIANT_OPTIONS_LOCKED_MESSAGE,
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
    expect(reason("2026-12-01T00:00:00.000Z", ["draft"], true)).toBe(LP_VARIANT_OPTIONS_LOCKED_MESSAGE);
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
