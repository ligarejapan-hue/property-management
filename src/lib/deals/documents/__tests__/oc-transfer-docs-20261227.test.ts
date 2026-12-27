import { describe, expect, it } from "vitest";
import { computeDealCalc } from "../../calc/deal-calc";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_BROKER, EMPTY_SNAPSHOT, type Lease } from "../../schemas";
import { DEFAULT_PROPERTY_KINDS } from "../../constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "../../rate-tables";
import { DEFAULT_FUNDING_INPUTS } from "../../funding-schema";
import { DEFAULT_BUSINESS_INPUTS } from "../../business-schema";
import { resolveDealSettings } from "../../settings";
import type { DealPartyView, DealView } from "../../view";
import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import ExcelJS from "exceljs";
import { buildValuesXlsx } from "../business/values-xlsx";
import { rentRollTotals } from "../../calc/rent-roll";
import { dealDocumentTitle } from "../issue";
import type { BusinessDocContext } from "../business/common";
import { businessDocOf } from "../registry";

const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const party = (p: Partial<DealPartyView> & Pick<DealPartyView, "id" | "role" | "name">): DealPartyView => ({
  partyType: "individual", representative: null, address: null, phone: null, shareNum: null, shareDen: null, isSelf: false, sortOrder: 0, version: 1, ...p,
});
const SELLER = party({ id: "p-seller", role: "seller", name: "架空 一郎", address: "架空県架空市1-1" });
const BUYER = party({ id: "p-buyer", role: "buyer", name: "架空 花子", address: "架空県架空市4-4" });
const AGENT = party({ id: "p-agent", role: "agent", name: "架空 次郎", address: "架空県架空市5-5" });
const lease = (l: Partial<Lease>): Lease => ({
  room: "101", tenant: "架空 三郎", contractType: "ordinary", period: "2025-04〜2027-03", rent: 80_000, commonFee: 5_000, parking: 0, other: 0,
  deposit: 160_000, arrears: false, arrearsAmount: 0, manager: "架空管理", ...l,
});
const deal: DealView = {
  id: "d", dealNo: "2026-0011", name: "試験", businessType: "resale", tradeSide: null, status: "contracted",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "building", hasOc: false,
  contractAt: "2026-04-30T15:00:00.000Z", contractPlace: null, settlementAt: "2026-06-30T01:00:00.000Z", settlementPlace: "架空銀行 架空支店",
  price: 50_000_000, buildingTax: null, deposit: 2_000_000, taxRateBp: 1000,
  propertySnapshot: { ...EMPTY_SNAPSHOT, buildingName: "試験ハイツ<b>", address: "架空県架空市2-2" },
  counterpartyBroker: EMPTY_BROKER, assessments: { rows: [], landRatioBp: 10000 }, costs: DEFAULT_COSTS,
  settlementTerms: { ...DEFAULT_TERMS, taxInputMode: "total", fixedAssetTax: 100_000, cityPlanningTax: 20_000 },
  leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "", parties: [SELLER, BUYER, AGENT],
  fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
const OC: DealView = {
  ...deal, hasOc: true,
  leases: [lease({}), lease({ room: "102", tenant: null, rent: 0, commonFee: 0, deposit: 0 }), lease({ room: "201", tenant: "架空 四郎", arrears: true, arrearsAmount: 80_000 })],
};
const company: CompanyProfile = { nameJa: "架空不動産株式会社", license: "", tel: "03-0000-0000", fax: "", email: "", hp: "", address: "架空県架空市3-3" };
const SEAL = "data:image/png;base64,c2VhbA==";
const ctx = (d: DealView = deal): BusinessDocContext => ({
  deal: d, calc: computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-25"),
  settings: { ...resolveDealSettings(null), bankAccount: { bankName: "架空銀行", branchName: "本店", accountType: "ordinary", accountNumber: "1234567", accountHolder: "カクウフドウサン" } },
  company, rateRows, today: "2026-10-25", logo: null, seal: SEAL,
});
const doc = (key: string) => businessDocOf(key)!;

const ROLL: DealView = {
  ...OC,
  leases: [
    lease({ area: 25.5, layout: "1K", movedInOn: "2025-04-01", guarantor: "架空保証" }),
    lease({ room: "102", tenant: null, rent: 0, commonFee: 0, deposit: 0, assumedRent: 90_000 }),
    lease({ room: "201", tenant: "架空 四郎", arrears: true, arrearsAmount: 80_000 }),
    lease({ room: null, tenant: null, rent: 0, commonFee: 0, deposit: 0 }),
  ],
};

describe("レントロール", () => {
  it("現況は入居中だけ・満室時は空室の想定賃料を足す・見込みの無い空室は数を知らせる", () => {
    expect(rentRollTotals(ROLL.leases)).toEqual({
      rooms: 4, occupied: 2, currentMonthly: 170_000, currentAnnual: 2_040_000, fullMonthly: 260_000, fullAnnual: 3_120_000, occupancyBp: 5000, noEstimate: 1,
    });
    // 想定賃料が無ければ、空室に入っている月額。0 を入れた想定賃料は 0 のまま。
    expect(rentRollTotals([lease({ tenant: null })]).fullMonthly).toBe(85_000);
    expect(rentRollTotals([lease({ tenant: null, assumedRent: 0 })])).toMatchObject({ fullMonthly: 0, noEstimate: 0, currentMonthly: 0 });
    expect(rentRollTotals([]).occupancyBp).toBeNull();
  });
  it("初めは賃借人の名前を出さない(PDF にも Excel にも)。付けたときだけ出し、版を分ける", () => {
    const def = doc("rent_roll");
    const c = ctx(ROLL);
    expect(def.defaults(c).values).toEqual({ showTenant: false });
    const off = def.build(c, { showTenant: false });
    expect(off.html).toContain("入居中");
    expect(JSON.stringify(off)).not.toContain("架空 三郎");
    expect(JSON.stringify(off)).not.toContain("架空 四郎");
    const on = def.build(c, { showTenant: true });
    expect(on.html).toContain("架空 三郎");
    expect(on.table?.rows[0][3]).toBe("架空 三郎");
    expect(def.variantOf!({ showTenant: false })).toBe("default");
    expect(def.variantOf!({ showTenant: true })).toBe("with_tenant");
    expect(dealDocumentTitle("rent_roll", "with_tenant")).toBe("レントロール(賃借人名入り)");
  });
  it("広さ・入居日・保証会社・想定賃料・合計を出す。部屋が空なら「○件目」", () => {
    const { html, rows } = doc("rent_roll").build(ctx(ROLL), { showTenant: false });
    for (const s of ["25.50㎡", "1K", "2025/04/01", "架空保証", "90,000円", "4件目", "50.00%(2/4室)", "想定賃料の入っていない空室が1室あり", "A4 landscape"]) expect(html, s).toContain(s);
    expect(rows.find((r) => r.label === "満室時の年収")?.value).toBe(3_120_000);
    expect(rows.find((r) => r.label === "預り敷金の合計")?.value).toBe(320_000);
    expect(doc("rent_roll").blocking(ctx({ ...OC, leases: [] }))).toEqual(["賃貸条件"]);
  });
  it("Excel の2枚目に部屋ごとの表(金額は円・広さは数のまま・文字は数式にならない)", async () => {
    const d = { ...ROLL, leases: [lease({ room: "=1+1", area: 25.5 })] };
    const out = doc("rent_roll").build(ctx(d), { showTenant: false });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await buildValuesXlsx({ title: "レントロール", dealNo: "x", issuedOn: "2026-12-27", rows: out.rows, issuerName: "x", table: out.table }) as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("部屋ごと")!;
    expect(ws.getCell("A1").value).toBe("部屋");
    expect(ws.getCell("A2").value).toBe("=1+1");
    expect(ws.getCell("A2").type).toBe(ExcelJS.ValueType.String);
    expect(ws.getCell("C2").value).toBe(25.5);
    expect(ws.getCell("C2").numFmt ?? "General").toBe("General");
    expect(ws.getCell("H2").value).toBe(80_000);
    expect(ws.getCell("H2").numFmt).toContain("#,##0");
  });
});

describe("管理会社への通知", () => {
  const opts = { changeOn: "2026-06-30", payee: null };
  it("管理会社ごとに1枚・その会社の部屋だけ・賃借人の名前は出さない・押印の欄は空欄", () => {
    const d = { ...OC, leases: [lease({}), lease({ room: "102", manager: "架空管理B" }), lease({ room: "201" }), lease({ room: "202", manager: null })] };
    const { html, rows } = doc("manager_change_notice").build(ctx(d), opts);
    expect(html.match(/page-break-before:always/g)?.length).toBe(1);
    expect(html).toContain("架空管理 御中");
    expect(html).toContain("架空管理B 御中");
    expect(html).toContain("101・201");
    expect(html).not.toContain("・202");
    expect(html).not.toContain("<td>202</td>");
    expect(html).not.toContain("架空 三郎");
    expect(html).not.toContain(SEAL);
    expect(html).toContain("2026年6月30日");
    expect(rows).toContainEqual({ label: "架空管理B", value: "102" });
    expect(doc("manager_change_notice").missing(ctx(d))).toEqual(["管理会社(202。この部屋は通知に載りません)"]);
  });
  it("管理会社がどの部屋にも無ければ、宛名を空けて1枚(全部の部屋)", () => {
    const d = { ...OC, leases: [lease({ manager: null }), lease({ room: "102", manager: null })] };
    const { html } = doc("manager_change_notice").build(ctx(d), opts);
    expect(html).toContain("101・102");
    expect(html).not.toContain("page-break-before");
    expect(doc("manager_change_notice").missing(ctx(d))).toEqual(["管理会社"]);
    expect(doc("manager_change_notice").defaults(ctx(d)).values).toEqual({ changeOn: "2026-06-30", payee: null });
  });
});

describe("敷金の引継ぎ確認書", () => {
  it("合計は精算書の敷金と同じ・精算の方法は設定どおり・賃借人の名前は出さない", () => {
    for (const mode of ["offset", "separate"] as const) {
      const c = ctx({ ...OC, settlementTerms: { ...OC.settlementTerms, depositMode: mode } });
      const { html, rows } = doc("deposit_handover").build(c, {});
      expect(rows.find((r) => r.label === "合計")?.value).toBe(320_000);
      if (mode === "offset") expect(c.calc.settlement.depositRow?.sellerToBuyer).toBe(320_000);
      expect(html).toContain(mode === "offset" ? "残代金から差し引く方法" : "残代金とは別に");
      expect(html).not.toContain("架空 三郎");
      expect(html).not.toContain("<td>102</td>");
      expect(html.match(/class="sign-line"/g)?.length).toBe(2);
    }
  });
  it("敷金が1つも無ければ出せない", () => {
    expect(doc("deposit_handover").blocking(ctx({ ...OC, leases: [lease({ deposit: 0 })] }))).toEqual(["預り敷金(賃貸条件)"]);
  });
});
