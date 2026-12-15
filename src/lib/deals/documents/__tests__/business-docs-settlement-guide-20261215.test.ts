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
import { businessDocOf } from "../registry";
import { paymentRows } from "../../payments";
import { brokerageDueOf, customerBadgeOf } from "../../brokerage-paid";
import { costsSchema } from "../../schemas";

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

/**
 * 残金決済のご案内に仲介手数料の金額とお支払い先・契約時に受け取った仲介手数料・当社の顧客の札(2026-12-15 発注者)。
 * 見本の deal は仲介・両手。
 */
const ACC = { bankName: "見本銀行", branchName: "本店", accountType: "ordinary" as const, accountNumber: "1234567", accountHolder: "ミホン タロウ" };
const SELF_ACC = { ...ACC, bankName: "自社銀行" };
const withSelf = { settings: { ...resolveDealSettings(null), bankAccount: SELF_ACC } };
const transfer = { method: "transfer" as const, account: ACC };
const transferEmpty = { method: "transfer" as const, account: EMPTY_BANK_ACCOUNT };
const cash = { method: "cash" as const, account: EMPTY_BANK_ACCOUNT };
const FEE = 1_056_000; // 3,000万円の上限(3%+6万円)+消費税10%
const BUYER_O = { payee: null, belongings: null };
const SELLER_O = { costs: [], receiveTo: null, belongings: null };
const paidDeal = (seller: number | null, buyer: number | null, d: DealView = deal): DealView => ({ ...d, costs: { ...d.costs, brokeragePaid: { seller, buyer } } });

describe("どの取引に仲介手数料を出すか(当社の顧客=取引態様)", () => {
  const cases: [string, Partial<DealView>, boolean, boolean][] = [
    ["両手", { tradeSide: "both" }, true, true],
    ["売主側", { tradeSide: "seller" }, false, true],
    ["買主側", { tradeSide: "buyer" }, true, false],
    ["取引態様が空", { tradeSide: null }, false, false],
    ["買取再販(当社が払う側)", { businessType: "resale", tradeSide: null }, false, false],
  ];
  for (const [name, patch, buyerShown, sellerShown] of cases) {
    it(name, () => {
      const c = ctx({ ...deal, ...patch } as DealView);
      const b = doc("settlement_guide").build(c, BUYER_O).html;
      const s = doc("settlement_guide_seller").build(c, doc("settlement_guide_seller").defaults(c).values).html;
      expect(b.includes("仲介手数料のお支払い")).toBe(buyerShown);
      expect(s.includes("仲介手数料の<br>お支払い先")).toBe(sellerShown);
      expect("brokeragePayee" in doc("settlement_guide").defaults(c).values).toBe(buyerShown);
      expect("brokeragePayee" in doc("settlement_guide_seller").defaults(c).values).toBe(sellerShown);
    });
  }
  it("取引態様が空の仲介の取引は、出す前の確認に「取引態様」を出す(買取再販は出さない)", () => {
    expect(doc("settlement_guide").missing(ctx({ ...deal, tradeSide: null }))).toContain("取引態様");
    expect(doc("settlement_guide_seller").missing(ctx({ ...deal, tradeSide: null }))).toContain("取引態様");
    expect(doc("settlement_guide").missing(ctx())).not.toContain("取引態様");
    expect(doc("settlement_guide").missing(ctx({ ...deal, businessType: "resale", tradeSide: null }))).not.toContain("取引態様");
  });
  it("当事者の欄の札: 取引態様から当社の顧客/他社の顧客(仲介でない・空なら出さない)", () => {
    expect(customerBadgeOf({ businessType: "brokerage", tradeSide: "seller" }, "seller")).toBe("ours");
    expect(customerBadgeOf({ businessType: "brokerage", tradeSide: "seller" }, "buyer")).toBe("theirs");
    expect(customerBadgeOf({ businessType: "brokerage", tradeSide: "both" }, "buyer")).toBe("ours");
    expect(customerBadgeOf({ businessType: "brokerage", tradeSide: null }, "buyer")).toBeNull();
    expect(customerBadgeOf({ businessType: "resale", tradeSide: null }, "seller")).toBeNull();
    expect(customerBadgeOf({ businessType: "brokerage", tradeSide: "both" }, "agent")).toBeNull();
  });
});

