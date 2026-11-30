/**
 * 請求書・領収書の追加と、人が作った種類の純関数(2026-11-30 発注者)。
 */
import { describe, it, expect } from "vitest";
import { DOC_KINDS, classifyDocument, docKindByCode } from "../classify";
import {
  CUSTOM_KIND_PREFIX,
  CUSTOM_KIND_STAGES,
  checkCustomKindName,
  conflictsWithCustomKind,
  conflictsWithFixedKind,
  docKindLabel,
  isCustomKindStage,
  kindOptionGroups,
  resolveDocKind,
  retitleForRenamedKind,
  type CustomDocKind,
} from "../custom-kinds";
import { groupAttachmentsByStage } from "@/lib/attachments/doc-folders";
import { isSplitKind } from "@/lib/pdf-split/segments";

const custom = (over: Partial<CustomDocKind> = {}): CustomDocKind => ({
  id: "k1",
  code: "custom_0123456789abcdef",
  name: "固定資産税の通知",
  stage: "pre_contract",
  sortOrder: 1,
  isActive: true,
  ...over,
});

describe("決まった種類に足した請求書・領収書", () => {
  const ADDED = {
    invoice_pre_contract: ["請求書", "pre_contract"],
    invoice_management: ["請求書", "management"],
    invoice_contract: ["請求書", "contract"],
    invoice_settlement: ["請求書", "settlement"],
    invoice_rental: ["請求書", "rental"],
    receipt_pre_contract: ["領収書", "pre_contract"],
    receipt_management: ["領収書", "management"],
    receipt_rental: ["領収書", "rental"],
  } as const;

  it.each(Object.entries(ADDED))("%s = %s", (code, [label, stage]) => {
    const k = docKindByCode(code);
    expect(k?.label).toBe(label);
    expect(k?.stage).toBe(stage);
    // 自動判別の語は付けない(人が選ぶだけ)
    expect(k?.keywords).toEqual([]);
  });

  it("請求書は ①〜⑤ に1つずつ・本人確認には無い", () => {
    const invoices = DOC_KINDS.filter((k) => k.label === "請求書");
    expect(invoices.map((k) => k.stage).sort()).toEqual([...CUSTOM_KIND_STAGES].sort());
    expect(DOC_KINDS.filter((k) => k.stage === "identity").map((k) => k.code)).toEqual(["identity_document"]);
  });

  it("③④の領収書は今のまま(手付金 領収書・預り証/残代金・仲介手数料/その他)", () => {
    expect(DOC_KINDS.filter((k) => k.stage === "contract" && k.label.includes("領収書")).map((k) => k.code)).toEqual(["deposit_receipt"]);
    expect(DOC_KINDS.filter((k) => k.stage === "settlement" && k.label.includes("領収書")).map((k) => k.code)).toEqual([
      "settlement_receipt",
      "receipt_other",
    ]);
  });

  it("code は重ならず、custom_ で始まるものは無い", () => {
    const codes = DOC_KINDS.map((k) => k.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.some((c) => c.startsWith(CUSTOM_KIND_PREFIX))).toBe(false);
  });

  it("自動の振り分けは今のまま(領収書は手付/残代金へ・請求書は当てない)", () => {
    expect(classifyDocument({ fileName: "手付金_領収書.pdf" })?.kind).toBe("deposit_receipt");
    expect(classifyDocument({ fileName: "残代金_領収書.pdf" })?.kind).toBe("settlement_receipt");
    expect(classifyDocument({ fileName: "領収書.pdf" })?.kind).toBe("settlement_receipt");
    expect(classifyDocument({ fileName: "請求書.pdf" })).toBeNull();
    expect(classifyDocument({ fileName: "x.pdf", text: "請求書\nご請求金額" })).toBeNull();
  });
});

describe("作った種類の名前", () => {
  it("前後の空白(全角も)を除く", () => {
    expect(checkCustomKindName("　 固定資産税の通知 ")).toEqual({ ok: true, name: "固定資産税の通知" });
  });
  it("空・空白だけ・文字でない → だめ", () => {
    expect(checkCustomKindName("").ok).toBe(false);
    expect(checkCustomKindName(" 　 ").ok).toBe(false);
    expect(checkCustomKindName(undefined).ok).toBe(false);
    expect(checkCustomKindName(12).ok).toBe(false);
  });
  it("30文字まで・31文字はだめ(2単位の字も1文字で数える)", () => {
    expect(checkCustomKindName("あ".repeat(30)).ok).toBe(true);
    expect(checkCustomKindName("あ".repeat(31)).ok).toBe(false);
    expect(checkCustomKindName("𠮷".repeat(30)).ok).toBe(true);
  });
  it("制御文字はだめ", () => {
    expect(checkCustomKindName("請求\u0007書").ok).toBe(false);
  });
});

