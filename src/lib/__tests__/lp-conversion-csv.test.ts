import { describe, it, expect } from "vitest";
import { buildGoogleAdsConversionCsv, parseConversionRange, type ConversionSourceRow } from "../sale-dm-letter/conversion-csv";
import { alignStageAtToSubmitted, checkStageAt, formatJstSeconds, parseJstLocalInput, toJstLocalInput } from "../sale-dm-letter/inquiry-stage";

// Google 広告のオフラインコンバージョン用 CSV と段階の日時(2026-12-20 発注者)。

const ALL = { from: null, toExclusive: null };
const row = (over: Partial<ConversionSourceRow> = {}): ConversionSourceRow => ({
  gclid: "Cj0KCQ_abc", appraisedAt: null, mediationAt: null, closedAt: null, ...over,
});
const HEAD = "Parameters:TimeZone=Asia/Tokyo\r\nGoogle Click ID,Conversion Name,Conversion Time\r\n";

describe("buildGoogleAdsConversionCsv", () => {
  it("段階ごとに1行(査定実施→媒介契約→成約の順)・日本時間の yyyy-MM-dd HH:mm:ss・BOM なし", () => {
    const r = buildGoogleAdsConversionCsv([row({
      appraisedAt: new Date("2026-12-01T15:30:00.000Z"),
      mediationAt: new Date("2026-12-03T00:00:01.000Z"),
      closedAt: new Date("2026-12-20T14:59:59.000Z"),
    })], ALL);
    expect(r.csv).toBe(HEAD +
      "Cj0KCQ_abc,査定実施,2026-12-02 00:30:00\r\n" +
      "Cj0KCQ_abc,媒介契約,2026-12-03 09:00:01\r\n" +
      "Cj0KCQ_abc,成約,2026-12-20 23:59:59\r\n");
    expect(r.csv.charCodeAt(0)).not.toBe(0xfeff);
    expect(r).toMatchObject({ rowCount: 3, inquiryCount: 1 });
  });
  it("gclid が無い・規則外(前からある形を確かめずに保存した値)・段階が無い申込は出さない", () => {
    const r = buildGoogleAdsConversionCsv([
      row({ gclid: null, closedAt: new Date("2026-12-01T00:00:00Z") }),
      row({ gclid: "090-1234-5678", closedAt: new Date("2026-12-01T00:00:00Z") }),
      row({ gclid: "a@b.c", closedAt: new Date("2026-12-01T00:00:00Z") }),
      row({}),
    ], ALL);
    expect(r.csv).toBe(HEAD);
    expect(r).toMatchObject({ rowCount: 0, inquiryCount: 0 });
  });
  it("数式で始まる値は無害化する(先頭 - の印は ' を付ける)・カンマや引用符は囲む", () => {
    const r = buildGoogleAdsConversionCsv([row({ gclid: "-2+3", appraisedAt: new Date("2026-12-01T00:00:00Z") })], ALL);
    // "-2+3" は許可リスト外(+)=出ない。許可リスト内で - から始まるものだけ確かめる。
    expect(r.rowCount).toBe(0);
    const r2 = buildGoogleAdsConversionCsv([row({ gclid: "-abc", appraisedAt: new Date("2026-12-01T00:00:00Z") })], ALL);
    expect(r2.csv).toContain("'-abc,査定実施,");
    for (const line of r2.csv.split("\r\n").slice(2).filter(Boolean)) {
      for (const cell of line.split(",")) expect(cell).not.toMatch(/^[=+\-@\t\r＝＋－＠]/);
    }
  });
  it("型に無い項目(氏名・電話など)を混ぜて渡しても出ない", () => {
    const leaky = { ...row({ closedAt: new Date("2026-12-01T00:00:00Z") }), name: "山田太郎", phone: "09012345678", email: "t@example.com", propertyAddress: "世田谷区1-2-3" };
    const r = buildGoogleAdsConversionCsv([leaky as ConversionSourceRow], ALL);
    for (const v of ["山田太郎", "09012345678", "t@example.com", "世田谷区"]) expect(r.csv).not.toContain(v);
    expect(r.csv.split("\r\n")[1].split(",")).toHaveLength(3);
  });
  it("期間で絞る(始めを含み・終わりは含まない)", () => {
    const rows = [row({ appraisedAt: new Date("2026-11-30T14:59:59Z"), closedAt: new Date("2026-11-30T15:00:00Z") })];
    const p = parseConversionRange("2026-12-01", "2026-12-01");
    if (!p.ok) throw new Error("range");
    const r = buildGoogleAdsConversionCsv(rows, p.range);
    expect(r.csv).toBe(HEAD + "Cj0KCQ_abc,成約,2026-12-01 00:00:00\r\n");
  });
});

