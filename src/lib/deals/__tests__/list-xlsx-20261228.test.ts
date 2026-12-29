import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import { buildDealListXlsx, dealListFilterText, dealListXlsxRow, DEAL_LIST_XLSX_HEAD, type DealListScheduleItem } from "../list-xlsx";
import { DEFAULT_PROPERTY_KINDS } from "../constants";
import type { DealView } from "../view";
import type { DealCalc } from "../calc/deal-calc";

// すべて架空の値(実在の名前・住所ではない)。
const party = (role: string, name: string) => ({ role, name }) as DealView["parties"][number];
const deal = (over: Partial<DealView> = {}): DealView => ({
  dealNo: "2026-0001", name: "2026-0001", businessType: "brokerage", tradeSide: "seller", status: "contracted",
  propertyKind: "unit", price: 42_800_000, deposit: 4_280_000,
  contractAt: "2026-11-20T01:00:00.000Z", settlementAt: "2026-12-25T15:30:00.000Z",
  propertySnapshot: { buildingName: "試験マンション", roomNo: "302", address: "東京都試験区試験町一丁目", propertyTypeLabel: "区分" },
  parties: [party("seller", "試験 売主A"), party("seller", "試験 売主B"), party("buyer", "試験 買主C"), party("tenant", "試験 賃借人")],
  ...over,
} as DealView);
const calc = (incl: number | null): DealCalc => ({ brokerage: incl === null ? null : { incl } } as DealCalc);
const item = (label: string, dueDate: string, completed = false, excluded = false): DealListScheduleItem => ({ label, dueDate, completed, excluded });
const row = (d: DealView, c = calc(1_478_400), schedule: DealListScheduleItem[] = [], today = "2026-12-20") =>
  dealListXlsxRow({ deal: d, calc: c, kinds: DEFAULT_PROPERTY_KINDS, assigneeName: "担当A", schedule, today });

describe("取引の一覧の Excel の1行", () => {
  it("物件・当事者・金額・日付(日本時間)・決済までの日数", () => {
    const r = row(deal());
    expect(r).toMatchObject({
      dealNo: "2026-0001", propertyName: "試験マンション 302", address: "東京都試験区試験町一丁目", kind: "区分マンション",
      tradeForm: "仲介（売主側）", sellers: "試験 売主A、試験 売主B", buyers: "試験 買主C",
      price: 42_800_000, deposit: 4_280_000, balance: 38_520_000,
      // 決済は UTC 12/25 15:30 = 日本時間 12/26。
      contractOn: "2026-11-20", settlementOn: "2026-12-26", daysToSettlement: 6, assignee: "担当A", status: "契約済",
    });
  });
  it("仲介手数料は、当社が受け取る相手の列だけ(売主側=売主・両手=両方・買取再販=どちらも空)", () => {
    expect(row(deal())).toMatchObject({ brokerageSeller: 1_478_400, brokerageBuyer: null });
    expect(row(deal({ tradeSide: "buyer" }))).toMatchObject({ brokerageSeller: null, brokerageBuyer: 1_478_400 });
    expect(row(deal({ tradeSide: "both" }))).toMatchObject({ brokerageSeller: 1_478_400, brokerageBuyer: 1_478_400 });
    expect(row(deal({ businessType: "resale", tradeSide: null }))).toMatchObject({ brokerageSeller: null, brokerageBuyer: null, tradeForm: "買取再販" });
    // 手数料がまだ出ない取引(売買価格が空など)は空。
    expect(row(deal(), calc(null))).toMatchObject({ brokerageSeller: null, brokerageBuyer: null });
  });
  it("空の欄は空のまま(残代金は両方あるときだけ・種別は設定に無ければ物件の種別の文字)", () => {
    const r = row(deal({ price: null, contractAt: null, settlementAt: null, propertyKind: null, parties: [], propertySnapshot: { buildingName: null, roomNo: null, address: null, propertyTypeLabel: "土地" } as DealView["propertySnapshot"] }));
    expect(r).toMatchObject({ propertyName: "", address: "", kind: "土地", sellers: "", buyers: "", balance: null, contractOn: null, settlementOn: null, daysToSettlement: null });
  });
  it("段取り: 対象外は数えない・済／全部・期限が過ぎた数・次の期限・まだの作業の名前", () => {
    const r = row(deal(), calc(null), [
      item("精算書を作成", "2026-12-19"), item("決済・引渡し", "2026-12-26"), item("司法書士に依頼", "2026-11-21", true),
      item("火災保険の解約", "2026-12-19", false, true), item("鍵をそろえる", "2026-12-25"),
    ]);
    expect(r).toMatchObject({ scheduleProgress: "1／4", scheduleOverdue: 1, scheduleNextDue: "2026-12-19", scheduleOpen: "精算書を作成、鍵をそろえる、決済・引渡し" });
    // 期限が今日のものは、過ぎたうちに入れない。
    expect(row(deal(), calc(null), [item("今日の作業", "2026-12-20")]).scheduleOverdue).toBe(0);
    // 作った時点で期限が過ぎていた項目は、過ぎたうちに入れない(段取りの画面と同じ)。まだの作業・次の期限には入る。
    const pre = row(deal(), calc(null), [{ ...item("前からの作業", "2026-11-01"), preIntroduction: true }, item("精算書を作成", "2026-12-19")]);
    expect(pre).toMatchObject({ scheduleProgress: "0／2", scheduleOverdue: 1, scheduleNextDue: "2026-11-01", scheduleOpen: "前からの作業、精算書を作成" });
    // 段取りが無い取引は空(0 件とは書かない)。
    expect(row(deal())).toMatchObject({ scheduleProgress: "", scheduleOverdue: null, scheduleNextDue: null, scheduleOpen: "" });
  });
  it("まだの作業が多いときは8つまで並べて「ほか n 件」", () => {
    const many = Array.from({ length: 11 }, (_, i) => item(`作業${i + 1}`, `2026-12-${String(i + 10).padStart(2, "0")}`));
    const r = row(deal(), calc(null), many);
    expect(r.scheduleOpen.split("、")).toHaveLength(9);
    expect(r.scheduleOpen.endsWith("ほか3件")).toBe(true);
  });
});