describe("名前の重なり", () => {
  it("同じ段階の決まった種類と同じ名前はだめ・別の段階ならよい", () => {
    expect(conflictsWithFixedKind("pre_contract", "請求書")).toBe(true);
    expect(conflictsWithFixedKind("contract", "売買契約書")).toBe(true);
    expect(conflictsWithFixedKind("pre_contract", "売買契約書")).toBe(false);
  });
  it("作った種類(使わない種類も)と同じ段階・同じ名前はだめ。自分は数えない", () => {
    const list = [custom({ isActive: false })];
    expect(conflictsWithCustomKind(list, "pre_contract", "固定資産税の通知")).toBe(true);
    expect(conflictsWithCustomKind(list, "management", "固定資産税の通知")).toBe(false);
    expect(conflictsWithCustomKind(list, "pre_contract", "固定資産税の通知", "k1")).toBe(false);
  });
});

describe("段階", () => {
  it("本人確認の段階には作れない", () => {
    expect(isCustomKindStage("identity")).toBe(false);
    expect(isCustomKindStage("pre_contract")).toBe(true);
    expect(isCustomKindStage("other")).toBe(false);
  });
});

describe("名前と段階を引く", () => {
  it("決まった種類 → 作った種類(使わない種類も名前を出し続ける)", () => {
    const list = [custom({ isActive: false })];
    expect(resolveDocKind("sales_contract", list)).toEqual({ code: "sales_contract", label: "売買契約書", stage: "contract" });
    expect(resolveDocKind("custom_0123456789abcdef", list)).toEqual({
      code: "custom_0123456789abcdef",
      label: "固定資産税の通知",
      stage: "pre_contract",
    });
    expect(docKindLabel("custom_nope", list)).toBeNull();
    expect(docKindLabel(null, list)).toBeNull();
  });
});

describe("選ぶ一覧", () => {
  const list = [
    custom({ id: "b", code: "custom_b", name: "B", sortOrder: 2 }),
    custom({ id: "a", code: "custom_a", name: "A", sortOrder: 1 }),
    custom({ id: "z", code: "custom_z", name: "使わない", isActive: false }),
    custom({ id: "m", code: "custom_m", name: "管理の書類", stage: "management" }),
  ];
  it("段階ごとに決まった種類のあとに作った種類(並び順)。使わない種類は出さない", () => {
    const g = kindOptionGroups(list);
    const pre = g.find((x) => x.stage === "pre_contract")!.options.map((o) => o.code);
    const fixedCount = DOC_KINDS.filter((k) => k.stage === "pre_contract").length;
    expect(pre.slice(fixedCount)).toEqual(["custom_a", "custom_b"]);
    expect(g.find((x) => x.stage === "management")!.options.at(-1)?.code).toBe("custom_m");
    expect(g.find((x) => x.stage === "identity")!.options.map((o) => o.code)).toEqual(["identity_document"]);
  });
  it("今付いている種類が使わない種類なら、その段階の最後に残す", () => {
    const pre = kindOptionGroups(list, { currentCode: "custom_z" }).find((x) => x.stage === "pre_contract")!.options;
    expect(pre.at(-1)).toEqual({ code: "custom_z", label: "使わない(使わない種類)", inactive: true });
  });
  it("出さない決まった種類を外せる(元のファイル)", () => {
    const pre = kindOptionGroups([], { excludeFixed: ["bundle_original"] }).find((x) => x.stage === "pre_contract")!.options;
    expect(pre.some((o) => o.code === "bundle_original")).toBe(false);
  });
});

describe("名前を直したときのそろえた名前", () => {
  it("頭の種類の部分だけ差し替える(連番・拡張子はそのまま)", () => {
    expect(retitleForRenamedKind("固定資産税の通知_ハマイ305_20261130_2.pdf", "固定資産税の通知", "納税通知書")).toBe(
      "納税通知書_ハマイ305_20261130_2.pdf",
    );
  });
  it("ファイル名に使えない文字は _ にそろえて比べる", () => {
    expect(retitleForRenamedKind("A_B_x_20261130.pdf", "A/B", "C")).toBe("C_x_20261130.pdf");
  });
  it("頭が違う(人が別の名前にした)・名前が無い → 変えない(null)", () => {
    expect(retitleForRenamedKind("別の名前.pdf", "固定資産税の通知", "納税通知書")).toBeNull();
    expect(retitleForRenamedKind(null, "固定資産税の通知", "納税通知書")).toBeNull();
  });
});

describe("フォルダ分け", () => {
  it("作った種類は保存された段階(doc_stage)のフォルダに出る", () => {
    const folders = groupAttachmentsByStage([
      { id: "1", fileName: "a.pdf", mimeType: "application/pdf", docKind: "custom_0123456789abcdef", docStage: "management" },
      { id: "2", fileName: "b.pdf", mimeType: "application/pdf", docKind: "invoice_rental", docStage: null },
    ]);
    expect(folders.find((f) => f.code === "management")!.items.map((i) => i.id)).toEqual(["1"]);
    expect(folders.find((f) => f.code === "rental")!.items.map((i) => i.id)).toEqual(["2"]);
  });
});

describe("PDF を分けるときの種類", () => {
  it("作った種類の形(custom_ + 英数字)は通す・形の崩れた code はだめ", () => {
    expect(isSplitKind("custom_0123456789abcdef")).toBe(true);
    expect(isSplitKind("custom_")).toBe(false);
    expect(isSplitKind("custom_ABC")).toBe(false);
    expect(isSplitKind("invoice_contract")).toBe(true);
    expect(isSplitKind("bundle_original")).toBe(false);
  });
});
