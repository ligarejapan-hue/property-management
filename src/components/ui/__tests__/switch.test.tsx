import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Switch } from "../switch";

const render = (checked: boolean) => renderToStaticMarkup(<Switch checked={checked} onChange={() => {}} label="宅配ボックスの有無" />);

describe("Switch(無/有のスイッチ・2026-12-15)", () => {
  it("button role=switch・aria-checked・名前が付く(キーボードはボタンの標準で切り替わる)", () => {
    const off = render(false);
    expect(off).toMatch(/<button[^>]*type="button"[^>]*role="switch"[^>]*aria-checked="false"[^>]*aria-label="宅配ボックスの有無"/);
    expect(render(true)).toContain('aria-checked="true"');
  });
  it("「無」「有」の文字を出す(色だけで伝えない)・オンは藍", () => {
    const on = render(true);
    expect(on).toContain(">無<");
    expect(on).toContain(">有<");
    expect(on).toContain("bg-indigo-600");
    expect(render(false)).not.toContain("bg-indigo-600");
  });
  it("フォーカスの枠と、動きを止める設定の人向けの指定がある", () => {
    const on = render(true);
    expect(on).toContain("focus-visible:outline-indigo-600");
    expect(on).toContain("motion-reduce:transition-none");
  });
});