describe("parseConversionRange", () => {
  it("空は絞らない・日本時間の日付・存在しない日付や逆順は断る", () => {
    expect(parseConversionRange(null, "")).toEqual({ ok: true, range: { from: null, toExclusive: null }, from: null, to: null });
    const p = parseConversionRange("2026-12-01", "2026-12-31");
    expect(p).toEqual({ ok: true, range: { from: new Date("2026-11-30T15:00:00Z"), toExclusive: new Date("2026-12-31T15:00:00Z") }, from: "2026-12-01", to: "2026-12-31" });
    for (const [f, t] of [["2026-02-30", null], ["20261201", null], ["2026-12-31", "2026-12-01"], ["<x>", null]] as const) {
      expect(parseConversionRange(f, t).ok).toBe(false);
    }
  });
});

describe("段階の日時", () => {
  const sub = new Date("2026-12-01T00:00:00Z");
  const now = new Date("2026-12-20T00:00:00Z");
  it("申込より前・今より先(10分を超える)は断る", () => {
    expect(checkStageAt(new Date("2026-11-30T23:59:59Z"), sub, now)).toEqual({ ok: false, reason: "before_submitted" });
    expect(checkStageAt(new Date("2026-12-20T00:11:00Z"), sub, now)).toEqual({ ok: false, reason: "future" });
    expect(checkStageAt(sub, sub, now)).toEqual({ ok: true });
    // 画面の日時は分まで: 申込と同じ分なら申込の日時に合わせる(秒の差だけで断らない)。分が違えばそのまま(1分前は断る)。
    const subSec = new Date("2026-12-01T01:00:42.500Z");
    const sameMinute = new Date("2026-12-01T01:00:00.000Z");
    expect(checkStageAt(sameMinute, subSec, now)).toEqual({ ok: false, reason: "before_submitted" });
    expect(alignStageAtToSubmitted(sameMinute, subSec)).toEqual(subSec);
    expect(checkStageAt(alignStageAtToSubmitted(sameMinute, subSec), subSec, now)).toEqual({ ok: true });
    const minuteBefore = new Date("2026-12-01T00:59:00.000Z");
    expect(alignStageAtToSubmitted(minuteBefore, subSec)).toEqual(minuteBefore);
    expect(checkStageAt(alignStageAtToSubmitted(minuteBefore, subSec), subSec, now)).toEqual({ ok: false, reason: "before_submitted" });
    const later = new Date("2026-12-01T01:01:00.000Z");
    expect(alignStageAtToSubmitted(later, subSec)).toEqual(later);
    expect(alignStageAtToSubmitted(subSec, subSec)).toEqual(subSec);
    expect(checkStageAt(new Date("2026-12-20T00:09:00Z"), sub, now)).toEqual({ ok: true });
  });
  it("画面の日時入力は日本時間として読む・往復で同じ・存在しない日付は null", () => {
    const d = parseJstLocalInput("2026-12-05T09:30");
    expect(d?.toISOString()).toBe("2026-12-05T00:30:00.000Z");
    expect(toJstLocalInput(d!)).toBe("2026-12-05T09:30");
    expect(formatJstSeconds(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01 00:00:00");
    for (const v of ["2026-02-30T10:00", "2026-12-05 09:30", "2026-12-05T24:00", ""]) expect(parseJstLocalInput(v)).toBeNull();
  });
});
