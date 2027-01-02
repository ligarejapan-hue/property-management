import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import DealPartiesPanel from "../deal-parties-panel";
import { computeDealCalc } from "@/lib/deals/calc/deal-calc";
import { paymentRows } from "@/lib/deals/payments";
import { partyBodyFromForm, partyFormFromView } from "@/lib/deals/forms";
import { DEFAULT_COSTS, DEFAULT_TERMS, EMPTY_BROKER, EMPTY_SNAPSHOT } from "@/lib/deals/schemas";
import { DEFAULT_PROPERTY_KINDS } from "@/lib/deals/constants";
import { INITIAL_RATE_TABLES, type RateTableRow } from "@/lib/deals/rate-tables";
import { DEFAULT_FUNDING_INPUTS } from "@/lib/deals/funding-schema";
import { DEFAULT_BUSINESS_INPUTS } from "@/lib/deals/business-schema";
import type { DealPartyView, DealView } from "@/lib/deals/view";

/**
 * 当事者の「自社」の印を画面で外せる(2027-01-02 実機確認)。
 * 買取再販(仕入)を仲介に変えて買主を個人に直しても、印が残って「お金の受け渡し」が「当社 → 当社」のままだった。中身はすべて架空。
 */
const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const party = (p: Partial<DealPartyView> & Pick<DealPartyView, "id" | "role" | "name">): DealPartyView => ({
  partyType: "individual", representative: null, address: null, phone: null, shareNum: null, shareDen: null, isSelf: false, sortOrder: 0, version: 1, ...p,
});
const SELLER = party({ id: "s", role: "seller", name: "架空 一郎" });
const STALE_BUYER = party({ id: "b", role: "buyer", name: "架空 花子", isSelf: true });
const deal: DealView = {
  id: "d", dealNo: "2026-0012", name: "試験", businessType: "brokerage", tradeSide: "both", status: "considering",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "unit", hasOc: false,
  contractAt: "2026-04-30T15:00:00.000Z", contractPlace: null, settlementAt: "2026-06-30T01:00:00.000Z", settlementPlace: null,
  price: 30_000_000, buildingTax: null, deposit: 1_500_000, taxRateBp: 1000,
  propertySnapshot: EMPTY_SNAPSHOT, counterpartyBroker: EMPTY_BROKER, assessments: { rows: [], landRatioBp: 10000 },
  costs: DEFAULT_COSTS, settlementTerms: DEFAULT_TERMS, leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "",
  parties: [SELLER, STALE_BUYER], fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
const rowsOf = (d: DealView) => paymentRows(d, computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-25"));
const fromTo = (d: DealView, key: string) => { const r = rowsOf(d).find((x) => x.key === key)!; return `${r.from} → ${r.to}`; };

describe("当事者の「自社」の印", () => {
  it("一覧: 印の付いた当事者に「自社」の札が出る(付いていることが見える)", () => {
    const html = renderToStaticMarkup(<DealPartiesPanel deal={deal} selfParty={null} canOpenProperty={false} onSaved={async () => {}} />);
    expect(html.match(/>自社<\/span>/g)?.length).toBe(1);
    const clean = renderToStaticMarkup(<DealPartiesPanel deal={{ ...deal, parties: [SELLER, { ...STALE_BUYER, isSelf: false }] }} selfParty={null} canOpenProperty={false} onSaved={async () => {}} />);
    expect(clean).not.toContain(">自社</span>");
  });
  it("編集の欄: 「自社」のチェックがあり、入力の isSelf を切り替える", () => {
    const src = readFileSync("src/components/deals/deal-parties-panel.tsx", "utf8").replace(/\r\n/g, "\n");
    expect(src).toContain('<input type="checkbox" checked={form.isSelf} onChange={(e) => set("isSelf", e.target.checked)} aria-label="自社(当社が当事者)"');
  });
  it("保存の中身: 印を外した入力は isSelf=false を送る(開いたときは今の印のまま)", () => {
    const form = partyFormFromView(STALE_BUYER);
    expect(form.isSelf).toBe(true);
    expect(partyBodyFromForm(form).isSelf).toBe(true);
    expect(partyBodyFromForm({ ...form, isSelf: false }).isSelf).toBe(false);
  });
  it("お金の受け渡し: 印が残ると買主が「当社」・外すと「買主」に戻る", () => {
    expect(fromTo(deal, "balance")).toBe("当社 → 売主");
    expect(fromTo({ ...deal, parties: [SELLER, { ...STALE_BUYER, isSelf: false }] }, "balance")).toBe("買主 → 売主");
  });
});
