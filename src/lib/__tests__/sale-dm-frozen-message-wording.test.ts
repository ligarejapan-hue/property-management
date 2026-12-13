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
      "この種類のご案内ページには確定・送付済みの宛先があるため、",
      "このLP型には確定・送付済みの宛先があるため、文章は変更できません。",
      "このLP型には確定・送付済みの宛先がありますが、",
      "この種類の手紙には確定・送付済みの宛先があるため、",
      "この型には確定・送付済みの宛先があるため、",
      "この型には確定・送付済みの宛先がありますが、",
      "このLP型には確定・送付済みの宛先があるため、写真と図は変更できません。",
    ]) {
      expect(all).toContain(s);
    }
  });
});
