import { describe, it, expect, vi } from "vitest";
import { backfillBulkAssessmentSite, type SiteBackfillDeps } from "../bulk-assessment-site-backfill";

const TARGETS = [
  { id: "p-h4u", note: null, externalLinkKey: "SA2610-0000001" },
  { id: "p-h4u-vacant", note: "空き家所有者との関係性: 本人", externalLinkKey: null },
  { id: "p-tk", note: "マンションレビューを見る: https://www.mansion-review.jp/mansion/1.html", externalLinkKey: null },
  { id: "p-ieyi", note: "査定種別: 訪問査定\nご名義: 本人\nご依頼理由: 住み替え", externalLinkKey: null },
  { id: "p-unknown", note: "査定方法: 簡易査定", externalLinkKey: null },
  { id: "p-none", note: null, externalLinkKey: null },
];

function deps(over: Partial<SiteBackfillDeps> = {}) {
  const d = {
    listTargets: vi.fn(async () => TARGETS),
    countAlreadySet: vi.fn(async () => 3),
    setSite: vi.fn(async () => true),
    audit: vi.fn(async () => {}),
    ...over,
  };
  return d;
}

describe("既にある一括査定の物件に会社を入れる(backfillBulkAssessmentSite)", () => {
  it("★下見(既定)は件数だけ数えて、何も書かない・監査ログも残さない", async () => {
    const d = deps();
    const r = await backfillBulkAssessmentSite(d, { apply: false });
    expect(r).toMatchObject({
      targets: 6,
      bySite: { home4u: 2, takauru: 1, ieyi: 1, other: 0 },
      unknown: 2,
      alreadySet: 3,
      changed: 0,
    });
    expect(d.setSite).not.toHaveBeenCalled();
    expect(d.audit).not.toHaveBeenCalled();
  });

  it("★--apply は判定できた物件にだけ書く(分からない物件は空のまま)", async () => {
    const d = deps();
    const r = await backfillBulkAssessmentSite(d, { apply: true });
    expect(vi.mocked(d.setSite).mock.calls.map((c) => c[0])).toEqual([
      { id: "p-h4u", site: "home4u" },
      { id: "p-h4u-vacant", site: "home4u" },
      { id: "p-tk", site: "takauru" },
      { id: "p-ieyi", site: "ieyi" },
    ]);
    expect(r.changed).toBe(4);
  });

  it("★読み直したら会社が入っていた(上書きしない)物件は書かずに数える・失敗も数える", async () => {
    const d = deps({
      setSite: vi.fn(async ({ id }: { id: string }) => {
        if (id === "p-tk") throw new Error("boom");
        return id !== "p-h4u";
      }),
    });
    const r = await backfillBulkAssessmentSite(d, { apply: true });
    expect(r).toMatchObject({ changed: 2, skipped: 1, failed: 1 });
  });

  it("★監査ログは件数だけ(物件の id・備考・番号を入れない)", async () => {
    const d = deps();
    await backfillBulkAssessmentSite(d, { apply: true });
    expect(d.audit).toHaveBeenCalledTimes(1);
    const counts = vi.mocked(d.audit).mock.calls[0][0] as Record<string, unknown>;
    for (const v of Object.values(counts)) expect(typeof v).toBe("number");
    const text = JSON.stringify(counts);
    expect(text).not.toContain("p-");
    expect(text).not.toContain("SA2610");
    expect(text).not.toContain("mansion-review");
    expect(counts).toMatchObject({ targets: 6, changed: 4, unknown: 2, site_home4u: 2, site_takauru: 1, site_ieyi: 1 });
  });
});
