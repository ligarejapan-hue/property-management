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
import { BUSINESS_DOCS, businessDocOf } from "../registry";
import { onePageDocumentHtml, onePageStepsOf } from "../layout";
import { POA_MATTERS } from "../business/power-of-attorney";
import { BREAKDOWN_MAX } from "../business/receipts";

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

/** 発行の道と同じ順(A4 の普通 → 9pt →(社内用)8.5pt →(A3 を使える書類)A3 の段)・余白のバランス取り込みで作り、入った段の枚数。 */
async function fitPagesOf(items: { html: string; internal: boolean; maxPages: number; a3?: boolean }[]): Promise<number[]> {
  const out: number[] = [];
  for (const it of items) {
    let n = 0;
    for (const step of onePageStepsOf({ internal: it.internal, a3: it.a3 })) {
      [n] = await pagesOf([onePageDocumentHtml(it.html, step)]);
      if (n <= it.maxPages) break;
    }
    out.push(n);
  }
  return out;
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
  it.skipIf(!CAN_RENDER)("上限ちょうど(売主様: 諸費用14行/持ち物24行)なら、普通の形か字を小さくした形で1ページ", async () => {
    const c = ctx(SAMPLE, { company: COMPANY, registry: { activeRights: 1 } } as Partial<BusinessDocContext>);
    const base = doc("settlement_guide_seller").defaults(c).values;
    const rows = Array.from({ length: 14 }, (_, i) => ({ label: `諸費用 ${i + 1}`, amount: 10_000 }));
    const lines = Array.from({ length: 24 }, (_, i) => `持ち物 ${i + 1}`).join("\n");
    const buyerLines = doc("settlement_guide").build(c, { ...doc("settlement_guide").defaults(c).values, belongings: lines });
    const a = doc("settlement_guide_seller").build(c, { ...base, costs: rows });
    const b = doc("settlement_guide_seller").build(c, { ...base, belongings: lines });
    expect(await fitPagesOf([a, b, buyerLines].map((x) => ({ html: x.html, internal: false, maxPages: 1 })))).toEqual([1, 1, 1]);
  }, 120_000);
});

/**
 * 1ページだけの書類(2026-12-15 発注者「A4 1枚に」)が、見本の取引と当事者の多い取引で本当に1枚に入るか。
 * 法人の属性調査書だけは「法人の確認」から2枚目(2枚まで)。
 */
describe("1ページだけの書類がみな1枚に入る(実際の PDF)", () => {
  const sellers = [SELLER, party({ id: "p-seller2", role: "seller", name: "架空 次郎", address: "架空県架空市9-9-9 架空ハイツ101", sortOrder: 1 })];
  const buyers = [party({ id: "p-buyer", role: "buyer", name: "架空 花子", address: "架空県架空市7-7" }), party({ id: "p-buyer2", role: "buyer", name: "架空 三子", address: "架空県架空市8-8", sortOrder: 1 })];
  const HEAVY: DealView = { ...SAMPLE, parties: [...sellers, ...buyers] };
  const optionsOf = (key: string, c: BusinessDocContext): Record<string, unknown> => {
    const v = { ...doc(key).defaults(c).values } as Record<string, unknown>;
    if (key === "power_of_attorney") v.matters = Object.keys(POA_MATTERS);
    if (key === "deposit_receipt" || key === "balance_receipt" || key === "settlement_receipt") { v.exempt = "no"; v.receivedOn = "2026-06-30"; }
    return v;
  };
  it.skipIf(!CAN_RENDER)("見本の取引・当事者4人の取引・法人の売主", async () => {
    const items: { key: string; html: string; internal: boolean; maxPages: number; a3?: boolean }[] = [];
    const defs = BUSINESS_DOCS.filter((d) => d.onePage);
    for (const d of [SAMPLE, HEAVY, { ...SAMPLE, parties: [{ ...SELLER, partyType: "corporation", representative: "代表取締役 架空 太郎" }, BUYER] } as DealView]) {
      const c = ctx(d, { company: COMPANY, registry: { activeRights: 1 } } as Partial<BusinessDocContext>);
      for (const def of defs) {
        if (!def.applies(c) || def.blocking(c).length) continue;
        const out = def.build(c, optionsOf(def.key, c));
        items.push({ key: def.key, html: out.html, internal: !!def.onePage!.internal, maxPages: out.maxPages ?? 1, a3: def.onePage!.a3 });
      }
    }
    expect(items.length).toBeGreaterThan(30);
    const pages = await fitPagesOf(items);
    expect(items.map((it, i) => `${it.key}:${pages[i]}`)).toEqual(items.map((it) => `${it.key}:${it.maxPages}`));
    // 法人の売主の属性調査書は2枚(個人のときは1枚)
    expect(items.filter((it) => it.key === "seller_survey").map((it) => it.maxPages)).toEqual([1, 1, 2]);
  }, 300_000);
});

