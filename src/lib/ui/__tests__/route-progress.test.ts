/**
 * 画面の動きの改善 P1a(M14): 上の細い線を出すかの判断。
 */
import { describe, expect, it } from "vitest";
import { locationKey, shouldStartProgress, type LinkClick } from "../route-progress";

const here = { href: "https://app.example.test/properties?page=2#top" };
const click = (over: Partial<LinkClick> = {}): LinkClick => ({
  href: "https://app.example.test/deals",
  target: null,
  download: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
  ...over,
});

describe("shouldStartProgress", () => {
  it("この画面の中の別の場所へのリンクをふつうに押したら出す", () => {
    expect(shouldStartProgress(click(), here)).toBe(true);
    expect(shouldStartProgress(click({ target: "_self" }), here)).toBe(true);
    expect(shouldStartProgress(click({ target: "" }), here)).toBe(true);
  });

  it("? 以降が違えば出す", () => {
    expect(shouldStartProgress(click({ href: "https://app.example.test/properties?page=3" }), here)).toBe(true);
  });

  it("★同じ場所(# だけ違う・まったく同じ)は出さない=移らないので線が残る", () => {
    expect(shouldStartProgress(click({ href: "https://app.example.test/properties?page=2#list" }), here)).toBe(false);
    expect(shouldStartProgress(click({ href: "https://app.example.test/properties?page=2" }), here)).toBe(false);
  });

  it("新しいタブ・窓で開くときは出さない", () => {
    expect(shouldStartProgress(click({ target: "_blank" }), here)).toBe(false);
    expect(shouldStartProgress(click({ target: "pm-main" }), here)).toBe(false);
    expect(shouldStartProgress(click({ ctrlKey: true }), here)).toBe(false);
    expect(shouldStartProgress(click({ metaKey: true }), here)).toBe(false);
    expect(shouldStartProgress(click({ shiftKey: true }), here)).toBe(false);
    expect(shouldStartProgress(click({ altKey: true }), here)).toBe(false);
    expect(shouldStartProgress(click({ button: 1 }), here)).toBe(false);
  });

  it("ダウンロード・別のサイト・mailto などは出さない", () => {
    expect(shouldStartProgress(click({ download: true }), here)).toBe(false);
    expect(shouldStartProgress(click({ href: "https://other.example.test/deals" }), here)).toBe(false);
    expect(shouldStartProgress(click({ href: "mailto:someone@example.test" }), here)).toBe(false);
    expect(shouldStartProgress(click({ href: "tel:0000000000" }), here)).toBe(false);
  });

  it("ほかの処理が止めたクリックは出さない・読めない URL も出さない", () => {
    expect(shouldStartProgress(click({ defaultPrevented: true }), here)).toBe(false);
    expect(shouldStartProgress(click({ href: "::not a url" }), here)).toBe(false);
  });
});

describe("locationKey", () => {
  it("パスと ? 以降をつなぐ", () => {
    expect(locationKey("/deals", "?tab=money")).toBe("/deals?tab=money");
    expect(locationKey(null, "")).toBe("");
  });
});
