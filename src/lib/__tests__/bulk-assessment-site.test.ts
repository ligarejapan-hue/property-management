import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  bulkAssessmentSiteForLeadSource,
  planBulkAssessmentSitePatch,
  detectBulkAssessmentSiteFromStored,
  bulkAssessmentSiteWhere,
  BULK_ASSESSMENT_SITE_FILTER_OPTIONS,
  SITE_NEEDS_BULK_ROUTE_MESSAGE,
} from "../bulk-assessment-site";
import { BULK_ASSESSMENT_SITES, BULK_ASSESSMENT_SITE_LABELS } from "../property-types";
import { buildPasteDraft } from "../paste-import/build-draft";
import { readLeadSheet } from "../paste-import/lead-sheet";
import { excelLeadCommitBody } from "@/components/import/excel-lead-commit-body";

const fixture = (name: string) =>
  fs.readFileSync(path.join(__dirname, "../paste-import/__tests__/fixtures", `${name}.txt`), "utf8");

/**
 * 登録APIが物件の備考に残すもの(貼り付け/Excel とも noteFromUnmapped が物件の備考の元)と反響番号。
 * ⚠実物の書式の見本(fixtures)を本物の読み取りに通して作る=保存される形を写す。
 */
function storedFromFixture(name: string) {
  const d = buildPasteDraft(fixture(name));
  return { draft: d, stored: { note: d.noteFromUnmapped, externalLinkKey: d.externalLinkKey } };
}

describe("会社の一覧(1か所の定数)", () => {
  it("値と表示名が1つの表から作られている", () => {
    expect(BULK_ASSESSMENT_SITES.map((s) => s.value)).toEqual(["home4u", "takauru", "ieyi", "other"]);
    expect(BULK_ASSESSMENT_SITE_LABELS).toMatchObject({
      home4u: "HOME4U",
      takauru: "タカウル（マンションレビュー）",
      ieyi: "イエイ",
      other: "その他",
    });
    expect(BULK_ASSESSMENT_SITE_FILTER_OPTIONS.map((o) => o.value)).toEqual(["home4u", "takauru", "ieyi", "other", "none"]);
    expect(BULK_ASSESSMENT_SITE_FILTER_OPTIONS.at(-1)?.label).toBe("不明");
  });
});

describe("取り込みのときの自動の振り分け(bulkAssessmentSiteForLeadSource)", () => {
  it("★貼り付け: 送り元の見分けの結果で会社を入れる", () => {
    expect(bulkAssessmentSiteForLeadSource("home4u_assessment")).toBe("home4u");
    expect(bulkAssessmentSiteForLeadSource("home4u_vacant_house")).toBe("home4u");
    expect(bulkAssessmentSiteForLeadSource("takauru_assessment")).toBe("takauru");
    expect(bulkAssessmentSiteForLeadSource("ieyi_assessment")).toBe("ieyi");
  });

  it("★実物の書式の見本を読み取ると、それぞれの会社になる", () => {
    const cases: [string, string][] = [
      ["home4u-assessment", "home4u"],
      ["home4u-vacant-house", "home4u"],
      ["takauru-assessment", "takauru"],
      ["ieyi-assessment", "ieyi"],
    ];
    for (const [name, site] of cases) {
      const d = buildPasteDraft(fixture(name));
      expect(bulkAssessmentSiteForLeadSource(d.sourceProfile)).toBe(site);
    }
  });

  it("★見分けられない貼り付け(generic)・未指定・知らない値は入れない(導入ルートも一括査定にならない)", () => {
    expect(bulkAssessmentSiteForLeadSource("generic")).toBeNull();
    expect(bulkAssessmentSiteForLeadSource(undefined)).toBeNull();
    expect(bulkAssessmentSiteForLeadSource("livin_match")).toBeNull();
    expect(bulkAssessmentSiteForLeadSource(123)).toBeNull();
  });

  it("★Excel: 行を読み取った書式で決める。書式が generic・無い・知らない値なら null(推測しない)", () => {
    expect(bulkAssessmentSiteForLeadSource("excel_lead", "home4u_assessment")).toBe("home4u");
    expect(bulkAssessmentSiteForLeadSource("excel_lead", "takauru_assessment")).toBe("takauru");
    expect(bulkAssessmentSiteForLeadSource("excel_lead", "generic")).toBeNull();
    expect(bulkAssessmentSiteForLeadSource("excel_lead", undefined)).toBeNull();
    expect(bulkAssessmentSiteForLeadSource("excel_lead", "excel_lead")).toBeNull();
    expect(bulkAssessmentSiteForLeadSource("excel_lead", "toString")).toBeNull();
  });

  it("貼り付けのときは leadSourceProfile を見ない(貼り付けの書式そのものが送り元)", () => {
    expect(bulkAssessmentSiteForLeadSource("generic", "home4u_assessment")).toBeNull();
    expect(bulkAssessmentSiteForLeadSource("takauru_assessment", "ieyi_assessment")).toBe("takauru");
  });
});

