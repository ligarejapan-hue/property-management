// 発送を作ったときの「自動で外した・送付不可にした」知らせを、発送の画面にも残す(2026-12-09 発注者)。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { creationExclusionLines, pickCreationExclusions } from "../creation-notice";
import { CreationExclusionBanner } from "@/components/sale-dm/creation-exclusion-banner";
import { buildSaleDmPartialNotice } from "../list-ui";

const snapshot = (meta: Record<string, unknown>) => ({ status: ["send"], q: "検索の文字", __result: meta });

describe("発送の記録から除外の件数だけを取り出す", () => {
  it("1以上の整数の除外の件数だけ。絞り込みの条件・生成失敗・本文が空などは取らない", () => {
    const x = pickCreationExclusions(snapshot({
      requested: 3, generated: 2, failed: 1, truncated: true, blankBodyCount: 4, lpMissingScenarios: ["A"],
      excludedTerminal: 0, excludedSecondLetter: 1, demotedSecondLetter: 1, excludedAgentName: 2,
    }));
    expect(x).toEqual({ excludedSecondLetter: 1, demotedSecondLetter: 1, excludedAgentName: 2 });
  });
  it("除外が無い・結果が無い・形が違うときは null", () => {
    expect(pickCreationExclusions(snapshot({ requested: 2, generated: 2, excludedTerminal: 0 }))).toBeNull();
    expect(pickCreationExclusions({ status: ["send"] })).toBeNull();
    expect(pickCreationExclusions(null)).toBeNull();
    expect(pickCreationExclusions([1])).toBeNull();
    expect(pickCreationExclusions(snapshot({ excludedTerminal: "2", excludedAgentName: 1.5, excludedPublicName: -1 }))).toBeNull();
  });
});

describe("発送の画面の帯", () => {
  it("作成のときと同じ文を出す(同じ所有者の2通目・送付不可にした件数)", () => {
    const x = { excludedSecondLetter: 1, demotedSecondLetter: 1 };
    const html = renderToStaticMarkup(<CreationExclusionBanner exclusions={x} />);
    expect(html).toContain("この発送を作ったときのお知らせ");
    for (const line of creationExclusionLines(x)) expect(buildSaleDmPartialNotice(x)).toContain(line);
    expect(html).toContain("同じ所有者が登録の新しい別の物件を「送付可」でお持ちの 1 件の宛先は自動で除外しました");
    expect(html).toContain("送付不可");
  });
  it("除外が 0 件なら出さない", () => {
    expect(renderToStaticMarkup(<CreationExclusionBanner exclusions={null} />)).toBe("");
    expect(renderToStaticMarkup(<CreationExclusionBanner exclusions={undefined} />)).toBe("");
    expect(renderToStaticMarkup(<CreationExclusionBanner exclusions={{}} />)).toBe("");
  });
});
