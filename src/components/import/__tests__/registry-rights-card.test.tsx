import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { RegistryRightsCard, shouldShowRegistryRights, UNDERLINE_NOT_CHECKED_NOTE } from "../registry-rights-card";
import type { RegistryRightsSummary } from "@/lib/registry-strike/analyze";

/** 架空データ */
const base: RegistryRightsSummary = {
  underlineDetected: true,
  underlineChecked: true,
  hasKouku: true,
  hasOtsuku: true,
  currentOwners: [{ name: "乙川二郎", address: "東京都品川区架空五丁目5番2-305号", share: null }],
  ownersConfirmed: true,
  activeRights: [
    {
      rank: "5",
      purpose: "抵当権設定",
      amount: "金４，５００万円",
      holder: "架空信用保証株式会社",
      debtor: "乙川二郎",
      activeAnnotations: 0,
    },
  ],
  cautions: [],
  cancelled: { kouku: 0, otsuku: 5 },
  formerOwners: [],
  formerOwnerCount: 0,
  cancelledEntries: [],
  titleHasStruck: false,
  notes: [],
};

describe("RegistryRightsCard", () => {
  it("今の所有者・残っている権利・抹消件数を描画する", () => {
    const html = renderToStaticMarkup(<RegistryRightsCard rights={base} />);
    expect(html).toContain("登記の現況");
    expect(html).toContain("下線（抹消事項）を読み取り済み");
    expect(html).toContain("乙川二郎");
    expect(html).toContain("単独");
    expect(html).toContain("5番");
    expect(html).toContain("金４，５００万円");
    expect(html).toContain("架空信用保証株式会社");
    expect(html).toContain("乙区 5件");
    expect(html).toContain("物件・所有者にはまだ反映しません");
  });

  it("注意の登記・注記・判定できなかった所有者を描画する", () => {
    const html = renderToStaticMarkup(
      <RegistryRightsCard
        rights={{
          ...base,
          underlineDetected: false,
          currentOwners: [],
          activeRights: [],
          cautions: [{ section: "甲区", rank: "2", purpose: "差押" }],
          notes: ["持分の合計が1になりません。所有者と持分は目視で確認してください。"],
        }}
      />,
    );
    // 下線を見たうえで無かった（PDF）ときは「判定していない」とは言わない
    expect(html).toContain("下線のある事項はありません");
    expect(html).not.toContain("下線の判定はしていません");
    expect(html).toContain("判定できませんでした");
    expect(html).toContain("残っている権利はありません");
    expect(html).toContain("甲区 2番「差押」が残っています");
    expect(html).toContain("持分の合計が1になりません");
  });

  it("抹消済みの事項: 過去の名義人と消えた登記を、札つきで残して出す", () => {
    const html = renderToStaticMarkup(
      <RegistryRightsCard
        rights={{
          ...base,
          cancelled: { kouku: 1, otsuku: 1 },
          formerOwners: [
            { rank: "2", name: "架空不動産株式会社", share: null, reason: "cancelled" },
            { rank: "1", name: "甲野一郎", share: "2分の1", reason: "transferred" },
            { rank: "4", name: "乙川旧姓", share: null, reason: "renamed" },
          ],
          formerOwnerCount: 3,
          cancelledEntries: [
            { section: "甲区", rank: "2", annotation: null, purpose: "所有権移転", holder: null },
            { section: "乙区", rank: "1", annotation: "1", purpose: "1番根抵当権変更", holder: "株式会社架空銀行" },
          ],
        }}
      />,
    );
    expect(html).toContain("抹消済みの事項");
    expect(html).toContain("今の所有者・権利には入れていません");
    expect(html).toContain("架空不動産株式会社");
    expect(html).toContain("甲野一郎");
    expect(html).toContain("2分の1");
    expect(html).toContain("移転済み");
    expect(html).toContain("変更前の氏名");
    expect(html).toContain("1番付記1号");
    expect(html).toContain("株式会社架空銀行");
    expect(html.match(/data-testid="registry-former-owner"/g)).toHaveLength(3);
    expect(html.match(/data-testid="registry-cancelled-entry"/g)).toHaveLength(2);
    // 今の所有者の表には、過去の名義人を混ぜない
    const current = html.slice(html.indexOf("今の所有者"), html.indexOf("抹消済みの事項"));
    expect(current).toContain("乙川二郎");
    expect(current).not.toContain("甲野一郎");
  });

  it("名前を伏せた返事: 過去の名義人は人数だけ・表は出さない", () => {
    const html = renderToStaticMarkup(
      <RegistryRightsCard
        rights={{
          ...base,
          cancelled: { kouku: 1, otsuku: 0 },
          formerOwners: [],
          formerOwnerCount: 2,
          cancelledEntries: [{ section: "甲区", rank: "2", annotation: null, purpose: "(名義人)持分差押", holder: null }],
          namesHidden: true,
        }}
      />,
    );
    expect(html).toContain('data-testid="registry-former-owner-hidden"');
    expect(html).toContain("2名（名前は、謄本を見る権限と所有者を見る権限がある人にだけ表示します）");
    expect(html).not.toContain('data-testid="registry-former-owner"');
    expect(html).toContain("(名義人)持分差押");
  });

  it("下線の情報が無い入力（テキスト貼り付け）: 「下線の判定はしていません」と文で出す", () => {
    const html = renderToStaticMarkup(
      <RegistryRightsCard rights={{ ...base, underlineDetected: false, underlineChecked: false }} />,
    );
    expect(html).toContain("下線の判定はしていません");
    expect(html).toContain(UNDERLINE_NOT_CHECKED_NOTE);
    expect(html).toContain('data-testid="registry-underline-not-checked"');
    expect(html).not.toContain("下線（抹消事項）を読み取り済み");
    // PDF から読んだとき（base）は出さない
    expect(renderToStaticMarkup(<RegistryRightsCard rights={base} />)).not.toContain("registry-underline-not-checked");
  });

  it("古いサーバーの返事（一覧の欄が無い）でも壊れない", () => {
    const old = { ...base } as Record<string, unknown>;
    delete old.formerOwners;
    delete old.formerOwnerCount;
    delete old.cancelledEntries;
    delete old.underlineChecked;
    const html = renderToStaticMarkup(<RegistryRightsCard rights={old as unknown as RegistryRightsSummary} />);
    expect(html).toContain("乙区 5件");
    expect(html).toContain("下線（抹消事項）を読み取り済み");
  });

  it("権利部の無い謄本（所有者事項など）・null では出さない", () => {
    expect(shouldShowRegistryRights(null)).toBe(false);
    expect(shouldShowRegistryRights(undefined)).toBe(false);
    expect(shouldShowRegistryRights({ ...base, hasKouku: false, hasOtsuku: false })).toBe(false);
    expect(shouldShowRegistryRights(base)).toBe(true);
  });
});

