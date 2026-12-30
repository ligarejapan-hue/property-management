// @vitest-environment node
/**
 * 抹消済みの事項（過去の名義人・消えた登記）を「消さずに残して」表示するための一覧と、
 * 下線の判定をしていないとき・判定しなかったときの印。
 *
 * ⚠ 氏名・住所・番号はすべて架空。本物の謄本は使わない。
 */
import { describe, it, expect } from "vitest";
import { analyzeRegistryRights } from "../analyze";
import { extractStrikeLinesFromPdf, REGISTRY_STRIKE_MAX_PAGES } from "../extract";
import { hideHistoryNames, maskPurpose } from "../history";
import { summarizeRegistryRightsWithReason, summarizeRegistryRights } from "../index";
import { kouWith, otsuWith, marked, plain } from "./helpers";
import { buildFixturePdf } from "./pdf-fixture";

const KOU_ROWS = `
┃１ │所有権移転 │平成３年８月２日 │原因 平成３年４月１１日相続 ┃
┃ │ │第１１１１１号 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │ │ 甲 野 一 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃【２】 │【所有権移転】 │【令和１年９月２５日】 │【原因】 【令和１年９月２５日売買】 ┃
┃ │ │【第２２２２２号】 │【所有者】 【東京都港区架空四丁目３番１号】 ┃
┃ │ │ │ 【架空不動産株式会社】 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃３ │２番所有権抹消 │令和２年１月１０日 │原因 錯誤 ┃
┃ │ │第２５０００号 │ ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃４ │所有権移転 │令和６年６月２７日 │原因 令和６年６月２７日売買 ┃
┃ │ │第３３３３３号 │所有者 東京都目黒区架空二丁目１９番８号 ┃
┃ │ │ │ 【乙 川 二 郎】 ┃
┃ ├────────────────┼───────────┼─────────────────────┨
┃付記１号 │４番登記名義人氏名変更 │令和７年８月８日 │原因 令和７年７月１日氏名変更 ┃
┃ │ │第４４４４４号 │氏名 丙 山 二 郎 ┃`;

const OTSU_ROWS = `
┃【１】 │【抵当権設定】 │【平成１年４月１１日】 │【原因】 【平成１年３月３１日設定】 ┃
┃ │ │【第１０００１号】 │【債権額】 【金２，５３０万円】 ┃
┃ │ │ │【抵当権者】 【千代田区架空一丁目４番５号】 ┃
┃ │ │ │ 【株 式 会 社 架 空 銀 行】 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃２ │１番抵当権抹消 │令和１年９月４日 │原因 令和１年９月４日解除 ┃
┃ │ │第２００００号 │ ┃`;

const DOC = kouWith(KOU_ROWS) + otsuWith(OTSU_ROWS);

describe("抹消済みの事項の一覧（下線つき）", () => {
  const r = analyzeRegistryRights(marked(DOC));

  it("今の所有者には、抹消された登記の人・移転した人・古い氏名を入れない", () => {
    expect(r.ownersConfirmed).toBe(true);
    expect(r.currentOwners).toEqual([{ name: "丙山二郎", address: "東京都目黒区架空二丁目１９番８号", share: null }]);
    expect(r.activeRights).toEqual([]);
  });

  it("過去の名義人: 抹消済み → 移転済み → 変更前の氏名 を、消さずに残す", () => {
    expect(r.formerOwners).toEqual([
      { rank: "2", name: "架空不動産株式会社", share: null, reason: "cancelled" },
      { rank: "1", name: "甲野一郎", share: null, reason: "transferred" },
      { rank: "4", name: "乙川二郎", share: null, reason: "renamed" },
    ]);
    expect(r.formerOwnerCount).toBe(3);
  });

  it("抹消済みの登記の一覧は、件数（cancelled）と同じ数。乙区は権利者も読む", () => {
    expect(r.cancelledEntries).toEqual([
      { section: "甲区", rank: "2", annotation: null, purpose: "所有権移転", holder: null },
      { section: "乙区", rank: "1", annotation: null, purpose: "抵当権設定", holder: "株式会社架空銀行" },
    ]);
    expect(r.cancelledEntries.filter((e) => e.section === "甲区")).toHaveLength(r.cancelled.kouku);
    expect(r.cancelledEntries.filter((e) => e.section === "乙区")).toHaveLength(r.cancelled.otsuku);
  });

  it("下線を見られる入力なら underlineChecked は true（既定）", () => {
    expect(r.underlineChecked).toBe(true);
    expect(r.underlineDetected).toBe(true);
  });
});

