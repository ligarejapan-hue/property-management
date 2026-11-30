/**
 * 物件の詳細の「一括査定の会社」(2026-11-30 発注者)。
 * ⚠vitest は env=node(jsdom 無し)。見た目は renderToStaticMarkup、配線は画面のソースの文字列で確かめる。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import BulkAssessmentSiteField, { type BulkAssessmentSiteFieldProps } from "../bulk-assessment-site-field";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

const base: BulkAssessmentSiteFieldProps = {
  site: "takauru",
  introductionRoute: "bulk_assessment",
  canWrite: true,
  disabled: false,
  saving: false,
  error: null,
  onChange: () => {},
};
const html = (over: Partial<BulkAssessmentSiteFieldProps> = {}) =>
  renderToStaticMarkup(<BulkAssessmentSiteField {...base} {...over} />);

describe("BulkAssessmentSiteField", () => {
  it("★一括査定の物件で書ける人には、会社を選び直すプルダウン(不明+各社)を出す", () => {
    const h = html();
    expect(h).toContain("一括査定の会社");
    expect(h).toContain('aria-label="一括査定の会社"');
    for (const l of ["不明", "HOME4U", "タカウル（マンションレビュー）", "イエイ", "その他"]) expect(h).toContain(l);
    expect(h).toMatch(/<option value="takauru" selected="">/);
  });

  it("★一括査定でない物件では選べない(文字だけ・選べる条件を添える)", () => {
    const h = html({ introductionRoute: "web_inquiry", site: null });
    expect(h).not.toContain("<select");
    expect(h).toContain("—");
    expect(h).toContain("導入ルートが一括査定のときに選べます");
  });

  it("書けない人には文字だけ(会社名・空なら不明)", () => {
    expect(html({ canWrite: false })).not.toContain("<select");
    expect(html({ canWrite: false })).toContain("タカウル（マンションレビュー）");
    expect(html({ canWrite: false, site: null })).toContain("不明");
  });

  it("ほかの人が編集中・保存中はプルダウンを止める", () => {
    expect(html({ disabled: true })).toMatch(/<select[^>]*disabled=""/);
  });

  it("★画面の配線: 導入ルートの隣に置き、鍵を持たない入口の保存で bulkAssessmentSite を送る", () => {
    const page = src("src/app/(dashboard)/properties/[id]/page.tsx");
    const route = page.indexOf("<IntroductionRouteField");
    const site = page.indexOf("<BulkAssessmentSiteField", route);
    expect(route).toBeGreaterThan(0);
    expect(site).toBeGreaterThan(route);
    // 導入ルートとの間にほかの欄を挟まない(隣)
    expect(page.slice(route, site)).not.toMatch(/<(InquirerNameField|LeadExclusionField|Field)\b/);
    expect(page).toMatch(/runNoLockPropertyPatch\([\s\S]{0,120}\{ bulkAssessmentSite: value \}/);
  });
});
