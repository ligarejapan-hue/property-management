import { describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { pdfPageCount } from "../business/pdf-pages";
import { isChromiumAvailable } from "@/lib/sales-sheet/output";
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
 * 残金決済のご案内の3種類が、見本の取引で本当に A4 1ページになるか(2026-12-15 発注者「1ページにまとめて」)。
 * PDF を作れる所(ブラウザと本番と同じ書体 BIZ UD のある所)でだけ動く。GitHub の自動テストには無いので飛ばす。
 * 手元で動かすとき: PDF_TEST_CHANNEL=msedge(入っているブラウザを使う)。
 */
const CHANNEL = process.env.PDF_TEST_CHANNEL;
const CAN_RENDER = !!CHANNEL || isChromiumAvailable();
const ACC = { bankName: "見本銀行", branchName: "本店", accountType: "ordinary" as const, accountNumber: "1234567", accountHolder: "ミホン タロウ" };
const transfer = { method: "transfer" as const, account: ACC };
const OTHER = (method: "cash" | "transfer") => ({ method, account: EMPTY_BANK_ACCOUNT, payer: { kind: "seller" as const, name: null }, to: { kind: "other" as const, name: null } });
const lease = { room: "101", tenant: "架空 三郎", contractType: "ordinary" as const, period: "2025-04〜2027-03", rent: 80_000, commonFee: 5_000, parking: 0, other: 0, deposit: 160_000, arrears: false, arrearsAmount: 0, manager: "架空管理" };
// 見本の取引: 仲介・両手/精算金あり/敷金承継あり/登記費用あり/抹消あり/諸費用5行/持ち物は初めの値。
const SAMPLE: DealView = {
  ...deal, hasOc: true, leases: [lease],
  costs: {
    ...DEFAULT_COSTS, scrivener: { name: "架空司法書士事務所", address: null, tel: "03-0000-0002", staff: "架空" },
    registrationFee: 450_000, cancellationFee: 30_000, surveyFee: 300_000,
    others: [{ label: "印紙代", amount: 10_000 }, { label: "残置物の撤去費用", amount: 120_000 }],
    brokeragePaid: { seller: 528_000, buyer: 528_000 },
  },
  payments: {
    balance: transfer, settlement: { method: "with_balance", account: EMPTY_BANK_ACCOUNT }, brokerageSeller: transfer, brokerageBuyer: transfer,
    others: { 印紙代: OTHER("cash"), 残置物の撤去費用: OTHER("transfer") },
  },
};
const COMPANY: CompanyProfile = { nameJa: "架空不動産株式会社", license: "宅地建物取引業 架空県知事(1)第00000号", tel: "03-0000-0000", fax: "03-0000-0001", email: "", hp: "", address: "架空県架空市3-3-3 架空ビル5階" };

async function pagesOf(htmls: string[]): Promise<number[]> {
  const browser = await chromium.launch(CHANNEL ? { channel: CHANNEL } : {});
  try {
    const page = await browser.newPage();
    const out: number[] = [];
    for (const h of htmls) {
      await page.setContent(h, { waitUntil: "load" });
      out.push(pdfPageCount(new Uint8Array(await page.pdf({ preferCSSPageSize: true, printBackground: true }))));
    }
    return out;
  } finally {
    await browser.close();
  }
}

describe("残金決済のご案内の3種類が1ページ(実際の PDF)", () => {
  it.skipIf(!CAN_RENDER)("見本の取引で、仲介手数料の表あり(両手)/なし(買取再販)とも1ページ", async () => {
    const htmls: string[] = [];
    for (const d of [SAMPLE, { ...SAMPLE, businessType: "resale", tradeSide: null } as DealView]) {
      const c = ctx(d, { company: COMPANY, registry: { activeRights: 1 } } as Partial<BusinessDocContext>);
      for (const key of ["settlement_guide", "settlement_guide_seller", "settlement_guide_parties"]) {
        htmls.push(doc(key).build(c, doc(key).defaults(c).values).html);
      }
    }
    expect(htmls[0]).toContain("仲介手数料のお支払い");
    expect(htmls[3]).not.toContain("仲介手数料のお支払い");
    expect(await pagesOf(htmls)).toEqual([1, 1, 1, 1, 1, 1]);
  }, 120_000);
  it.skipIf(!CAN_RENDER)("上限ちょうど(売主様: 諸費用14行/持ち物24行)なら、普通の形か1段詰めた形で1ページ", async () => {
    const c = ctx(SAMPLE, { company: COMPANY, registry: { activeRights: 1 } } as Partial<BusinessDocContext>);
    const base = doc("settlement_guide_seller").defaults(c).values;
    const rows = Array.from({ length: 14 }, (_, i) => ({ label: `諸費用 ${i + 1}`, amount: 10_000 }));
    const lines = Array.from({ length: 24 }, (_, i) => `持ち物 ${i + 1}`).join("\n");
    const buyerLines = doc("settlement_guide").build(c, { ...doc("settlement_guide").defaults(c).values, belongings: lines });
    const a = doc("settlement_guide_seller").build(c, { ...base, costs: rows });
    const b = doc("settlement_guide_seller").build(c, { ...base, belongings: lines });
    const [an, ac, bn, bc, xn, xc] = await pagesOf([a.html, a.compactHtml!, b.html, b.compactHtml!, buyerLines.html, buyerLines.compactHtml!]);
    expect(Math.min(an, ac)).toBe(1);
    expect(Math.min(bn, bc)).toBe(1);
    expect(Math.min(xn, xc)).toBe(1);
  }, 120_000);
});
