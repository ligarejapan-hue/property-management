import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
import { CHECKLIST_TEXT_MAX, contractGuideOptionsSchema } from "../business/contract-guide";
import { BUSINESS_DOCS, businessDocOf } from "../registry";
import { dealDocumentTitle } from "../issue";
import { CHECKLIST_LIMITS } from "../../checklist";

const rateRows: RateTableRow[] = INITIAL_RATE_TABLES.map((t) => ({
  kind: t.kind, validFrom: new Date(`${t.validFrom}T00:00:00Z`), validTo: t.validTo ? new Date(`${t.validTo}T00:00:00Z`) : null, content: t.content,
}));
const party = (p: Partial<DealPartyView> & Pick<DealPartyView, "id" | "role" | "name">): DealPartyView => ({
  partyType: "individual", representative: null, address: null, phone: null, shareNum: null, shareDen: null, isSelf: false, sortOrder: 0, version: 1, ...p,
});
const SELLER = party({ id: "p-seller", role: "seller", name: "架空 一郎<i>", address: "架空県架空市1-1" });
const BUYER = party({ id: "p-buyer", role: "buyer", name: "架空 花子", address: "架空県架空市4-4" });
const deal: DealView = {
  id: "d", dealNo: "2026-0021", name: "試験", businessType: "resale", tradeSide: null, status: "contracted",
  assigneeId: null, licensedAgentId: null, salesStaffId: null, opsStaffId: null, propertyId: null, propertyKind: "building", hasOc: false,
  contractAt: "2026-04-30T15:00:00.000Z", contractPlace: null, settlementAt: "2026-06-30T01:00:00.000Z", settlementPlace: "架空銀行 架空支店",
  price: 50_000_000, buildingTax: null, deposit: 2_000_000, taxRateBp: 1000,
  propertySnapshot: { ...EMPTY_SNAPSHOT, buildingName: "試験ハイツ<b>", address: "架空県架空市2-2" },
  counterpartyBroker: EMPTY_BROKER, assessments: { rows: [], landRatioBp: 10000 }, costs: DEFAULT_COSTS,
  settlementTerms: DEFAULT_TERMS, leases: [], overrides: {}, version: 1, createdAt: "", updatedAt: "", parties: [SELLER, BUYER],
  fundingPlan: DEFAULT_FUNDING_INPUTS, businessPlan: DEFAULT_BUSINESS_INPUTS,
};
const company: CompanyProfile = { nameJa: "架空不動産株式会社", license: "架空県知事(1)第00000号", tel: "03-0000-0000", fax: "", email: "", hp: "", address: "架空県架空市3-3" };
const SEAL = "data:image/png;base64,c2VhbA==";
const ctx = (d: DealView = deal): BusinessDocContext => ({
  deal: d, calc: computeDealCalc(d, rateRows, DEFAULT_PROPERTY_KINDS, "2026-10-28"),
  settings: resolveDealSettings(null), company, rateRows, today: "2026-10-28", logo: null, seal: SEAL,
  staff: { sales: "架空 営業", ops: null },
});
const doc = (key: string) => businessDocOf(key)!;
/** 書類確認書の設定の上限いっぱい(60文字の項目が100個)の取引(@codex)。 */
const fullChecklistCtx = (phase: "contract" | "settlement", group: "bring" | "receive"): BusinessDocContext => {
  const c = ctx();
  const items = Array.from({ length: CHECKLIST_LIMITS.items }, (_, i) => ({
    id: `x_${i}`, phase, group, label: `${i}`.padEnd(CHECKLIST_LIMITS.label, "架"), note: null, scope: "all" as const, amount: null,
  }));
  return { ...c, settings: { ...c.settings, checklistItems: items } };
};
const G = "contract_guide";

/** 単語としての「LB」(前後に英字が続かない)。 */
const LB_WORD = /(?<![A-Za-z])LB(?![A-Za-z])/;