describe("Excel まとめ取込の行 → 登録APIへ送る書式", () => {
  const FORM_HEADER = [
    "依頼日付", "姓名", "住所　物件名", "物件種別", "コンタクト", "見込度", "架電",
    "メール", "査定書", "DM", "アポ", "担当者", "メモ", "URL",
  ];
  const sheet = (mail: string, name = "山田太郎", addr = "東京都世田谷区桜丘9-9-9") =>
    readLeadSheet("顧客管理", [["顧客管理表"], FORM_HEADER, ["2025/05/28", name, addr, "戸建", "", "", "", "", "", "", "", "", "", mail]]);

  it("★URL 列に反響メール本文がある行は、その本文の見出しで会社が決まる(HOME4U・タカウル)", () => {
    for (const [name, site] of [["home4u-assessment", "home4u"], ["takauru-assessment", "takauru"]] as const) {
      const row = sheet(fixture(name)).rows[0];
      const draft = buildPasteDraft(row.text);
      const body = excelLeadCommitBody({ draft, ownerNote: "x" });
      expect(body.leadSource).toBe("excel_lead");
      expect(bulkAssessmentSiteForLeadSource(body.leadSource, body.leadSourceProfile)).toBe(site);
    }
  });

  it("★本文が無く列から補った行は会社が分からない=null(シート名からは推測しない)", () => {
    const r = readLeadSheet("HOME4U", [["顧客管理表"], FORM_HEADER, ["2025/05/28", "山田太郎", "東京都世田谷区桜丘9-9-9", "戸建", "", "", "", "", "", "", "", "", "", ""]]);
    const draft = buildPasteDraft(r.rows[0].text);
    const body = excelLeadCommitBody({ draft, ownerNote: "x" });
    expect(body.leadSourceProfile).toBe("generic");
    expect(bulkAssessmentSiteForLeadSource(body.leadSource, body.leadSourceProfile)).toBeNull();
  });
});

describe("物件の更新(planBulkAssessmentSitePatch)", () => {
  const bulk = { introductionRoute: "bulk_assessment", bulkAssessmentSite: "home4u" };
  const web = { introductionRoute: "web_inquiry", bulkAssessmentSite: null };

  it("★一括査定の物件なら選び直せる・空(不明)にもできる", () => {
    expect(planBulkAssessmentSitePatch(bulk, { bulkAssessmentSite: "ieyi" })).toEqual({ ok: true, value: "ieyi" });
    expect(planBulkAssessmentSitePatch(bulk, { bulkAssessmentSite: null })).toEqual({ ok: true, value: null });
  });

  it("★一括査定でない物件には入れられない(断る)", () => {
    expect(planBulkAssessmentSitePatch(web, { bulkAssessmentSite: "home4u" })).toEqual({ ok: false, message: SITE_NEEDS_BULK_ROUTE_MESSAGE });
    expect(planBulkAssessmentSitePatch({ introductionRoute: null, bulkAssessmentSite: null }, { bulkAssessmentSite: "other" }).ok).toBe(false);
  });

  it("★導入ルートを一括査定以外に変えたら、会社を送っていなくても空にする", () => {
    expect(planBulkAssessmentSitePatch(bulk, { introductionRoute: "web_inquiry" })).toEqual({ ok: true, value: null });
    expect(planBulkAssessmentSitePatch(bulk, { introductionRoute: null })).toEqual({ ok: true, value: null });
  });

  it("★同じ保存で導入ルートを一括査定以外にして会社を送ったら断る", () => {
    expect(planBulkAssessmentSitePatch(bulk, { introductionRoute: "referral", bulkAssessmentSite: "takauru" }).ok).toBe(false);
  });

  it("同じ保存で導入ルートを一括査定にして会社も選べる", () => {
    expect(planBulkAssessmentSitePatch(web, { introductionRoute: "bulk_assessment", bulkAssessmentSite: "takauru" })).toEqual({ ok: true, value: "takauru" });
  });

  it("関係のない保存では書かない(導入ルートが一括査定のまま・会社が空のまま)", () => {
    expect(planBulkAssessmentSitePatch(bulk, {})).toEqual({ ok: true, value: undefined });
    expect(planBulkAssessmentSitePatch(web, {})).toEqual({ ok: true, value: undefined });
    expect(planBulkAssessmentSitePatch(bulk, { introductionRoute: "bulk_assessment" })).toEqual({ ok: true, value: undefined });
  });

  it("知らない会社の値は断る(zod を通らない経路の守り)", () => {
    expect(planBulkAssessmentSitePatch(bulk, { bulkAssessmentSite: "suumo" }).ok).toBe(false);
  });
});