describe("共有の持分・付記の抹消", () => {
  it("持分を全部移した共有者は「移転済み」（当時の持分つき）。残った人は今の所有者のまま", () => {
    const r = analyzeRegistryRights(
      marked(
        kouWith(`
┃１ │所有権保存 │平成１０年１月５日 │共有者 世田谷区架空一丁目２番３号 ┃
┃ │ │第１２３号 │ 持分２分の１ ┃
┃ │ │ │ 丙 山 花 子 ┃
┃ │ │ │ 世田谷区架空一丁目２番３号 ┃
┃ │ │ │ 持分２分の１ ┃
┃ │ │ │ 丙 山 太 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃２ │丙山太郎持分全部移転 │令和２年１月５日 │原因 令和２年１月５日売買 ┃
┃ │ │第４５６号 │共有者 世田谷区架空一丁目２番３号 ┃
┃ │ │ │ 持分２分の１ ┃
┃ │ │ │ 丁 田 三 郎 ┃`),
      ),
    );
    expect(r.currentOwners.map((o) => [o.name, o.share])).toEqual([
      ["丙山花子", "2分の1"],
      ["丁田三郎", "2分の1"],
    ]);
    expect(r.formerOwners).toEqual([{ rank: "1", name: "丙山太郎", share: "2分の1", reason: "transferred" }]);
  });

  it("同じ名前の別の人へ移っても、前の人を「移転済み」として残す（名前の一致で決めない）", () => {
    const r = analyzeRegistryRights(
      marked(
        kouWith(`
┃１ │所有権移転 │平成３年８月２日 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │第１１１１１号 │ 甲 野 一 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃２ │所有権移転 │令和２年１月５日 │原因 令和１年１２月１日相続 ┃
┃ │ │第４５６号 │所有者 世田谷区架空九丁目９番９号 ┃
┃ │ │ │ 甲 野 一 郎 ┃`),
      ),
    );
    expect(r.ownersConfirmed).toBe(true);
    expect(r.currentOwners).toEqual([{ name: "甲野一郎", address: "世田谷区架空九丁目９番９号", share: null }]);
    expect(r.formerOwners).toEqual([{ rank: "1", name: "甲野一郎", share: null, reason: "transferred" }]);
  });

  it("今の名義人の古い氏名が、別の過去の名義人と同じ名前でも、過去の名義人は消えない", () => {
    const r = analyzeRegistryRights(
      marked(
        kouWith(`
┃１ │所有権移転 │平成３年８月２日 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │第１１１１１号 │ 乙 川 二 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃２ │所有権移転 │令和６年６月２７日 │所有者 東京都目黒区架空二丁目１９番８号 ┃
┃ │ │第３３３３３号 │ 【乙 川 二 郎】 ┃
┃ ├────────────────┼───────────┼─────────────────────┨
┃付記１号 │２番登記名義人氏名変更 │令和７年８月８日 │原因 令和７年７月１日氏名変更 ┃
┃ │ │第４４４４４号 │氏名 丙 山 二 郎 ┃`),
      ),
    );
    expect(r.currentOwners.map((o) => o.name)).toEqual(["丙山二郎"]);
    expect(r.formerOwners).toEqual([
      { rank: "1", name: "乙川二郎", share: null, reason: "transferred" },
      { rank: "2", name: "乙川二郎", share: null, reason: "renamed" },
    ]);
  });

  it("持分の一部だけを移した人は、今の所有者のまま（過去の名義人にしない）", () => {
    const r = analyzeRegistryRights(
      marked(
        kouWith(`
┃１ │所有権移転 │平成３年８月２日 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │第１１１１１号 │ 甲 野 一 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃２ │所有権一部移転 │令和２年１月５日 │共有者 世田谷区架空一丁目２番３号 ┃
┃ │ │第４５６号 │ 持分３分の１ ┃
┃ │ │ │ 丁 田 三 郎 ┃`),
      ),
    );
    expect(r.currentOwners.map((o) => [o.name, o.share])).toEqual([
      ["甲野一郎", "3分の2"],
      ["丁田三郎", "3分の1"],
    ]);
    expect(r.formerOwners).toEqual([]);
  });

  it("主登記が抹消なら付記も一覧に出す（付記の番号つき）", () => {
    const r = analyzeRegistryRights(
      marked(
        otsuWith(`
┃【１】 │【根抵当権設定】 │【平成１年４月１１日】 │【極度額】 【金２，５３０万円】 ┃
┃ │ │【第１０００１号】 │【根抵当権者】 【千代田区架空一丁目４番５号】 ┃
┃ │ │ │ 【架 空 信 託 銀 行 株 式 会 社】 ┃
┃ ├────────────────┼───────────┼─────────────────────┨
┃【付記１号】 │【１番根抵当権変更】 │【平成３年９月１２日】 │【極度額】 【金３，０００万円】 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃２ │１番根抵当権抹消 │令和１年９月４日 │原因 令和１年９月４日解除 ┃`),
      ),
    );
    expect(r.cancelledEntries).toEqual([
      { section: "乙区", rank: "1", annotation: null, purpose: "根抵当権設定", holder: "架空信託銀行株式会社" },
      { section: "乙区", rank: "1", annotation: "1", purpose: "1番根抵当権変更", holder: null },
    ]);
  });
});

