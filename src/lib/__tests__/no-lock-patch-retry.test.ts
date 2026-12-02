import { describe, it, expect } from "vitest";
import { decideNoLockRetry, noLockChangedMessage, noLockWatchedKeys } from "../no-lock-patch-retry";

const shown = {
  version: 1,
  caseStatus: "new",
  introductionRoute: "bulk_assessment",
  bulkAssessmentSite: "takauru",
  dmScenarioId: null,
  leadExclusionStatus: null,
  leadExclusionRequestedAt: null,
  leadExclusionDecidedAt: null,
  zoningDistrict: null,
  buildingCoverageRatio: null,
};

describe("送り直してよいか(decideNoLockRetry)", () => {
  it("★自動取得が埋めた欄(用途地域・建蔽率)だけ変わった → 新しい版で送り直す", () => {
    const latest = { ...shown, version: 2, zoningDistrict: "第一種住居地域", buildingCoverageRatio: 60 };
    for (const patch of [
      { caseStatus: "contacting" },
      { introductionRoute: "referral" },
      { bulkAssessmentSite: "ieyi" },
      { dmScenarioId: "s1" },
      { leadExclusionStatus: "requested", leadExclusionRequestedAt: "2026-12-01" },
    ]) {
      expect(decideNoLockRetry(patch, shown, latest)).toEqual({ retry: true, version: 2 });
    }
  });

  it("★送った欄がほかで変わっていた → 送り直さない(欄の名前を返す)", () => {
    expect(decideNoLockRetry({ caseStatus: "contacting" }, shown, { ...shown, version: 2, caseStatus: "visited" })).toEqual({
      retry: false,
      changedLabels: ["案件ステータス"],
    });
    expect(decideNoLockRetry({ dmScenarioId: null }, shown, { ...shown, version: 2, dmScenarioId: "s9" })).toEqual({
      retry: false,
      changedLabels: ["DMの種類"],
    });
  });

  it("一緒に変わる欄も見る(導入ルート⇔会社・除外申請→案件ステータス)", () => {
    expect(noLockWatchedKeys({ introductionRoute: "referral" })).toEqual(["introductionRoute", "bulkAssessmentSite"]);
    expect(decideNoLockRetry({ introductionRoute: "referral" }, shown, { ...shown, version: 2, bulkAssessmentSite: "home4u" })).toEqual({
      retry: false,
      changedLabels: ["一括査定の会社"],
    });
    expect(
      decideNoLockRetry({ leadExclusionStatus: "approved", leadExclusionDecidedAt: null }, shown, {
        ...shown,
        version: 2,
        caseStatus: "visited",
      }),
    ).toEqual({ retry: false, changedLabels: ["案件ステータス"] });
  });

  it("除外申請の欄が複数変わっても名前は1つにまとめる", () => {
    const r = decideNoLockRetry({ leadExclusionStatus: null }, shown, {
      ...shown,
      version: 2,
      leadExclusionStatus: "requested",
      leadExclusionRequestedAt: "2026-11-30T00:00:00.000Z",
    });
    expect(r).toEqual({ retry: false, changedLabels: ["除外申請"] });
  });

  it("無い欄(undefined)と空(null)は同じに扱う", () => {
    const { dmScenarioId: _omit, ...withoutDm } = shown;
    void _omit;
    expect(decideNoLockRetry({ dmScenarioId: "s1" }, withoutDm, { ...shown, version: 2 })).toEqual({ retry: true, version: 2 });
  });

  it("最新に版が無ければ送り直さない", () => {
    const { version: _v, ...noVersion } = shown;
    void _v;
    expect(decideNoLockRetry({ caseStatus: "contacting" }, shown, noVersion).retry).toBe(false);
  });
});

describe("知らせの文(noLockChangedMessage)", () => {
  it("欄の名前と選んだ値を入れる", () => {
    expect(noLockChangedMessage(["一括査定の会社"], "イエイ")).toBe(
      "ほかで「一括査定の会社」が変わったため、保存していません（選んだ値：イエイ）。画面を最新にしました。もう一度選んでください。",
    );
  });
  it("選んだ値が無ければ添えない", () => {
    expect(noLockChangedMessage(["除外申請"])).not.toContain("選んだ値");
  });
});
