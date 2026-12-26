import { describe, expect, it } from "vitest";
import { computeDealCalc } from "../../calc/deal-calc";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_BROKER, EMPTY_SNAPSHOT } from "../../schemas";
import { DEFAULT_PROPERTY_KINDS } from "../../constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "../../rate-tables";
import { DEFAULT_FUNDING_INPUTS } from "../../funding-schema";
import { DEFAULT_BUSINESS_INPUTS } from "../../business-schema";
import { resolveDealSettings } from "../../settings";
import type { DealPartyView, DealView } from "../../view";
import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import type { BusinessDocContext } from "../business/common";
import { STATEMENT_ROOMS_MAX } from "../business/settlement-statement";
import { settlementRooms } from "../../calc/settlement-rooms";
import { businessDocOf } from "../registry";

const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const party = (p: Partial<DealPartyView> & Pick<DealPartyView, "id" | "role" | "name">): DealPartyView => ({
  partyType: "individual", representative: null, address: null, phone: null, shareNum: null, shareDen: null, isSelf: false, sortOrder: 0, version: 1, ...p,
});
const SELLER = party({ id: "p-seller", role: "seller", name: "架空 一郎", address: "架空県架空市1-1" });
const BUYER = party({ id: "p-buyer", role: "buyer", name: "架空 花子" });
const deal: DealView = {
  id: "d", dealNo: "2026-0010", name: "試験", businessType: "brokerage", tradeSide: "both", status: "contracted",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "unit", hasOc: false,
  contractAt: "2026-04-30T15:00:00.000Z", contractPlace: null, settlementAt: "2026-06-30T01:00:00.000Z", settlementPlace: "架空銀行 架空支店",
  price: 30_000_000, buildingTax: null, deposit: 1_500_000, taxRateBp: 1000,
  propertySnapshot: { ...EMPTY_SNAPSHOT, buildingName: "試験マンション<b>", roomNo: "201", address: "架空県架空市2-2" },
  counterpartyBroker: EMPTY_BROKER, assessments: { rows: [], landRatioBp: 10000 }, costs: DEFAULT_COSTS,
  settlementTerms: { ...DEFAULT_TERMS, taxInputMode: "total", fixedAssetTax: 100_000, cityPlanningTax: 20_000, managementFee: 15_000, repairReserve: 5_000 },
  leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "", parties: [SELLER, BUYER],
  fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
const company: CompanyProfile = { nameJa: "架空不動産株式会社", license: "", tel: "", fax: "", email: "", hp: "", address: "架空県架空市3-3" };
const SEAL = "data:image/png;base64,c2VhbA==";
const ctx = (d: DealView = deal, extra: Partial<BusinessDocContext> = {}): BusinessDocContext => ({
  deal: d, calc: computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-25"), settings: resolveDealSettings(null),
  company, rateRows, today: "2026-10-25", logo: null, seal: SEAL, ...extra,
});
const doc = (key: string) => businessDocOf(key)!;

const lease = (room: string | null, rent: number, deposit: number) => ({
  room, tenant: "架空 借太", contractType: "ordinary" as const, period: null, rent, commonFee: 5_000, parking: 0, other: 0, deposit, arrears: false, arrearsAmount: 0, manager: null,
});
const oc = (leases: DealView["leases"], extra: Partial<DealView> = {}): DealView => ({ ...deal, propertyKind: "house", hasOc: true, leases, ...extra });

const rent = (c: BusinessDocContext) => c.calc.settlement.rows.find((r) => r.key === "rent")!;
const build = (c: BusinessDocContext) => doc("settlement_statement").build(c, {});

describe("精算書: 部屋ごとの内訳(OC・2026-12-27)", () => {
  const leases = [lease("101", 80_000, 160_000), lease(null, 71_111, 70_000), lease("201", 65_003, 0)];
  it("部屋ごとの精算額の合計は、精算書の賃料の合計と1円もずれない(端数は最後の部屋)", () => {
    for (const day of ["01", "07", "15", "29", "30"]) {
      const c = ctx(oc(leases, { settlementAt: `2026-06-${day}T01:00:00.000Z` }));
      const rooms = settlementRooms(c.deal.leases, c.calc.settlement);
      expect(rooms.reduce((a, r) => a + (r.share ?? 0), 0)).toBe(rent(c).sellerToBuyer);
      expect(rooms.every((r) => (r.share ?? -1) >= 0)).toBe(true);
    }
  });
  it("PDF と Excel に出す。部屋が空なら「○件目」・賃借人の名前は出さない・合計は変わらない", () => {
    const c = ctx(oc(leases));
    const out = build(c);
    expect(out.html).toContain("部屋ごとの内訳");
    expect(out.html).toContain("<td>2件目</td>");
    expect(out.html).not.toContain("架空 借太");
    expect(JSON.stringify(out.rows)).not.toContain("架空 借太");
    expect(out.rows.find((r) => r.label === "101 月額")?.value).toBe(85_000);
    expect(out.rows.find((r) => r.label === "101 預り敷金")?.value).toBe(160_000);
    expect(out.rows.find((r) => r.label === "合計(売主→買主)")?.value).toBe(rent(c).sellerToBuyer);
    expect(out.htmlWithoutDetails).toBeDefined();
    expect(out.htmlWithoutDetails).not.toContain("部屋ごとの内訳");
  });
  it("賃料の精算額を手で直していれば、部屋ごとの精算額は出さない(月額と敷金だけ)", () => {
    const out = build(ctx(oc(leases, { overrides: { "settlement.rent": 12_345 } })));
    expect(out.html).toContain("部屋ごとの内訳");
    expect(out.html).not.toContain("賃料等の精算額");
    expect(out.rows.some((r) => r.label.endsWith("賃料等の精算額"))).toBe(false);
  });
  it("OC でない・1部屋だけ・月額も敷金も 0 の部屋は出さない", () => {
    for (const d of [deal, { ...deal, leases }, oc(leases.slice(0, 1)), oc([leases[0], { ...lease("102", 0, 0), commonFee: 0 }])]) {
      const out = build(ctx(d));
      expect(out.html).not.toContain("部屋ごとの内訳");
      expect(out.rows.some((r) => r.label === "部屋ごとの内訳")).toBe(false);
      expect(out.htmlWithoutDetails).toBeUndefined();
    }
  });
  it("部屋が上限より多ければ PDF には出さず、Excel には全部入れる", () => {
    const out = build(ctx(oc(Array.from({ length: STATEMENT_ROOMS_MAX + 1 }, (_, i) => lease(String(i + 1), 50_000, 0)))));
    expect(out.html).not.toContain("部屋ごとの内訳");
    expect(out.rows.filter((r) => r.label.endsWith(" 月額"))).toHaveLength(STATEMENT_ROOMS_MAX + 1);
  });
});