describe("判定できないとき・下線の情報が無いとき", () => {
  it("今の所有者を判定できなければ「移転済み」は決めない（抹消済みだけ出す・推測しない）", () => {
    const r = analyzeRegistryRights(
      marked(
        kouWith(`
┃１ │所有権移転 │平成３年８月２日 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │第１１１１１号 │ 甲 野 一 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃２ │戊田五郎持分全部移転 │令和２年１月５日 │共有者 世田谷区架空一丁目２番３号 ┃
┃ │ │第４５６号 │ 持分２分の１ ┃
┃ │ │ │ 丁 田 三 郎 ┃`),
      ),
    );
    expect(r.currentOwners).toEqual([]);
    expect(r.formerOwners).toEqual([]);
  });

  it("テキスト貼り付け（下線なし）でも「N番…抹消」から一覧を作る。印は「判定していない」", async () => {
    const text = DOC.trim().replace(/[【】]/g, "");
    const viaText = await summarizeRegistryRights({ pdf: null, text });
    expect(viaText?.underlineChecked).toBe(false);
    expect(viaText?.underlineDetected).toBe(false);
    expect(viaText?.cancelledEntries.map((e) => [e.section, e.rank])).toEqual([
      ["甲区", "2"],
      ["乙区", "1"],
    ]);
    // 下線が無いので、氏名変更の古い名前は「変更前の氏名」として拾える（付記から分かる）
    expect(viaText?.formerOwners.map((f) => f.reason)).toEqual(["cancelled", "transferred", "renamed"]);
    // analyze を直接呼ぶ既存の使い方（印を渡さない）は、今までどおり true
    expect(analyzeRegistryRights(plain(DOC)).underlineChecked).toBe(true);
  });
});