describe("registry-pdf 画面への組み込み", () => {
  const page = fs.readFileSync(
    path.resolve(process.cwd(), "src/app/(dashboard)/import/registry-pdf/page.tsx"),
    "utf8",
  );

  it("解析結果の rights を表示し、やり直しで消す", () => {
    expect(page).toMatch(/setRights\(result\.rights \?\? null\)/);
    expect(page).toMatch(/setRights\(null\)/);
    expect(page).toMatch(/shouldShowRegistryRights\(rights\) && <RegistryRightsCard rights=\{rights\} \/>/);
  });

  it("30ページを超えて判定しなかった謄本は、「判定していません」と出す", () => {
    expect(page).toMatch(/setRightsNotJudged\(result\.rightsNotJudged \?\? null\)/);
    expect(page).toMatch(/setRightsNotJudged\(null\)/);
    expect(page).toMatch(/!rights && rightsNotJudged === "page_limit" && \(/);
    expect(page).toContain("{REGISTRY_PAGE_LIMIT_NOTE}");
  });

  it("rights は作業中の控え（下書き）に入れない", () => {
    const draft = page.slice(page.indexOf("useMemo<RegistryPdfDraft>"), page.indexOf("useDraftAutosave("));
    expect(draft).not.toMatch(/rights/);
  });
});
