import { describe, expect, it } from "vitest";
import { computeDealCalc } from "../../calc/deal-calc";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_BANK_ACCOUNT, EMPTY_BROKER, EMPTY_SNAPSHOT } from "../../schemas";
import { DEFAULT_PROPERTY_KINDS } from "../../constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "../../rate-tables";
import { DEFAULT_FUNDING_INPUTS } from "../../funding-schema";
import { DEFAULT_BUSINESS_INPUTS } from "../../business-schema";
import { resolveDealSettings } from "../../settings";
import type { DealPartyView, DealView } from "../../view";
import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import type { BusinessDocContext } from "../business/common";
import { BUSINESS_DOCS, businessDocOf } from "../registry";

const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const party = (p: Partial<DealPartyView> & Pick<DealPartyView, "id" | "role" | "name">): DealPartyView => ({
  partyType: "individual", representative: null, address: null, phone: null, shareNum: null, shareDen: null, isSelf: false, sortOrder: 0, version: 1, ...p,
});
const SELLER = party({ id: "p-seller", role: "seller", name: "架空 一郎", address: "架空県架空市1-1" });
const BUYER = party({ id: "p-buyer", role: "buyer", name: "架空 花子", address: "架空県架空市4-4" });
const AGENT = party({ id: "p-agent", role: "agent", name: "架空 次郎", address: "架空県架空市5-5" });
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
const company: CompanyProfile = { nameJa: "架空不動産株式会社", license: "", tel: "03-0000-0000", fax: "", email: "", hp: "", address: "架空県架空市3-3" };
const SEAL = "data:image/png;base64,c2VhbA==";
const ctx = (d: DealView = deal): BusinessDocContext => ({
  deal: d, calc: computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-25"),
  settings: { ...resolveDealSettings(null), bankAccount: { bankName: "架空銀行", branchName: "本店", accountType: "ordinary", accountNumber: "1234567", accountHolder: "カクウフドウサン" } },
  company, rateRows, today: "2026-10-25", logo: null, seal: SEAL,
});
const doc = (key: string) => businessDocOf(key)!;
const KEY = "settlement_guide_seller";
const brokerDeal: DealView = {
  ...deal, businessType: "brokerage", tradeSide: "seller",
  costs: { ...DEFAULT_COSTS, cancellationFee: 50_000, surveyFee: 300_000, others: [{ label: "引越し費用", amount: 100_000 }] },
};

