import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

vi.mock("@/lib/api-client", () => ({ updateSaleDmInquiryStage: vi.fn() }));

import { InquiryStageLine } from "@/components/sale-dm/inquiry-stage-line";
import { hasCsvEligibleGclid } from "@/lib/sale-dm-letter/lp-click-ids";

// 「査定の申込」画面の広告ページの行の「その後の段階」(2026-12-20)。
// 「CSV に出ます」は規則どおりの gclid があるときだけ(gbraid / wbraid だけでは CSV に出ない・@codex #859 P2)。
const STAGES = { appraisedAt: "2026-12-02T03:00:00.000Z", mediationAt: null, closedAt: null };
const render = (clickIdKinds: Array<"google" | "yahoo" | "chatgpt">, csvEligible: boolean) =>
  renderToStaticMarkup(createElement(InquiryStageLine, { inquiryId: "inq1", adConversion: { stages: STAGES, clickIdKinds, csvEligible }, onChanged: () => {} }));

describe("InquiryStageLine", () => {
  it("3つの段階を出す(記録済みは日時と「直す」・未記録は「未」と「記録」)", () => {
    const h = render(["google"], true);
    expect(h).toContain("査定実施 2026/12/02 12:00");
    expect(h).toContain("媒介契約 未");
    expect(h).toContain("成約 未");
    expect(h).toContain("直す");
    expect(h).toContain("記録");
  });
  it("gclid がある: CSV に出ると書く", () => {
    expect(render(["google"], true)).toContain("Google 広告用の CSV に出ます");
  });
  it("gbraid / wbraid だけ(Google の印はあるが gclid なし): CSV に出るとは書かない", () => {
    const h = render(["google"], false);
    expect(h).not.toContain("CSV に出ます");
    expect(h).toContain("gclid が無いため Google 広告用の CSV には出ません");
  });
  it("Yahoo!・ChatGPT だけ: CSV の一言は出さない", () => {
    const h = render(["yahoo", "chatgpt"], false);
    expect(h).toContain("広告のクリックID: Yahoo!・ChatGPT");
    expect(h).not.toContain("CSV");
  });
});

describe("hasCsvEligibleGclid(CSV の出力と同じ条件)", () => {
  it("規則どおりの gclid だけ true(gbraid / wbraid は数えない)", () => {
    expect(hasCsvEligibleGclid({ gclid: "Cj0KCQ_abc" })).toBe(true);
    expect(hasCsvEligibleGclid({ gclid: null })).toBe(false);
    expect(hasCsvEligibleGclid({ gclid: "090-1234-5678" })).toBe(false);
    expect(hasCsvEligibleGclid({})).toBe(false);
  });
});