describe("物件一覧の絞り込み", () => {
  it("★会社はその値・不明(none)は一括査定で会社が空の物件だけ(一括査定でない物件は出さない)", () => {
    expect(bulkAssessmentSiteWhere("takauru")).toEqual({ bulkAssessmentSite: "takauru" });
    expect(bulkAssessmentSiteWhere("none")).toEqual({ introductionRoute: "bulk_assessment", bulkAssessmentSite: null });
  });
});

describe("既にある物件の判定(detectBulkAssessmentSiteFromStored)", () => {
  it("★実物の書式の見本を取り込んだときに残る内容から、4書式とも正しく見分ける", () => {
    expect(detectBulkAssessmentSiteFromStored(storedFromFixture("home4u-assessment").stored)).toBe("home4u");
    expect(detectBulkAssessmentSiteFromStored(storedFromFixture("home4u-vacant-house").stored)).toBe("home4u");
    expect(detectBulkAssessmentSiteFromStored(storedFromFixture("takauru-assessment").stored)).toBe("takauru");
    expect(detectBulkAssessmentSiteFromStored(storedFromFixture("ieyi-assessment").stored)).toBe("ieyi");
  });

  it("★HOME4U 査定依頼は備考に手がかりが無く、査定ナンバーの形で見分ける", () => {
    const { draft, stored } = storedFromFixture("home4u-assessment");
    expect(draft.noteFromUnmapped).not.toContain("査定ナンバー");
    expect(detectBulkAssessmentSiteFromStored({ note: stored.note, externalLinkKey: null })).toBeNull();
    expect(detectBulkAssessmentSiteFromStored({ note: null, externalLinkKey: "SA2610-0000001" })).toBe("home4u");
    // 全角で保存されていても見分ける
    expect(detectBulkAssessmentSiteFromStored({ note: null, externalLinkKey: "ＳＡ２６１０－００００００１" })).toBe("home4u");
  });

  it("★他社・Excel の番号の形は HOME4U にしない", () => {
    for (const key of ["lj-0001", "xlsx-0123456789abcdef", "SA-1", "SA2610", "XSA2610-0000001", "12345"]) {
      expect(detectBulkAssessmentSiteFromStored({ note: null, externalLinkKey: key })).toBeNull();
    }
  });

  it("★分からないものは null(手がかりなし・見出し1つだけのイエイ)", () => {
    expect(detectBulkAssessmentSiteFromStored({ note: null, externalLinkKey: null })).toBeNull();
    expect(detectBulkAssessmentSiteFromStored({ note: "査定方法: 簡易査定\nご依頼日: 2026/08/24", externalLinkKey: null })).toBeNull();
    expect(detectBulkAssessmentSiteFromStored({ note: "ご名義: 本人", externalLinkKey: null })).toBeNull();
    // 文の途中に見出しの語があるだけでは当てない
    expect(detectBulkAssessmentSiteFromStored({ note: "メモ: 空き家所有者との関係性を確認", externalLinkKey: null })).toBeNull();
  });

  it("★2社以上に当たるときは null(決めつけない)", () => {
    expect(
      detectBulkAssessmentSiteFromStored({
        note: "マンションレビューを見る: https://www.mansion-review.jp/x",
        externalLinkKey: "SA2610-0000001",
      }),
    ).toBeNull();
  });

  it("タカウルは mansion-review.jp の URL だけでも見分ける", () => {
    expect(detectBulkAssessmentSiteFromStored({ note: "メモ: https://www.mansion-review.jp/mansion/1.html", externalLinkKey: null })).toBe("takauru");
  });
});
