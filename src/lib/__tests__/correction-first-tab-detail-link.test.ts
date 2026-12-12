/**
 * 所有者の直し(/admin/owners/correction)の最初のタブ(全て・孤立・住所なし・重複候補)の行から、
 * ほかのタブと同じく「所有者詳細を開く」で /admin/owners/[id] を開ける(2026-12-12 実機確認・リスト 116)。
 *
 * テスト環境に React DOM が無いため、source 文字列パターンで担保する(correction-duplicate-ui.test.ts と同じ)。
 */
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";

const src = fs
  .readFileSync(path.resolve(process.cwd(), "src/app/(dashboard)/admin/owners/correction/page.tsx"), "utf8")
  .replace(/\r\n/g, "\n");

describe("correction page: 最初のタブの行から所有者の詳細を開く", () => {
  it("候補の行(visibleCandidates)の操作の欄に /admin/owners/${c.id} へのリンクがある", () => {
    const start = src.indexOf("{visibleCandidates.map((c: OwnerCorrectionCandidate) => (");
    expect(start).toBeGreaterThan(0);
    const end = src.indexOf("</tr>", start);
    const row = src.slice(start, end);
    expect(row).toContain("href={`/admin/owners/${c.id}`}");
    expect(row).toContain("所有者詳細を開く");
  });
});
