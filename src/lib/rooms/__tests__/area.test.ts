import { describe, expect, it } from "vitest";
import {
  areaStringFromCents,
  centsFromAreaString,
  centsFromDecimal,
  centsFromTotalAreaString,
  displayArea,
  extractAreaCandidates,
  parseAreaInput,
  sumAreaCents,
  tatamiFromCents,
} from "../area";

describe("帖数 = 面積 ÷ 1.62 を小数第1位で切り捨て(2026-12-18 発注者)", () => {
  it.each([
    [2295, "14.1"], // 発注者の例: 22.95㎡ → 14.1帖
    [1620, "10.0"], // ちょうど割り切れる(小数のずれで 9.9 にしない)
    [1619, "9.9"],
    [162, "1.0"],
    [1, "0.0"],
    [999_999, "6172.8"],
    [1248, "7.7"],
    [2649, "16.3"],
  ])("%i (0.01㎡) → %s帖", (cents, tatami) => {
    expect(tatamiFromCents(cents)).toBe(tatami);
  });
});

describe("面積の文字と数", () => {
  it("小数第2位まで・範囲の外は読まない", () => {
    expect(centsFromAreaString("22.95")).toBe(2295);
    expect(centsFromAreaString("22.9")).toBe(2290);
    expect(centsFromAreaString("22")).toBe(2200);
    expect(centsFromAreaString("22.955")).toBeNull();
    expect(centsFromAreaString("0")).toBeNull();
    expect(centsFromAreaString("10000")).toBeNull();
    expect(centsFromAreaString("-1")).toBeNull();
    expect(centsFromAreaString(null)).toBeNull();
  });
  it("表示", () => {
    expect(areaStringFromCents(2290)).toBe("22.90");
    expect(displayArea(2290)).toBe("22.9");
    expect(displayArea(2200)).toBe("22");
    expect(displayArea(2295)).toBe("22.95");
  });
  it("Decimal(toFixed を持つもの)から", () => {
    expect(centsFromDecimal({ toFixed: () => "22.95" })).toBe(2295);
    expect(centsFromDecimal(null)).toBeNull();
  });
  it("合計は1部屋の上限(9999.99㎡)を超えても読める(@codex #852 P2)", () => {
    expect(centsFromTotalAreaString("12000.00")).toBe(1_200_000);
    expect(centsFromTotalAreaString("35.43")).toBe(3543);
    expect(centsFromTotalAreaString("0.00")).toBe(0);
    expect(centsFromTotalAreaString("abc")).toBeNull();
    expect(displayArea(1_200_000)).toBe("12000");
  });
  it("合計は面積の無い部屋を数えない", () => {
    expect(sumAreaCents([2295, null, 1248, 2649])).toBe(6192);
  });
});

describe("手で入れた面積", () => {
  it.each([
    ["22.95", 2295],
    ["２２．９５", 2295],
    ["22.95㎡", 2295],
    ["22.95 m2", 2295],
    ["22.95平米", 2295],
    [" 14 ", 1400],
  ])("%s → %i", (raw, cents) => {
    expect(parseAreaInput(raw)).toEqual({ ok: true, cents });
  });
  it("空は「面積なし」", () => {
    expect(parseAreaInput("  ")).toEqual({ ok: true, cents: null });
  });
  it.each(["abc", "22.955", "0", "1e3", "22,95"])("%s は受け付けない", (raw) => {
    expect(parseAreaInput(raw).ok).toBe(false);
  });
});

describe("PDF の文字から面積を拾う", () => {
  it("PanoRoom の書き方(22.95 m2)", () => {
    expect(extractAreaCandidates("LDK\n22.95 m2\n")).toEqual([2295]);
  });
  it.each([
    "22.95㎡",
    "22.95 m²",
    "22.95m2",
    "22.95 m\n2",
    "面積 22.95 平米",
    "２２．９５ ㎡",
  ])("いろいろな書き方: %s", (text) => {
    expect(extractAreaCandidates(text)).toEqual([2295]);
  });
  it("長さ(m)が並んだものは面積と読まない", () => {
    expect(extractAreaCandidates("3.52 m 2.10 m 4.00 m")).toEqual([]);
    expect(extractAreaCandidates("幅 3.52 m2.10 m")).toEqual([]);
  });
  it("複数あれば大きい順・同じ値は1つ", () => {
    expect(extractAreaCandidates("洋室 12.48 m2 LDK 22.95 m2 合計 22.95 m2 収納 1.20 m2")).toEqual([2295, 1248, 120]);
  });
  it("0.5㎡より小さい値と、5桁以上の数は拾わない", () => {
    expect(extractAreaCandidates("0.30 m2 12345.6 m2")).toEqual([]);
  });
  it("面積の無い PDF は空", () => {
    expect(extractAreaCandidates("PanoRoom 間取り図")).toEqual([]);
  });
});
