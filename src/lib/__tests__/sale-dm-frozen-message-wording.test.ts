import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * 型(DM型・LP型)の凍結は「確定か送付済みの宛先がある(または一度確定した印がある)」で効く
 * (src/lib/sale-dm-letter/freeze.ts の isVariantFrozen)。確定だけでも止まるので、利用者に出す文で
 * 「送付実績のある」「送付の実績がある」とは言わない(2026-12-13 発注者決定=「確定・送付済みの宛先がある…」)。
 */
const ROOTS = ["src/app/api/properties/sale-dm", "src/components/sale-dm"];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "__tests__" ? [] : walk(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

/** コメント行(// と * で始まる行)は除く=利用者に出る文字列だけを見る。 */
function codeLines(src: string): string[] {
  return src.replace(/\r\n/g, "\n").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
}

describe("凍結の理由の文は「確定・送付済みの宛先がある…」にそろえる", () => {
  const files = ROOTS.flatMap((r) => walk(r));

  it("走査が空振りしていない", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it("「送付実績のある」「送付の実績があ」を利用者向けの文に使っていない", () => {
    const hits = files.flatMap((f) =>
      codeLines(readFileSync(f, "utf8"))
        .filter((l) => /送付実績のある|送付の実績があ/.test(l))
        .map((l) => `${f}: ${l.trim()}`),
    );
    expect(hits).toEqual([]);
  });

  it("12か所の新しい文がそろっている", () => {
    const all = files.map((f) => readFileSync(f, "utf8")).join("\n");
    for (const s of [
      "確定・送付済みの宛先があるLP型の写真や図は変更できません。",
      "確定・送付済みの宛先があるLP型の文章は変更できません。",
      "確定・送付済みの宛先がある型の文面の設定(",
      "確定・送付済みの宛先がある型は削除できません",
      "確定・送付済みの宛先がある型の文面は変更できません。",
      "確定・送付済みの宛先があるLP型は削除できません",
      "この種類のご案内ページには確定・送付済みの宛先があるため",
      "このLP型には確定・送付済みの宛先があるため、文章は変更できません。",
      "このLP型には確定・送付済みの宛先がありますが",
      "この種類の手紙には確定・送付済みの宛先があるため",
      "この型には確定・送付済みの宛先があるため、",
      "この型には確定・送付済みの宛先がありますが",
      "このLP型には確定・送付済みの宛先があるため",
    ]) {
      expect(all).toContain(s);
    }
  });

  // 宛先が無く一度確定した印だけで止まるときの文(2026-12-14 発注者:宛先0通なのに「宛先があるため」と出ていた)。
  it("一度確定した印だけで止まるときの文もそろっている(サーバー6か所・画面7か所)", () => {
    const all = files.map((f) => readFileSync(f, "utf8")).join("\n");
    for (const s of [
      // サーバー
      "一度確定したLP型の写真や図は変更できません。",
      "一度確定したLP型の文章は変更できません。",
      "一度確定したLP型は削除できません",
      "一度確定した型の文面の設定(",
      "一度確定した型は削除できません",
      "一度確定した型の文面は変更できません。",
      // 画面
      "この種類の手紙は一度確定したため",
      "一度確定した型のため、文面は変更できません。",
      "この型は一度確定していますが",
      "この種類のご案内ページは一度確定したため",
      "一度確定したLP型のため、文章は変更できません。",
      "このLP型は一度確定していますが",
      "一度確定したLP型のため",
      "(一度でも確定したLP型は削除できません)",
    ]) {
      expect(all).toContain(s);
    }
  });

  it("サーバーは今ある宛先の数で文を選び、画面は frozenReason で選ぶ", () => {
    const read = (f: string) => readFileSync(f, "utf8");
    const base = "src/app/api/properties/sale-dm/campaigns/[id]";
    for (const f of [
      `${base}/lp-variants/[lpId]/media/route.ts`,
      `${base}/lp-variants/[lpId]/template/route.ts`,
      `${base}/lp-variants/[lpId]/route.ts`,
      `${base}/variants/[variantId]/route.ts`,
      `${base}/variants/[variantId]/template/route.ts`,
    ]) {
      expect(read(f)).toMatch(/settledCount > 0\s*\?/);
    }
    for (const f of [
      `${base}/lp-variants/[lpId]/media/route.ts`,
      `${base}/lp-variants/[lpId]/prompt/route.ts`,
      `${base}/variants/[variantId]/prompt/route.ts`,
    ]) {
      expect(read(f)).toContain("frozenReason: variantFrozenReason(");
    }
    for (const f of [
      "src/components/sale-dm/variant-manager.tsx",
      "src/components/sale-dm/lp-variant-manager.tsx",
      "src/components/sale-dm/lp-media-panel.tsx",
    ]) {
      expect(read(f)).toContain('frozenReason === "marked"');
    }
  });
});
