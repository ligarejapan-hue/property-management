import { expect } from "vitest";
import type ExcelJS from "exceljs";

/** 書類の Excel のテスト用: A列のラベルで行を探す・数式を計算し直す(資金計画表・事業計画書で共通)。 */

export type FormulaValue = { formula: string; result: number };
export const isFormula = (v: unknown): v is FormulaValue => !!v && typeof v === "object" && "formula" in v;

/** A列のラベルで行を探す。 */
export function rowOf(ws: ExcelJS.Worksheet, label: string): number {
  let found = 0;
  ws.eachRow((row, n) => { if (!found && row.getCell(1).value === label) found = n; });
  if (!found) throw new Error(`行が無い: ${label}`);
  return found;
}

/**
 * テスト用の小さな数式の評価(Excel で計算し直したときと同じ値になるかを確かめる)。
 * 使う形は SUM(範囲)・ROUNDDOWN(x,0)・TRUNC(x,桁)・ROUND(x,桁)・PMT(r,n,pv)・IF・AND・MAX・MIN・比べる記号・四則・
 * セル参照(ほかのシートの 'シート名'!B1 も)だけ。
 */
export function evaluate(ws: ExcelJS.Worksheet, addr: string): number {
  const v = ws.getCell(addr).value;
  if (typeof v === "number") return v;
  if (v === null || v === undefined) return 0;
  if (!isFormula(v)) throw new Error(`数式でも数でもない: ${addr}`);
  const colNo = (s: string) => [...s].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
  const colName = (n: number): string => (n <= 0 ? "" : colName(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
  let expr = v.formula.replace(/SUM\(\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)\)/g, (_, c1: string, r1: string, c2: string, r2: string) => {
    const xs: number[] = [];
    for (let c = colNo(c1); c <= colNo(c2); c++) {
      for (let r = Number(r1); r <= Number(r2); r++) xs.push(evaluate(ws, `${colName(c)}${r}`));
    }
    return `(${xs.join("+")})`;
  });
  // ほかのシートのセル('シート名'!$B$1)。
  expr = expr.replace(/'([^']+)'!\$?([A-Z]+)\$?(\d+)/g, (_, sheet: string, col: string, r: string) => {
    const other = ws.workbook.getWorksheet(sheet);
    if (!other) throw new Error(`シートが無い: ${sheet}`);
    return `(${evaluate(other, `${col}${r}`)})`;
  });
  expr = expr.replace(/\$?([A-Z]+)\$?(\d+)/g, (_, col: string, r: string) => `(${evaluate(ws, `${col}${r}`)})`);
  return parseExpr(expr);
}

const FUNCS: Record<string, (...a: number[]) => number> = {
  ROUNDDOWN: (x) => Math.trunc(x),
  /** TRUNC(x, 桁): 0 に向けて桁の下を切り捨て。 */
  TRUNC: (x, d = 0) => Math.trunc(x * 10 ** d) / 10 ** d,
  ROUND: (x, d = 0) => Math.round(x * 10 ** d) / 10 ** d,
  PMT: (r, n, pv) => (r === 0 ? -pv / n : (-pv * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1)),
  IF: (c, a, b = 0) => (c !== 0 ? a : b),
  AND: (...xs) => (xs.every((x) => x !== 0) ? 1 : 0),
  MAX: (...xs) => Math.max(...xs),
  MIN: (...xs) => Math.min(...xs),
};

/** 比べる記号(=・<>・<・>・<=・>=)・四則・単項マイナス・かっこ・関数呼び出しだけの再帰下降。 */
function parseExpr(src: string): number {
  const toks = src.match(/\d+(?:\.\d+)?(?:e-?\d+)?|[A-Z]+|<>|<=|>=|[-+*/(),=<>]/g) ?? [];
  let i = 0;
  const peek = () => toks[i];
  const take = (t?: string) => {
    const x = toks[i++];
    if (t !== undefined && x !== t) throw new Error(`式が読めない: ${src}`);
    return x;
  };
  const primary = (): number => {
    const t = take();
    if (t === "-") return -primary();
    if (t === "(") { const v = compare(); take(")"); return v; }
    if (/^[A-Z]+$/.test(t)) {
      take("(");
      const args = [compare()];
      while (peek() === ",") { take(); args.push(compare()); }
      take(")");
      if (!FUNCS[t]) throw new Error(`知らない関数: ${t}`);
      return FUNCS[t](...args);
    }
    return Number(t);
  };
  const product = (): number => {
    let v = primary();
    while (peek() === "*" || peek() === "/") v = take() === "*" ? v * primary() : v / primary();
    return v;
  };
  const sum = (): number => {
    let v = product();
    while (peek() === "+" || peek() === "-") v = take() === "+" ? v + product() : v - product();
    return v;
  };
  const CMP: Record<string, (a: number, b: number) => boolean> = {
    "=": (a, b) => a === b, "<>": (a, b) => a !== b, "<": (a, b) => a < b, ">": (a, b) => a > b, "<=": (a, b) => a <= b, ">=": (a, b) => a >= b,
  };
  const compare = (): number => {
    let v = sum();
    while (Object.hasOwn(CMP, peek() ?? "")) { const op = take(); v = CMP[op](v, sum()) ? 1 : 0; }
    return v;
  };
  const v = compare();
  if (i !== toks.length) throw new Error(`式の残り: ${src}`);
  return v;
}

/** 数式が入っていて、入れた結果がサーバーの値と一致し、計算し直しても同じ値になる。 */
export function expectFormula(ws: ExcelJS.Worksheet, addr: string, expected: number, pattern: RegExp) {
  const v = ws.getCell(addr).value;
  expect(isFormula(v), addr).toBe(true);
  expect((v as FormulaValue).formula).toMatch(pattern);
  expect((v as FormulaValue).result).toBe(expected);
  expect(evaluate(ws, addr)).toBe(expected);
}