describe("契約のご案内", () => {
  it("「契約・媒介の書類」の先頭に出て、どの取引でも出せる・前回の入力を引き継ぐ", () => {
    expect(BUSINESS_DOCS[0].key).toBe(G);
    expect(doc(G).label).toBe("契約のご案内");
    expect(doc(G).group).toBe("contract");
    expect(doc(G).remember).toBe(true);
    expect(doc(G).applies(ctx())).toBe(true);
    expect(dealDocumentTitle(G, "default")).toBe("契約のご案内");
  });

  it("宛先の初期値: 買主側の仲介なら買主、それ以外は売主。選べる宛先に名前が付く", () => {
    expect(doc(G).defaults(ctx()).values.addressee).toBe("seller");
    expect(doc(G).defaults(ctx({ ...deal, businessType: "brokerage", tradeSide: "buyer" })).values.addressee).toBe("buyer");
    expect(doc(G).defaults(ctx()).choices?.addressee).toEqual([
      { value: "seller", label: "売主様(架空 一郎<i>)" }, { value: "buyer", label: "買主様(架空 花子)" },
    ]);
    expect(doc(G).defaults(ctx({ ...deal, parties: [] })).choices?.addressee[1]).toEqual({ value: "buyer", label: "買主様(未入力)" });
  });

  it("お持ちいただくものの初期値は、書類確認書(契約時)の「持参するもの」", () => {
    // 買主様あては書類確認書の「持参するもの」のまま
    expect(doc(G).defaultsFor!(ctx(), "buyer").belongings).toBe(["手付金", "収入印紙", "印鑑(認印または実印)", "本人確認書類"].join("\n"));
    expect(doc(G).defaults(ctx({ ...deal, businessType: "brokerage", tradeSide: "buyer" })).values.belongings)
      .toBe(["手付金", "収入印紙", "印鑑(認印または実印)", "本人確認書類"].join("\n"));
    expect(doc(G).defaults(ctx()).values.notes).toBeNull();
  });

  it("売主様あてには手付金を入れない(売主は手付金を持参しない・2026-11-15)", () => {
    const SELLER_BASE = ["収入印紙", "印鑑(認印または実印)", "本人確認書類"].join("\n");
    expect(doc(G).defaults(ctx()).values.belongings).toBe(SELLER_BASE);
    expect(doc(G).defaultsFor!(ctx(), "seller").belongings).toBe(SELLER_BASE);
    // 名前ではなく「手付金の金額を出す項目」の印で外す(設定で名前を変えていても外れ、同じ名前でも印の無い項目は残る)
    const c = ctx();
    const items = c.settings.checklistItems.map((i) => (i.id === "c_bring_deposit" ? { ...i, label: "手付金(現金)" } : i));
    const plain = { id: "c_bring_x", phase: "contract" as const, group: "bring" as const, label: "手付金", note: null, scope: "all" as const, amount: null };
    const renamed = { ...c, settings: { ...c.settings, checklistItems: [...items, plain] } };
    expect(String(doc(G).defaultsFor!(renamed, "seller").belongings).split("\n")).toEqual(["収入印紙", "印鑑(認印または実印)", "本人確認書類", "手付金"]);
    expect(String(doc(G).defaultsFor!(renamed, "buyer").belongings).split("\n")).toEqual(["手付金(現金)", "収入印紙", "印鑑(認印または実印)", "本人確認書類", "手付金"]);
  });

  describe("委任状と実印(2026-11-05 発注者: 代理人がいる個人の取引と法人取引)", () => {
    // 売主様あてには手付金が入らない(2026-11-15)
    const BASE_SELLER = ["収入印紙", "印鑑(認印または実印)", "本人確認書類"];
    const BASE_BUYER = ["手付金", ...BASE_SELLER];
    const PROXY = ["委任状", "実印"];
    const AGENT = party({ id: "p-agent", role: "agent", name: "架空 代理" });
    const CORP_SELLER = { ...SELLER, partyType: "corporation" as const };
    const CORP_BUYER = { ...BUYER, partyType: "corporation" as const };
    const belongings = (d: DealView, to?: "seller" | "buyer") => String(
      to ? doc(G).defaultsFor!(ctx(d), to).belongings : doc(G).defaults(ctx(d)).values.belongings,
    ).split("\n");

    it("宛先が法人なら足す", () => {
      expect(belongings({ ...deal, parties: [CORP_SELLER, BUYER] })).toEqual([...BASE_SELLER, ...PROXY]);
      expect(belongings({ ...deal, parties: [SELLER, CORP_BUYER] }, "buyer")).toEqual([...BASE_BUYER, ...PROXY]);
    });
    it("個人でも、取引に代理人がいれば足す", () => {
      expect(belongings({ ...deal, parties: [SELLER, BUYER, AGENT] })).toEqual([...BASE_SELLER, ...PROXY]);
      expect(belongings({ ...deal, parties: [SELLER, BUYER, AGENT] }, "buyer")).toEqual([...BASE_BUYER, ...PROXY]);
    });
    it("個人で代理人がいなければ今のまま・相手方だけが法人でも足さない", () => {
      expect(belongings(deal)).toEqual(BASE_SELLER);
      expect(belongings({ ...deal, parties: [SELLER, CORP_BUYER] }, "seller")).toEqual(BASE_SELLER);
      expect(belongings({ ...deal, parties: [CORP_SELLER, BUYER] }, "buyer")).toEqual(BASE_BUYER);
    });
    it("宛先ごとの初めの値は宛先だけを変える(お持ちいただくもの)", () => {
      expect(Object.keys(doc(G).defaultsFor!(ctx(), "buyer"))).toEqual(["belongings"]);
    });
    it("書類確認書の項目にすでにあれば重ねない", () => {
      const c = ctx({ ...deal, parties: [CORP_SELLER, BUYER] });
      const items = [...c.settings.checklistItems, { id: "c_bring_poa", phase: "contract" as const, group: "bring" as const, label: "委任状", note: null, scope: "all" as const, amount: null }];
      const v = String(doc(G).defaults({ ...c, settings: { ...c.settings, checklistItems: items } }).values.belongings).split("\n");
      expect(v.filter((x) => x === "委任状")).toHaveLength(1);
      expect(v).toContain("実印");
    });
  });

  it("空欄の確認: 契約日時・契約場所・宛先の当事者", () => {
    expect(doc(G).missing(ctx())).toEqual(["契約場所"]);
    expect(doc(G).missing(ctx({ ...deal, contractAt: null, contractPlace: "架空会議室", parties: [BUYER] }))).toEqual(["契約日時", "売主"]);
    expect(doc(G).blocking(ctx({ ...deal, parties: [] }))).toEqual([]);
  });

  it("空欄の確認は、選んだ宛先(前回の入力・画面で選び直した宛先)の当事者で見る(@codex)", () => {
    const onlySeller = ctx({ ...deal, contractPlace: "架空会議室", parties: [SELLER] });
    expect(doc(G).missing(onlySeller)).toEqual([]);
    expect(doc(G).missing(onlySeller, { addressee: "buyer" })).toEqual(["買主"]);
    expect(doc(G).missing(onlySeller, { addressee: "壊れた" })).toEqual([]);
    // 画面で選び直したときのため、当事者のいない宛先を渡す
    expect(doc(G).defaults(onlySeller).choices?.addresseeMissing).toEqual([{ value: "buyer", label: "買主" }]);
    expect(doc(G).defaults(ctx()).choices?.addresseeMissing).toEqual([]);
  });

  it("組み立て: 宛先・日時・手付金・持ち物・この後の流れ・会社と担当(エスケープする)", () => {
    const out = doc(G).build(ctx(), { addressee: "seller", belongings: "実印\n印鑑証明書", notes: null });
    expect(out.html).toContain("不動産売買契約のご案内");
    expect(out.html).toContain("架空 一郎&lt;i&gt; 様");
    expect(out.html).toContain("試験ハイツ&lt;b&gt;");
    expect(out.html).toContain("2,000,000円");
    expect(out.html).toContain("<li>実印</li>");
    expect(out.html).toContain("<li>印鑑証明書</li>");
    expect(out.html).toContain("2026年5月1日");
    expect(out.html).toContain("2026年6月30日");
    expect(out.html).toContain("架空不動産株式会社");
    expect(out.html).toContain("担当 架空 営業");
    expect(out.html).not.toContain("ご連絡事項");
    expect(out.html).not.toContain(SEAL);
    expect(out.rows).toContainEqual({ label: "宛先", value: "架空 一郎<i>" });
    expect(out.rows).toContainEqual({ label: "手付金", value: 2_000_000 });
    const withNotes = doc(G).build(ctx(), { addressee: "buyer", belongings: null, notes: "駐車場はありません" });
    expect(withNotes.html).toContain("架空 花子 様");
    expect(withNotes.html).toContain("ご連絡事項");
    expect(withNotes.html).toContain("駐車場はありません");
  });

  it("宛先の当事者・日付・手付金が無くても落ちない(名前と日付は空けて出す)", () => {
    const out = doc(G).build(ctx({ ...deal, parties: [], contractAt: null, settlementAt: null, deposit: null }), { addressee: "buyer", belongings: null, notes: null });
    expect(out.html).toContain('<div class="customer"> 様</div>');
    expect(out.html).toContain("決まりしだいご案内します");
    expect(out.rows).toContainEqual({ label: "宛先", value: null });
  });

  it("書類確認書の項目が上限いっぱいでも、初めの値のまま発行できる(@codex)", () => {
    const c = fullChecklistCtx("contract", "bring");
    const v = doc(G).defaults(c).values;
    expect(String(v.belongings).split("\n")).toHaveLength(CHECKLIST_LIMITS.items);
    expect(doc(G).options.safeParse(v).success).toBe(true);
    const s = fullChecklistCtx("settlement", "receive");
    expect(doc("completion_confirmation").options.safeParse(doc("completion_confirmation").defaults(s).values).success).toBe(true);
  });

  it("宛先は売主・買主だけ", () => {
    expect(contractGuideOptionsSchema.safeParse({ addressee: "agent", belongings: null, notes: null }).success).toBe(false);
    expect(contractGuideOptionsSchema.safeParse({ addressee: "seller", belongings: "x".repeat(CHECKLIST_TEXT_MAX + 1), notes: null }).success).toBe(false);
  });
});