describe("仲介手数料のお支払い先の初めの値(お金の受け渡しの仲介手数料の行)", () => {
  const payee = (key: "settlement_guide" | "settlement_guide_seller", d: DealView, extra = {}) => doc(key).defaults(ctx(d, extra)).values.brokeragePayee;
  it("振込・口座あり=その口座", () => {
    expect(payee("settlement_guide", { ...deal, payments: { brokerageBuyer: transfer } })).toBe("見本銀行 本店 普通 1234567 名義 ミホン タロウ");
    expect(payee("settlement_guide_seller", { ...deal, payments: { brokerageSeller: transfer } })).toBe("見本銀行 本店 普通 1234567 名義 ミホン タロウ");
  });
  it("振込・口座が空=取引の設定の自社の口座/自社の口座も空=当日までにご案内", () => {
    expect(payee("settlement_guide", { ...deal, payments: { brokerageBuyer: transferEmpty } }, withSelf)).toContain("自社銀行");
    expect(payee("settlement_guide", { ...deal, payments: { brokerageBuyer: transferEmpty } })).toBe("(当日までにご案内いたします)");
  });
  it("現金=現金で・未定=当日までにご案内(残金の書き方と同じ)", () => {
    expect(payee("settlement_guide", { ...deal, payments: { brokerageBuyer: cash } })).toBe("現金でお支払いください(お振込みは不要です)");
    expect(payee("settlement_guide_seller", deal)).toBe("(当日までにご案内いたします)");
  });
  it("前の版の控え(brokeragePayee が無い)でも発行でき、初めの値で出す・空にしたら当日までにご案内", () => {
    const c = ctx({ ...deal, payments: { brokerageBuyer: transfer } });
    expect(doc("settlement_guide").options.parse(BUYER_O)).toEqual(BUYER_O);
    expect(doc("settlement_guide").build(c, BUYER_O).html).toContain("見本銀行 本店 普通 1234567");
    const cleared = doc("settlement_guide").build(c, { ...BUYER_O, brokeragePayee: null });
    expect(cleared.html).toContain("<td class=\"payee\">(当日までにご案内いたします)</td>");
    expect(doc("settlement_guide_seller").options.parse(SELLER_O)).toEqual(SELLER_O);
  });
  it("発行の小窓で直した値が書類と記録の行に出る(エスケープする)", () => {
    const c = ctx();
    const b = doc("settlement_guide").build(c, { ...BUYER_O, brokeragePayee: "架空信金 <本店>" });
    expect(b.html).toContain("架空信金 &lt;本店&gt;");
    expect(b.rows).toContainEqual({ label: "仲介手数料のお支払い先", value: "架空信金 <本店>" });
    expect(b.rows).toContainEqual({ label: "仲介手数料(税込)", value: FEE });
    const s = doc("settlement_guide_seller").build(c, { ...SELLER_O, brokeragePayee: "現金で" });
    expect(s.html).toContain("<td class=\"payee\">現金で</td>");
    expect(s.rows).toContainEqual({ label: "仲介手数料のお支払い先", value: "現金で" });
  });
});

describe("契約時に受け取った仲介手数料(金額・費用のタブ)", () => {
  it("保存の形: 無い前の取引も読める・相手ごとに null=無・額=有", () => {
    expect(costsSchema.parse(DEFAULT_COSTS).brokeragePaid).toBeUndefined();
    expect(costsSchema.parse({ ...DEFAULT_COSTS, brokeragePaid: { seller: 528_000, buyer: null } }).brokeragePaid).toEqual({ seller: 528_000, buyer: null });
    expect(() => costsSchema.parse({ ...DEFAULT_COSTS, brokeragePaid: { seller: -1, buyer: null } })).toThrow();
  });
  it("決済時にもらう額=総額−受け取った額(受け取る相手でない側の値は使わない)", () => {
    const calcOf = (d: DealView) => ctx(d).calc;
    const d = paidDeal(528_000, null);
    expect(brokerageDueOf(d, calcOf(d), "seller")).toEqual({ total: FEE, paid: 528_000, due: 528_000 });
    expect(brokerageDueOf(d, calcOf(d), "buyer")).toEqual({ total: FEE, paid: null, due: FEE });
    const sellerOnly = paidDeal(null, 500_000, { ...deal, tradeSide: "seller" });
    expect(brokerageDueOf(sellerOnly, calcOf(sellerOnly), "buyer")).toBeNull();
    const over = paidDeal(FEE + 1, null);
    expect(brokerageDueOf(over, calcOf(over), "seller")?.due).toBe(0);
  });
  it("お金の受け渡しの行の金額も決済時にもらう額・名前に受取分を除くと添える", () => {
    const d = paidDeal(null, 528_000);
    const rows = paymentRows(d, ctx(d).calc);
    expect(rows.find((r) => r.key === "brokerageBuyer")).toMatchObject({ label: "仲介手数料(買主・契約時の受取分を除く)", amount: 528_000 });
    expect(rows.find((r) => r.key === "brokerageSeller")).toMatchObject({ label: "仲介手数料(売主)", amount: FEE });
  });
  it("買主様: 総額・お支払い済み・当日お支払いいただく額を出し、当日分を合計に足す", () => {
    const d = { ...paidDeal(null, 528_000), costs: { ...paidDeal(null, 528_000).costs, registrationFee: 450_000 } };
    const c = ctx(d);
    const out = doc("settlement_guide").build(c, { ...BUYER_O, registrationFee: 450_000 });
    const pay = c.calc.settlement.paymentAtSettlement!;
    expect(out.html).toContain('<tr><th style="width:58%">仲介手数料(税込)</th><td class="num">1,056,000円</td></tr>');
    expect(out.html).toContain('<tr><th>お支払い済み(契約時)</th><td class="num">-528,000円</td></tr>');
    expect(out.html).toContain('<tr class="total"><th>当日お支払いいただく額</th><td class="num">528,000円</td></tr>');
    expect(out.html).toContain("当日ご用意いただく金額の合計(決済時のお支払額+登記費用+仲介手数料の当日分)");
    expect(out.html).toContain(`${(pay + 450_000 + 528_000).toLocaleString("ja-JP")}円`);
    expect(out.rows).toContainEqual({ label: "当日ご用意いただく金額の合計", value: pay + 450_000 + 528_000 });
    expect(out.rows).toContainEqual({ label: "仲介手数料の当日分", value: 528_000 });
  });
  it("買主様: 受け取りが無ければ総額だけ(当日分の行は出さない)・登記費用が空でも仲介手数料だけを足した合計を出す", () => {
    const c = ctx();
    const out = doc("settlement_guide").build(c, BUYER_O);
    expect(out.html).not.toContain("お支払い済み(契約時)");
    expect(out.html).toContain("当日ご用意いただく金額の合計(決済時のお支払額+仲介手数料の当日分)");
    expect(out.rows).toContainEqual({ label: "当日ご用意いただく金額の合計", value: c.calc.settlement.paymentAtSettlement! + FEE });
  });
  it("売主様: 諸費用の初めの値は残りの額「仲介手数料(税込・残り)」・注記に元の額と受け取った額", () => {
    const c = ctx(paidDeal(528_000, null));
    const values = doc("settlement_guide_seller").defaults(c).values;
    expect((values.costs as { label: string; amount: number }[])[0]).toEqual({ label: "仲介手数料(税込・残り)", amount: 528_000 });
    const out = doc("settlement_guide_seller").build(c, values);
    expect(out.html).toContain("仲介手数料 1,056,000円のうち、契約時にお受け取り済みの 528,000円を除いた額です。");
    expect(out.rows).toContainEqual({ label: "仲介手数料のお受け取り済み(契約時)", value: 528_000 });
    // 受け取りが無い取引は今までどおり
    expect((doc("settlement_guide_seller").defaults(ctx()).values.costs as { label: string }[])[0].label).toBe("仲介手数料(税込)");
  });
});

