/**
 * 画面の動きの改善 P1a(M03): 入力の間違いの欄を揺らし、すぐ下に理由を出す部品。
 * env=node のため renderToStaticMarkup で検証する。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FieldErrorText, FieldShake, fieldErrorFor, fieldErrorId, nextFieldError } from "../field-error";

describe("間違いの状態", () => {
  it("同じ欄・同じ理由でも、押すたびに nonce が進む(揺らし直す)", () => {
    const a = nextFieldError(null, "price", "数字で入力してください");
    const b = nextFieldError(a, "price", "数字で入力してください");
    expect(a.nonce).toBe(1);
    expect(b.nonce).toBe(2);
  });
  it("その欄の分だけを取り出す", () => {
    const st = nextFieldError(null, "price", "理由");
    expect(fieldErrorFor(st, "price")).toEqual({ message: "理由", nonce: 1 });
    expect(fieldErrorFor(st, "other")).toBeNull();
    expect(fieldErrorFor(null, "price")).toBeNull();
  });
  it("理由の id は欄の名前から決まる", () => {
    expect(fieldErrorId("price")).toBe("field-error-price");
  });
});

describe("FieldShake", () => {
  it("間違いがあると揺らし(視差効果を減らす人には止める)、赤い枠を付ける", () => {
    const out = renderToStaticMarkup(
      createElement(FieldShake, { error: { message: "理由", nonce: 1 } }, createElement("input")),
    );
    expect(out).toContain("animate-pm-shake motion-reduce:animate-none");
    expect(out).toContain("ring-red-500/70");
    expect(out).toContain('data-field-shake="on"');
  });
  it("間違いが無ければ何も付けない", () => {
    const out = renderToStaticMarkup(createElement(FieldShake, { error: null }, createElement("input")));
    expect(out).not.toContain("animate-pm-shake");
    expect(out).not.toContain("ring-red");
  });
});

describe("FieldErrorText", () => {
  it("理由を role=alert で読み上げ、アイコンも添える(色だけで伝えない)", () => {
    const out = renderToStaticMarkup(
      createElement(FieldErrorText, { id: "field-error-price", error: { message: "1円単位の数字で入力してください", nonce: 1 } }),
    );
    expect(out).toContain('id="field-error-price"');
    expect(out).toContain('role="alert"');
    expect(out).toContain("1円単位の数字で入力してください");
    expect(out).toContain("<svg");
  });
  it("間違いが無ければ出さない", () => {
    expect(renderToStaticMarkup(createElement(FieldErrorText, { id: "x", error: null }))).toBe("");
  });
});
