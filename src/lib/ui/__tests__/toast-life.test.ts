/**
 * 画面の動きの改善 P1a(M02): トーストが自動で消えるまでの時間。
 */
import { describe, expect, it } from "vitest";
import { toastLifeMs, updateToastHold } from "../toast-life";

describe("toastLifeMs", () => {
  it("成功(緑)は4秒", () => {
    expect(toastLifeMs({ tone: "green" })).toBe(4000);
  });
  it("「取り消す」付きは5秒(色によらない)", () => {
    expect(toastLifeMs({ tone: "green", undo: { onUndo: () => {} } })).toBe(5000);
    expect(toastLifeMs({ tone: "indigo", undo: { onUndo: () => {} } })).toBe(5000);
  });
  it("★警告・失敗・お知らせは自動で消さない(編集中の鍵が外れたなど、見落とすと困る)", () => {
    expect(toastLifeMs({ tone: "amber" })).toBeNull();
    expect(toastLifeMs({ tone: "red" })).toBeNull();
    expect(toastLifeMs({ tone: "indigo" })).toBeNull();
  });
  it("★「開く」などのリンク付きは、緑でも自動で消さない(謄本の取得が終わった知らせ・押す前に消えない)", () => {
    expect(toastLifeMs({ tone: "green", action: "開く" })).toBeNull();
  });
});

describe("updateToastHold(@codex #861 P2)", () => {
  it("★中を選んだままマウスが離れても、止めたまま(選んでいる間に消えない)", () => {
    const h = new Set<string>();
    expect(updateToastHold(h, "focus", true)).toBe(true);
    expect(updateToastHold(h, "hover", true)).toBe(true);
    expect(updateToastHold(h, "hover", false)).toBe(true);
    expect(updateToastHold(h, "focus", false)).toBe(false);
  });
  it("★マウスを乗せたまま選択が外れても、止めたまま", () => {
    const h = new Set<string>();
    updateToastHold(h, "hover", true);
    updateToastHold(h, "focus", true);
    expect(updateToastHold(h, "focus", false)).toBe(true);
    expect(updateToastHold(h, "hover", false)).toBe(false);
  });
  it("同じ理由を2回知らせても1つとして数える", () => {
    const h = new Set<string>();
    updateToastHold(h, "hover", true);
    updateToastHold(h, "hover", true);
    expect(updateToastHold(h, "hover", false)).toBe(false);
  });
});
