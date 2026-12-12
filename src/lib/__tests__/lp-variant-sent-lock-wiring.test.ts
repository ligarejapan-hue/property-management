import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// 2026-12-12 @codex: 送付済みの宛先があるLP型にも「ラベルは変えられます」と出ていた。
// 画面は文体を変えないとき(ラベルだけ)も判定を呼び、サーバーは送付済みの理由を同じ文で返す。
const dir = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(dir, rel), "utf8").replace(/\r\n/g, "\n");

describe("LP型の編集を止める理由の配線", () => {
  it("画面: 判定は文体を変えたときだけに限らず呼び、文体を変えたかを渡す", () => {
    const src = read("../../components/sale-dm/lp-variant-manager.tsx");
    expect(src).toContain("const lockedReason = prev\n      ? lpVariantEditLockedReason({");
    expect(src).toMatch(/lpVariantEditLockedReason\(\{[\s\S]*?optionChanged,\n\s*\}\)/);
    expect(src).not.toContain("lpVariantOptionsLockedReason");
    // 理由は確認文より先
    expect(src.indexOf("setError(lockedReason)")).toBeLessThan(src.indexOf("window.confirm(\"文体の設定を変えると"));
  });

  it("サーバー: 送付済みの 409 は2か所とも共通の文を使う", () => {
    const src = read("../../app/api/properties/sale-dm/campaigns/[id]/lp-variants/[lpId]/route.ts");
    expect(src.match(/LP_VARIANT_SENT_LOCKED_MESSAGE,\n\s*"VARIANT_LOCKED"/g)?.length).toBe(2);
    expect(src).not.toContain("送付済みの宛先があるLP型は設定を変更できません");
  });
});