/** 領収書は枠の位置が決まった形。入りきらないときは隠さずに2ページになる=発行の道が断れる(@codex)。 */
describe("領収書: 入りきらないと2ページになる(実際の PDF)", () => {
  const rc = (d: DealView, key = "settlement_receipt") => {
    const c = ctx(d, { company: COMPANY } as Partial<BusinessDocContext>);
    return doc(key).build(c, { ...doc(key).defaults(c).values, exempt: "no", receivedOn: "2026-06-30" }).html;
  };
  // 内訳が上限ちょうど近く(その他の行で長い名前)
  const label = (i: number) => `精算の項目その${i}`.padEnd(10, "あ");
  const others = Array.from({ length: 7 }, (_, i) => ({ label: label(i), sellerToBuyer: 0, buyerToSeller: 1_000 }));
  const longBreakdown: DealView = { ...SAMPLE, settlementTerms: { ...SAMPLE.settlementTerms, others } };
  const longPlace = (n: number) => "架空県架空市架空町".repeat(n).slice(0, 300);
  it.skipIf(!CAN_RENDER)("上限近くの内訳・普通の所在地なら1ページ/所在地と地番が上限いっぱいなら2ページ(=断れる)", async () => {
    const shown = rc(longBreakdown).match(/<span>内訳<\/span><span>([^<]*)<\/span>/)?.[1] ?? "";
    expect(shown.length).toBeGreaterThan(BREAKDOWN_MAX - 40);
    expect(shown.length).toBeLessThanOrEqual(BREAKDOWN_MAX);
    const land = { ...SAMPLE, propertyKind: "land", hasOc: false, leases: [], propertySnapshot: { ...SAMPLE.propertySnapshot, address: longPlace(40), lotNumber: longPlace(40) } } as DealView;
    expect(await pagesOf([rc(longBreakdown), rc(SAMPLE, "deposit_receipt"), rc(land, "deposit_receipt")])).toEqual([1, 1, 2]);
  }, 120_000);
});

describe("準備チェックリストの A3(実際の PDF)", () => {
  it.skipIf(!CAN_RENDER)("A3 の段(9pt)は用紙が A3(842×1191pt)で1ページ", async () => {
    const c = ctx(SAMPLE, { company: COMPANY, registry: { activeRights: 1 } } as Partial<BusinessDocContext>);
    const h = doc("prep_checklist").build(c, { kind: "land" }).html;
    const browser = await chromium.launch(CHANNEL ? { channel: CHANNEL } : {});
    try {
      const page = await browser.newPage();
      await page.setContent(onePageDocumentHtml(h, { level: 1, paper: "a3" }), { waitUntil: "load" });
      const pdf = new Uint8Array(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
      expect(pdfPageCount(pdf)).toBe(1);
      expect(Buffer.from(pdf).toString("latin1")).toMatch(/MediaBox \[0 0 84[12](\.\d+)? 119[01](\.\d+)?\]/);
    } finally {
      await browser.close();
    }
  }, 120_000);
});
