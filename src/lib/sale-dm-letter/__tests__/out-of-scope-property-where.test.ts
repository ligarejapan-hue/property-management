import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { outOfScopePropertyWhere } from "../out-of-scope";

/**
 * field_staff の「担当外」の物件(@codex #830 P1)。
 * `NOT (created_by = me OR assigned_to = me)` は assigned_to が NULL だと SQL で NULL になり、
 * 未割当の物件が担当外から漏れる。条件を分けて NULL を明示する。
 */

/** SQL の3値(TRUE/FALSE/NULL)で where を評価する小さな写し。この関数が組む形だけを扱う。 */
type Tri = boolean | null;
type Row = { createdBy: string; assignedTo: string | null };
const eqTri = (a: string | null, b: string): Tri => (a === null ? null : a === b);
const notTri = (v: Tri): Tri => (v === null ? null : !v);
const orTri = (vs: Tri[]): Tri => (vs.includes(true) ? true : vs.includes(null) ? null : false);
const andTri = (vs: Tri[]): Tri => (vs.includes(false) ? false : vs.includes(null) ? null : true);

function evalField(row: Row, key: "createdBy" | "assignedTo", cond: unknown): Tri {
  const v = row[key];
  if (cond === null) return v === null; // IS NULL
  if (typeof cond === "string") return eqTri(v, cond);
  const c = cond as { not?: string };
  if (typeof c.not === "string") return notTri(eqTri(v, c.not)); // Prisma の { not: x } は `<> x`
  throw new Error("想定していない条件");
}
function evalWhere(row: Row, where: Record<string, unknown>): Tri {
  const parts: Tri[] = [];
  for (const [k, v] of Object.entries(where)) {
    if (k === "OR") parts.push(orTri((v as Record<string, unknown>[]).map((w) => evalWhere(row, w))));
    else if (k === "NOT") parts.push(notTri(evalWhere(row, v as Record<string, unknown>)));
    else parts.push(evalField(row, k as "createdBy" | "assignedTo", v));
  }
  return andTri(parts);
}
/** WHERE は TRUE の行だけを返す(NULL は返さない)。 */
const matches = (row: Row, where: Record<string, unknown>) => evalWhere(row, where) === true;

describe("担当外の物件の条件(field_staff)", () => {
  const where = outOfScopePropertyWhere("me") as Record<string, unknown>;

  it("作った人でも担当でもない物件は担当外", () => {
    expect(matches({ createdBy: "other", assignedTo: "other2" }, where)).toBe(true);
  });
  it("担当が空(未割当)で、作った人がほかの人の物件も担当外(@codex #830 P1)", () => {
    expect(matches({ createdBy: "other", assignedTo: null }, where)).toBe(true);
  });
  it("自分が作った物件・自分が担当の物件は担当外ではない", () => {
    expect(matches({ createdBy: "me", assignedTo: null }, where)).toBe(false);
    expect(matches({ createdBy: "me", assignedTo: "other" }, where)).toBe(false);
    expect(matches({ createdBy: "other", assignedTo: "me" }, where)).toBe(false);
  });
  it("前の書き方 NOT(OR) は、担当が空の物件を取りこぼしていた(この写しで再現できる)", () => {
    const old = { NOT: { OR: [{ createdBy: "me" }, { assignedTo: "me" }] } };
    expect(matches({ createdBy: "other", assignedTo: null }, old)).toBe(false);
  });
});

describe("担当外の判定は共通の関数を使う(同じ穴を作らない)", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      if (n === "generated" || n === "node_modules") return [];
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(n) && !p.includes("__tests__") ? [p] : [];
    });
  it("src に NOT(createdBy OR assignedTo) の書き方が残っていない", () => {
    const hits = walk(join(process.cwd(), "src")).filter((p) =>
      /NOT:\s*\{\s*OR:\s*\[\s*\{\s*createdBy:[^}]*\}\s*,\s*\{\s*assignedTo:/.test(readFileSync(p, "utf8")),
    );
    expect(hits).toEqual([]);
  });
});