describe("名前を伏せる（権限の無い人への返事）", () => {
  const r = analyzeRegistryRights(
    marked(
      kouWith(`
┃１ │所有権移転 │平成３年８月２日 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │第１１１１１号 │ 甲 野 一 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃【２】 │【甲野一郎持分差押】 │【令和２年１月５日】 │【債権者】 【架空市】 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃３ │２番差押抹消 │令和３年１月５日 │原因 令和３年１月５日解除 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃４ │所有権移転 │令和６年６月２７日 │所有者 東京都目黒区架空二丁目１９番８号 ┃
┃ │ │第３３３３３号 │ 乙 川 二 郎 ┃`) + otsuWith(OTSU_ROWS),
    ),
  );

  it("過去の名義人の名前・権利者・目的の名前を外し、件数だけ残す", () => {
    expect(r.formerOwners.map((f) => f.name)).toEqual(["甲野一郎"]);
    const h = hideHistoryNames(r);
    expect(h.namesHidden).toBe(true);
    expect(h.formerOwners).toEqual([]);
    expect(h.formerOwnerCount).toBe(1);
    expect(h.cancelledEntries).toEqual([
      { section: "甲区", rank: "2", annotation: null, purpose: "(名義人)持分差押", holder: null },
      { section: "乙区", rank: "1", annotation: null, purpose: "抵当権設定", holder: null },
    ]);
    const hidden = JSON.stringify({ formerOwners: h.formerOwners, cancelledEntries: h.cancelledEntries });
    expect(hidden).not.toContain("甲野");
    expect(hidden).not.toContain("架空銀行");
    // 今の所有者など、ほかの項目は変えない。元の値も書き換えない
    expect(h.currentOwners).toEqual(r.currentOwners);
    expect(h.cancelled).toEqual(r.cancelled);
    expect(r.formerOwners).toHaveLength(1);
    expect(r.namesHidden).toBeUndefined();
  });

  it("maskPurpose は「持分」の前を丸ごと伏せる", () => {
    expect(maskPurpose("甲野一郎持分全部移転")).toBe("(名義人)持分全部移転");
    expect(maskPurpose("抵当権設定")).toBe("抵当権設定");
  });
});

// pdfjs の最初の読み込みは、全部のテストと並ぶと数秒かかることがある
describe("PDF から下線（図形の横線）を読む（テスト用に組み立てた PDF・架空の内容）", { timeout: 60_000 }, () => {
  it("線の真上の文字だけが下線ありになり、判定まで通る", async () => {
    const pdf = buildFixturePdf([DOC.trim()]);
    const lines = await extractStrikeLinesFromPdf(pdf);
    const row = lines.find((l) => l.text.includes("架空不動産株式会社"));
    expect(row).toBeDefined();
    const chars = Array.from(row!.text);
    const at = chars.indexOf("架");
    expect(row!.struck[at]).toBe(true);
    expect(row!.struck[chars.indexOf("┃")]).toBe(false);
    const plainRow = lines.find((l) => l.text.includes("甲 野 一 郎"))!;
    expect(plainRow.struck.some(Boolean)).toBe(false);

    const { rights, notJudged } = await summarizeRegistryRightsWithReason({ pdf, text: "" });
    expect(notJudged).toBeNull();
    expect(rights?.underlineChecked).toBe(true);
    expect(rights?.underlineDetected).toBe(true);
    expect(rights?.currentOwners.map((o) => o.name)).toEqual(["丙山二郎"]);
    expect(rights?.formerOwners).toEqual(analyzeRegistryRights(marked(DOC)).formerOwners);
    expect(rights?.cancelledEntries).toEqual(analyzeRegistryRights(marked(DOC)).cancelledEntries);
  });

  it("下線の無い PDF は「見たうえで下線が無かった」（判定していない、とは言わない）", async () => {
    const pdf = buildFixturePdf([DOC.trim().replace(/[【】]/g, "")]);
    const { rights } = await summarizeRegistryRightsWithReason({ pdf, text: "" });
    expect(rights?.underlineChecked).toBe(true);
    expect(rights?.underlineDetected).toBe(false);
  });

  it("ページの上限を超える PDF は判定せず、理由 page_limit を返す（途中までで判定しない）", async () => {
    const pages = Array.from({ length: REGISTRY_STRIKE_MAX_PAGES + 1 }, () => "┃ 架 空 ┃");
    const judged = await summarizeRegistryRightsWithReason({ pdf: buildFixturePdf(pages), text: "" });
    expect(judged).toEqual({ rights: null, notJudged: "page_limit" });
    expect(await summarizeRegistryRights({ pdf: buildFixturePdf(pages), text: "" })).toBeNull();
    // ちょうど上限なら読む
    const atLimit = Array.from({ length: REGISTRY_STRIKE_MAX_PAGES }, () => "┃ 架 空 ┃");
    expect((await summarizeRegistryRightsWithReason({ pdf: buildFixturePdf(atLimit), text: "" })).notJudged).toBeNull();
  });

  it("PDF として読めないものは failed（例外の中身は返さない）", async () => {
    const judged = await summarizeRegistryRightsWithReason({ pdf: Buffer.from("not a pdf"), text: "" });
    expect(judged).toEqual({ rights: null, notJudged: "failed" });
  });
});