const C = "completion_confirmation";
const brokerDeal: DealView = {
  ...deal, businessType: "brokerage", tradeSide: "both",
  costs: { ...DEFAULT_COSTS, scrivener: { name: "架空司法書士事務所", address: null, tel: null, staff: "架空 書士" } },
};

describe("取引完了確認書", () => {
  it("決済の書類の、精算金領収書のすぐ後ろに出る・前回の入力を引き継ぐ", () => {
    const keys = BUSINESS_DOCS.map((d) => d.key);
    expect(keys.indexOf(C)).toBe(keys.indexOf("settlement_receipt") + 1);
    expect(doc(C).label).toBe("取引完了確認書");
    expect(doc(C).group).toBe("settlement");
    expect(doc(C).remember).toBe(true);
    expect(doc(C).applies(ctx())).toBe(true);
    expect(dealDocumentTitle(C, "default")).toBe("取引完了確認書");
  });

  it("引き渡した書類の初期値は、書類確認書(決済時)の「受け取るもの」(物件種別で出し分け)", () => {
    expect(doc(C).defaults(ctx()).values.handover).toBe(
      ["鍵", "登記識別情報(権利証)・登記に必要な書類", "残代金・精算金の領収書", "境界確認書・測量図"].join("\n"),
    );
    expect(doc(C).defaults(ctx({ ...deal, propertyKind: "unit" })).values.handover).toBe(
      ["鍵", "登記識別情報(権利証)・登記に必要な書類", "残代金・精算金の領収書", "管理規約・使用細則"].join("\n"),
    );
  });

  it("空欄の確認: 契約日・売主・買主", () => {
    expect(doc(C).missing(ctx())).toEqual([]);
    expect(doc(C).missing(ctx({ ...deal, contractAt: null, parties: [] }))).toEqual(["契約日", "売主", "買主"]);
    expect(doc(C).blocking(ctx({ ...deal, parties: [] }))).toEqual([]);
  });

  it("組み立て: 本文・当事者の署名欄・物件・引き渡した書類(□)・司法書士・仲介業者", () => {
    const out = doc(C).build(ctx(brokerDeal), { handover: "鍵\n登記識別情報" });
    expect(out.html).toContain("取引完了確認書");
    expect(out.html).toContain("2026年5月1日付で締結した下記不動産の売買契約");
    expect(out.html).toContain("残代金及び精算金の授受、物件の引渡し及び所有権移転登記の申請手続きが本日完了したことを確認します");
    expect(out.html).toContain("架空 一郎&lt;i&gt;");
    expect(out.html).toContain("架空県架空市1-1");
    expect(out.html).toContain("架空 花子");
    expect(out.html).toContain("2026年6月30日");
    expect(out.html).toContain("試験ハイツ&lt;b&gt;");
    // 見出しは「お引き渡し完了したもの」(2026-11-24 発注者)
    expect(out.html).toContain("<h2>お引き渡し完了したもの</h2>");
    expect(out.html).not.toContain("引き渡した書類など");
    expect(out.html).toContain("□ 鍵");
    expect(out.html).toContain("□ 登記識別情報");
    expect(out.html).toContain("架空司法書士事務所");
    expect(out.html).toContain("仲介業者");
    expect(out.html).toContain("架空不動産株式会社");
    expect(out.html).not.toContain(SEAL);
    expect(out.rows).toContainEqual({ label: "売主", value: "架空 一郎<i>" });
    expect(out.rows).toContainEqual({ label: "お引き渡し完了したもの", value: "鍵\n登記識別情報" });
    // 登録した住所・氏名とは別に、手書きの署名の空欄を当事者ごとに出す(@codex)
    const SIGN = /<td class="sign-line" colspan="2"><div><span class="lab">署名<\/span><span class="ln"><\/span><span>印<\/span><\/div><\/td>/g;
    expect(out.html.match(SIGN)?.length).toBe(2);
    expect(doc(C).build(ctx({ ...deal, parties: [] }), { handover: null }).html.match(SIGN)?.length).toBe(2);
    // 箱をやめて下線(2026-12-15 発注者)。線の上は横判も押せる高さ 19mm・幅 88mm
    expect(out.html).toContain(".sign-line div{display:flex;align-items:flex-end;gap:2mm;height:19mm}");
    expect(out.html).toContain("table.signs td.sign-line{width:88mm;");
    expect(out.html).not.toContain("sign-blank");
    // 仲介業者は署名・押印の欄に入れず、司法書士と同じ下の表に載せるだけ(2026-12-15 発注者「仲介業者の署名捺印欄は不要」)
    expect(out.html).toMatch(/<th style="width:16%">仲介業者<\/th><td>架空県架空市3-3 架空不動産株式会社/);
    expect(out.html.split('<table class="signs">')[1].split("</table>")[0]).not.toContain("仲介業者");
    // 仲介でない取引(買取再販)には仲介業者の欄を出さない
    expect(doc(C).build(ctx(), { handover: null }).html).not.toContain("仲介業者");
  });

  it("当事者・日付・引き渡した書類が無くても落ちない(空けて出す)", () => {
    const out = doc(C).build(ctx({ ...deal, parties: [], contractAt: null, settlementAt: null }), { handover: null });
    expect(out.html).toContain("年　　月　　日付で締結した");
    expect(out.html).not.toContain("□ ");
    expect(out.rows).toContainEqual({ label: "売主", value: null });
  });

  it("「準備チェックリストだけ」の項目は、持ち物・引き渡した書類の初期値に入れない(第2段階 段C)", () => {
    const c = ctx();
    const items = c.settings.checklistItems.map((i) => (i.id === "s_recv_keys" || i.id === "c_bring_stamp" ? { ...i, use: "prep" as const } : i));
    const c2 = { ...c, settings: { ...c.settings, checklistItems: items } };
    expect(String(doc(C).defaults(c2).values.handover)).not.toContain("鍵");
    expect(String(doc(G).defaults(c2).values.belongings)).not.toContain("収入印紙");
  });
});