describe("1ページに収める並べ方(この2種類だけ)", () => {
  it("この2種類だけの class(sg)・字の大きさは普通の書類と同じ(小さくするのは2ページになるときだけ・2026-12-15 発注者)", () => {
    for (const [key, o] of [["settlement_guide", BUYER_O], ["settlement_guide_seller", SELLER_O]] as const) {
      const out = doc(key).build(ctx(), o) as { html: string; compactHtml?: string };
      expect(out.html).toContain('<div class="sg">');
      expect(out.compactHtml).toBeUndefined();
      expect(out.html).not.toContain("sg tight");
      expect(out.html).not.toMatch(/\.sg[^{]*\{[^}]*font-size/);
    }
    // ほかの書類には付けない
    expect(doc("settlement_guide_parties").build(ctx(), doc("settlement_guide_parties").defaults(ctx()).values).html).not.toContain('class="sg');
  });
  it("持ち物は「・」付きの箇条(売主様=2列・買主様=1列)・24行まで", () => {
    const b = doc("settlement_guide").build(ctx(), { ...BUYER_O, belongings: "A\n\nB" }).html;
    expect(b).toContain('<ul class="items one"><li>A</li><li>B</li></ul>');
    const s = doc("settlement_guide_seller").build(ctx(), { ...SELLER_O, belongings: "A\nB" }).html;
    expect(s).toContain('<ul class="items"><li>A</li><li>B</li></ul>');
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `x${i}`).join("\n");
    expect(() => doc("settlement_guide").options.parse({ ...BUYER_O, belongings: lines(24) })).not.toThrow();
    expect(() => doc("settlement_guide").options.parse({ ...BUYER_O, belongings: lines(25) })).toThrow("24行まで");
    expect(() => doc("settlement_guide_seller").options.parse({ ...SELLER_O, belongings: lines(25) })).toThrow("24行まで");
  });
  it("決済日時と決済場所を1行に・会社欄は住所と TEL を1行に", () => {
    const out = doc("settlement_guide").build(ctx(), BUYER_O).html;
    expect(out).toMatch(/<th style="width:16%">決済日時<\/th><td style="width:30%">[^<]+<\/td><th style="width:16%">決済場所<\/th><td>架空銀行 架空支店<\/td>/);
    const withTel = doc("settlement_guide").build(ctx(deal, { company: { ...company, tel: "03-0000-0000", fax: "03-0000-0001" } }), BUYER_O).html;
    expect(withTel).toContain("<div>架空県架空市3-3 / TEL 03-0000-0000 / FAX 03-0000-0001</div>");
  });
});
