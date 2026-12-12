import { describe, it, expect } from "vitest";
import { isVariantFrozen, lpVariantOptionsLockedReason, LP_VARIANT_OPTIONS_LOCKED_MESSAGE } from "../freeze";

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

describe("lpVariantOptionsLockedReason(LP型の文体を変えられない理由・2026-12-12 実機確認)", () => {
  it("確定だけの宛先があれば、確認文の前に理由を返す", () => {
    expect(
      lpVariantOptionsLockedReason({ templateFrozenAt: null, recipientStatuses: ["confirmed", "draft"] }),
    ).toBe(LP_VARIANT_OPTIONS_LOCKED_MESSAGE);
  });

  it("送付済みの宛先があっても理由を返す", () => {
    expect(lpVariantOptionsLockedReason({ templateFrozenAt: null, recipientStatuses: ["sent"] })).toBe(
      LP_VARIANT_OPTIONS_LOCKED_MESSAGE,
    );
  });

  it("凍結の印があれば、今の宛先が未確定だけでも理由を返す(サーバーと同じ二重の判定)", () => {
    expect(
      lpVariantOptionsLockedReason({ templateFrozenAt: "2026-12-01T00:00:00.000Z", recipientStatuses: ["draft"] }),
    ).toBe(LP_VARIANT_OPTIONS_LOCKED_MESSAGE);
  });

  it("未確定の宛先だけ・印なしなら止めない(今までどおり確認文を出す)", () => {
    expect(lpVariantOptionsLockedReason({ templateFrozenAt: null, recipientStatuses: ["draft", "draft"] })).toBeNull();
    expect(lpVariantOptionsLockedReason({ templateFrozenAt: null, recipientStatuses: [] })).toBeNull();
  });

  it("理由の文は「確定」も止める側に数えることが分かる", () => {
    expect(LP_VARIANT_OPTIONS_LOCKED_MESSAGE).toContain("確定");
  });
});