describe("第2段階の書類の文面", () => {
  it("告知書・付帯設備表の項目の表に前の会社の語が無い", () => {
    for (const f of ["disclosure.ts", "equipment.ts"]) {
      const src = readFileSync(join(process.cwd(), "src/lib/deals/documents/forms", f), "utf8");
      for (const w of ["インテリックス", "リースバック"]) expect(src, `${f} に ${w}`).not.toContain(w);
    }
  });
  it("前の会社の名前・リースバックの語を使わない", () => {
    for (const f of ["contract-guide.ts", "completion.ts", "prep-checklist.ts", "mediation.ts", "sale-guide.ts", "disclosure.ts", "equipment.ts"]) {
      const src = readFileSync(join(process.cwd(), "src/lib/deals/documents/business", f), "utf8");
      for (const w of ["インテリックス", "リースバック"]) expect(src, `${f} に ${w}`).not.toContain(w);
      expect(src, `${f} に LB`).not.toMatch(LB_WORD);
    }
    // 「LB」は英字の続かない単語だけを見る(LBL・BLOB などの英字の中の LB は当てない・2026-10-30)
    expect("LB の物件").toMatch(LB_WORD);
    expect("LB物件").toMatch(LB_WORD);
    for (const ok of ["LBL", "XLB", "const lb = 1"]) expect(ok).not.toMatch(LB_WORD);
  });

  it("契約のご案内: 発行の履歴の題名に宛先・前回の入力は初めの宛先の分だけ(両手の取引)", () => {
    expect(doc(G).variantOf!({ addressee: "buyer" })).toBe("buyer");
    expect(dealDocumentTitle(G, "seller")).toBe("契約のご案内(売主様あて)");
    expect(dealDocumentTitle(G, "buyer")).toBe("契約のご案内(買主様あて)");
    // 前回の入力は宛先ごとに分けて覚える(両手の取引は売主様あてから始まる・買主様あてに切り替えると買主様あての前回の入力)
    expect(doc(G).rememberBy).toEqual({ key: "addressee", values: ["seller", "buyer"] });
    expect(doc(G).defaults(ctx({ ...deal, businessType: "brokerage", tradeSide: "both" })).values.addressee).toBe("seller");
  });
});
