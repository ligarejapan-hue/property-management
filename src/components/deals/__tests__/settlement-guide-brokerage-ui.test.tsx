import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import DealMoneyPanel from "../deal-money-panel";
import DealPartiesPanel from "../deal-parties-panel";
import { computeDealCalc } from "@/lib/deals/calc/deal-calc";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_BROKER, EMPTY_SNAPSHOT } from "@/lib/deals/schemas";
import { DEFAULT_PROPERTY_KINDS } from "@/lib/deals/constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "@/lib/deals/rate-tables";
import { DEFAULT_FUNDING_INPUTS } from "@/lib/deals/funding-schema";
import { DEFAULT_BUSINESS_INPUTS } from "@/lib/deals/business-schema";
import type { DealPartyView, DealView } from "@/lib/deals/view";

/** 契約時に受け取った仲介手数料のスイッチ・当社の顧客の札・発行の小窓(2026-12-15 発注者)。 */
const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const party = (p: Partial<DealPartyView> & Pick<DealPartyView, "id" | "role" | "name">): DealPartyView => ({
  partyType: "individual", representative: null, address: null, phone: null, shareNum: null, shareDen: null, isSelf: false, sortOrder: 0, version: 1, ...p,
});
const deal: DealView = {
  id: "d", dealNo: "2026-0010", name: "試験", businessType: "brokerage", tradeSide: "both", status: "contracted",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "unit", hasOc: false,
  contractAt: "2026-04-30T15:00:00.000Z", contractPlace: null, settlementAt: "2026-06-30T01:00:00.000Z", settlementPlace: "架空銀行 架空支店",
  price: 30_000_000, buildingTax: null, deposit: 1_500_000, taxRateBp: 1000,
  propertySnapshot: EMPTY_SNAPSHOT, counterpartyBroker: EMPTY_BROKER, assessments: { rows: [], landRatioBp: 10000 },
  costs: { ...DEFAULT_COSTS, brokeragePaid: { seller: 528_000, buyer: null } },
  settlementTerms: DEFAULT_TERMS, leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "",
  parties: [party({ id: "s", role: "seller", name: "架空 一郎" }), party({ id: "b", role: "buyer", name: "架空 花子" })],
  fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
const money = (d: DealView) => renderToStaticMarkup(
  <DealMoneyPanel deal={d} calc={computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-25")} onSaved={async () => {}} />,
);

describe("金額・費用: 契約時に受け取った仲介手数料", () => {
  it("両手は売主から・買主からの2つのスイッチ。「有」なら受け取った額の欄と決済時に受け取る額", () => {
    const html = money(deal);
    expect(html).toContain('aria-label="契約時に受け取った仲介手数料(売主から)の有無"');
    expect(html).toContain('aria-label="契約時に受け取った仲介手数料(買主から)の有無"');
    expect(html).toMatch(/aria-checked="true"[^>]*aria-label="契約時に受け取った仲介手数料\(売主から\)の有無"/);
    expect(html).toMatch(/aria-checked="false"[^>]*aria-label="契約時に受け取った仲介手数料\(買主から\)の有無"/);
    expect(html).toContain('aria-label="契約時に受け取った仲介手数料(売主から)"');
    expect(html).not.toContain('aria-label="契約時に受け取った仲介手数料(買主から)"');
    expect(html).toContain("528,000円");
    expect(html).toContain("1,056,000円−528,000円");
  });
  it("売主側なら売主からだけ・取引態様が空や買取再販なら出さない", () => {
    const seller = money({ ...deal, tradeSide: "seller" });
    expect(seller).toContain("(売主から)の有無");
    expect(seller).not.toContain("(買主から)の有無");
    expect(money({ ...deal, tradeSide: null })).not.toContain("契約時に受け取った仲介手数料");
    expect(money({ ...deal, businessType: "resale", tradeSide: null })).not.toContain("契約時に受け取った仲介手数料");
  });
  it("保存: 「無」は null・額が無い/総額より多いときは保存しない・受け取る相手でない側の値は残す", () => {
    const src = readFileSync("src/components/deals/deal-money-panel.tsx", "utf8");
    expect(src).toContain("if (!f.on) { paidOut[side] = null; continue; }");
    expect(src).toContain("の額を数字で入れてください。保存していません。");
    expect(src).toContain("より多いです。保存していません。");
    expect(src).toContain("brokeragePaid: paidOut,");
  });
});

describe("当事者の欄: 当社の顧客/他社の顧客の札(取引態様から・案X)", () => {
  const parties = (d: DealView) => renderToStaticMarkup(
    <DealPartiesPanel deal={d} selfParty={null} canOpenProperty={false} onSaved={async () => {}} />,
  );
  it("売主側=売主が当社の顧客・買主は他社の顧客", () => {
    const html = parties({ ...deal, tradeSide: "seller" });
    expect(html).toMatch(/架空 一郎[\s\S]*?当社の顧客/);
    expect(html).toMatch(/架空 花子[\s\S]*?他社の顧客/);
  });
  it("両手は両方とも当社の顧客・取引態様が空なら札を出さない", () => {
    expect(parties(deal).match(/当社の顧客/g)?.length).toBe(2);
    expect(parties({ ...deal, tradeSide: null })).not.toMatch(/当社の顧客|他社の顧客/);
  });
});

describe("発行の小窓(残金決済のご案内)", () => {
  const src = readFileSync("src/components/deals/business-docs-section.tsx", "utf8").replace(/\r\n/g, "\n");
  it("仲介手数料のお支払い先の欄は、初めの値に入っているときだけ・説明文つき", () => {
    expect(src).toContain('const showBrokeragePayee = settlementGuide && "brokeragePayee" in doc.defaults;');
    expect(src).toContain("初めは「お金の受け渡し」の仲介手数料の払い方と口座が入ります。");
    expect(src.match(/\{showBrokeragePayee && <BrokeragePayeeField/g)?.length).toBe(2);
  });
  it("前の版の控え(欄が無い)なら初めの値を送る", () => {
    expect(src).toContain("values.brokeragePayee === undefined ? doc.defaults.brokeragePayee : values.brokeragePayee");
  });
  it("上限を超えたら出せない(諸費用14行・持ち物24行)・知らせを出す", () => {
    expect(src).toContain("|| tooMany.length > 0");
    expect(src).toContain("このままでは1ページに入りません");
    expect(src).toContain("costRows.length < SELLER_COST_ROWS_MAX");
  });
});