describe("絞り込みの1行", () => {
  it("何で絞ったかを書く・絞っていなければその旨", () => {
    expect(dealListFilterText({})).toBe("絞り込み　なし（すべての取引）");
    expect(dealListFilterText({ status: "contracted", businessType: "resale", assignee: "me", q: "試験" }))
      .toBe("絞り込み　状態: 契約済　／　事業区分: 買取再販　／　自分の担当だけ　／　探す言葉: 試験");
  });
});

describe("取引の一覧の Excel", () => {
  it("4行目が見出し・5行目から1行1取引・金額は数・日付は Excel の日付・文字は式にならない", async () => {
    const evil = deal({ dealNo: "2026-0002", propertySnapshot: { buildingName: "=1+1", roomNo: null, address: "+試験", propertyTypeLabel: null } as DealView["propertySnapshot"], parties: [party("seller", "@試験")] });
    const buf = await buildDealListXlsx({
      rows: [row(deal(), calc(1_478_400), [item("精算書を作成", "2026-12-19")]), row(evil, calc(null))],
      today: "2026-12-20", filterText: "絞り込み　なし（すべての取引）", creator: "試験株式会社",
    });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    const ws = wb.getWorksheet("取引の一覧")!;
    expect(String(ws.getCell("A2").value)).toContain("作成日 2026-12-20　／　2件");
    expect(ws.getCell("A3").value).toBe("絞り込み　なし（すべての取引）");
    expect((ws.getRow(4).values as unknown[]).slice(1)).toEqual([...DEAL_LIST_XLSX_HEAD]);
    expect(DEAL_LIST_XLSX_HEAD).toHaveLength(22);
    const r5 = ws.getRow(5);
    expect(r5.getCell(1).value).toBe("2026-0001");
    expect(r5.getCell(8).value).toBe(42_800_000);
    expect(r5.getCell(10).value).toBe(38_520_000);
    expect((r5.getCell(12).value as Date).toISOString().slice(0, 10)).toBe("2026-12-26");
    expect(r5.getCell(12).numFmt).toBe("yyyy/mm/dd");
    expect(r5.getCell(13).value).toBe(6);
    expect(r5.getCell(14).value).toBe(1_478_400);
    expect(r5.getCell(15).value).toBeNull();
    expect(r5.getCell(18).value).toBe("0／1");
    expect(r5.getCell(19).value).toBe(1);
    expect(r5.getCell(21).value).toBe("精算書を作成");
    const r6 = ws.getRow(6);
    for (const c of [2, 3, 6]) {
      expect(typeof r6.getCell(c).value).toBe("string");
      expect(r6.getCell(c).formula).toBeUndefined();
    }
    expect(r6.getCell(2).value).toBe("=1+1");
    expect(ws.autoFilter).toBe("A4:V6");
  });
});