describe("残金決済のご案内(売主様)", () => {
  it("決済の書類の、買主あてのご案内のすぐ後ろに出る", () => {
    const keys = BUSINESS_DOCS.map((d) => d.key);
    expect(keys.indexOf(KEY)).toBe(keys.indexOf("settlement_guide") + 1);
    expect(doc(KEY).label).toBe("残金決済のご案内(売主様)");
    expect(doc(KEY).group).toBe("settlement");
    expect(doc(KEY).applies(ctx())).toBe(true);
  });

  it("諸費用の初期値は取引の費用(仲介手数料は売主側・両手の仲介だけ)", () => {
    const c = ctx(brokerDeal);
    const fee = c.calc.brokerage!.incl;
    expect(fee).toBeGreaterThan(0);
    expect(doc(KEY).defaults(c).values.costs).toEqual([
      { label: "仲介手数料(税込)", amount: fee }, { label: "抵当権などの抹消費用", amount: 50_000 },
      { label: "測量費", amount: 300_000 },
    ]);
    // 買主側の仲介・買取再販では仲介手数料を入れない
    expect((doc(KEY).defaults(ctx({ ...brokerDeal, tradeSide: "buyer" })).values.costs as { label: string }[]).map((r) => r.label)).not.toContain("仲介手数料(税込)");
    expect(doc(KEY).defaults(ctx()).values.costs).toEqual([]);
  });

  it("費用のその他の行は、お金の受け渡しで払う人を「売主」にした行だけ入れる(11-19 発注者「業務委託費が売主の案内に入るのはおかしい」)", () => {
    const costsOf = (d: DealView) => (doc(KEY).defaults(ctx(d)).values.costs as { label: string }[]).map((r) => r.label);
    const withPayer = (kind: "seller" | "self" | "undecided") =>
      ({ ...brokerDeal, payments: { others: { 引越し費用: { method: "cash" as const, account: EMPTY_BANK_ACCOUNT, payer: { kind, name: null } } } } });
    expect(costsOf(brokerDeal)).not.toContain("引越し費用");
    expect(costsOf(withPayer("seller"))).toContain("引越し費用");
    expect(costsOf(withPayer("self"))).not.toContain("引越し費用");
    expect(costsOf(withPayer("undecided"))).not.toContain("引越し費用");
    // 前の形(from)の「売主」は初期値のままか見分けられない → 入れない
    const legacy = { ...brokerDeal, payments: { others: { 引越し費用: { method: "cash" as const, account: EMPTY_BANK_ACCOUNT, from: { kind: "seller" as const, name: null } } } } };
    expect(costsOf(legacy)).not.toContain("引越し費用");
  });

  it("残代金+精算金−諸費用=当日のお受取額(決済時のお支払額から諸費用を引く)", () => {
    const c = ctx(brokerDeal);
    const costs = [{ label: "抵当権などの抹消費用", amount: 50_000 }, { label: "測量費", amount: 300_000 }];
    const out = doc(KEY).build(c, { costs, receiveTo: null, belongings: null });
    const pay = c.calc.settlement.paymentAtSettlement!;
    const net = pay - 350_000;
    expect(out.html).toContain("架空 一郎 様");
    expect(out.html).toContain("諸費用");
    expect(out.html).toContain("測量費");
    expect(out.html).toContain(`${net.toLocaleString("ja-JP")}円`);
    expect(out.rows).toContainEqual({ label: "当日のお受取額", value: net });
    expect(out.rows).toContainEqual({ label: "諸費用の合計", value: 350_000 });
  });

  it("抹消のご案内の初期値: 謄本に担保が残っているか、取引に抹消費用があれば入れる", () => {
    const reg = (n: number): BusinessDocContext => ({ ...ctx(), registry: { activeRights: n, caution: null } });
    expect(doc(KEY).defaults(reg(2)).values.cancellationNotice).toBe(true);
    expect(doc(KEY).defaults(reg(0)).values.cancellationNotice).toBe(false);
    expect(doc(KEY).defaults(ctx()).values.cancellationNotice).toBe(false);
    expect(doc(KEY).defaults(ctx(brokerDeal)).values.cancellationNotice).toBe(true);
    // 抹消があるときは、お持ちいただくものにも抹消の書類を足す
    expect(doc(KEY).defaults(reg(2)).values.belongings).toContain("抹消");
    expect(doc(KEY).defaults(reg(0)).values.belongings).not.toContain("抹消");
  });

  it("抹消のご案内: 金額の行があれば「内訳のとおり」・無ければ「司法書士よりご案内」・外せば出さない", () => {
    const c = ctx(brokerDeal);
    const withRow = doc(KEY).build(c, { costs: [{ label: "抵当権などの抹消費用", amount: 50_000 }], receiveTo: null, belongings: null, cancellationNotice: true });
    expect(withRow.html).toContain("抵当権などの抹消について");
    expect(withRow.html).toContain("諸費用の内訳");
    expect(withRow.html).not.toContain("司法書士よりご案内いたします");
    expect(withRow.rows).toContainEqual({ label: "抵当権などの抹消のご案内", value: "あり(金額は諸費用の内訳)" });
    const noRow = doc(KEY).build(c, { costs: [{ label: "測量費", amount: 300_000 }], receiveTo: null, belongings: null, cancellationNotice: true });
    expect(noRow.html).toContain("抵当権などの抹消について");
    expect(noRow.html).toContain("司法書士よりご案内いたします");
    expect(noRow.rows).toContainEqual({ label: "抵当権などの抹消のご案内", value: "あり(金額は司法書士よりご案内)" });
    for (const o of [{ costs: [], receiveTo: null, belongings: null, cancellationNotice: false }, { costs: [], receiveTo: null, belongings: null }]) {
      const off = doc(KEY).build(c, o);
      expect(off.html).not.toContain("抵当権などの抹消について");
      expect(off.rows.map((r) => r.label)).not.toContain("抵当権などの抹消のご案内");
    }
  });

  it("出す前の確認と、選ぶものの形(諸費用の行は14行まで=1ページに入る数・金額は0以上の整数・2026-12-15 前は30行)", () => {
    expect(doc(KEY).missing(ctx({ ...deal, settlementPlace: null, parties: [] }))).toEqual(["決済場所", "売主"]);
    const o = doc(KEY).options;
    expect(() => o.parse({ costs: [{ label: "x", amount: -1 }], receiveTo: null, belongings: null })).toThrow();
    expect(() => o.parse({ costs: [{ label: "x", amount: 1.5 }], receiveTo: null, belongings: null })).toThrow();
    expect(() => o.parse({ costs: Array.from({ length: 15 }, () => ({ label: "x", amount: 1 })), receiveTo: null, belongings: null })).toThrow("諸費用は14行までにしてください");
    expect(() => o.parse({ costs: Array.from({ length: 14 }, () => ({ label: "x", amount: 1 })), receiveTo: null, belongings: null })).not.toThrow();
    // 費用のその他が上限(20行)なら、初期値は 23 行=そのままでは出せない(小窓でまとめるよう知らせる・business-docs-section)。
    const others = Array.from({ length: 20 }, (_, i) => ({ label: `費用${i}`, amount: 1 }));
    const sellerPays = Object.fromEntries(others.map((o) => [o.label, { method: "cash" as const, account: EMPTY_BANK_ACCOUNT, payer: { kind: "seller" as const, name: null } }]));
    const full = ctx({ ...brokerDeal, costs: { ...brokerDeal.costs, others }, payments: { others: sellerPays } });
    const values = doc(KEY).defaults(full).values;
    expect((values.costs as unknown[]).length).toBe(23);
    expect(() => o.parse(values)).toThrow();
    expect(o.parse({ costs: [], receiveTo: null, belongings: null })).toEqual({ costs: [], receiveTo: null, belongings: null });
  });
});
