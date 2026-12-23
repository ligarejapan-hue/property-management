/**
 * 画面の動きの改善 P7(M37・2026-12-23 発注者決定=案1): 長い文章の欄の控え。
 * 置き場は今の控えと同じ sessionStorage だけ(タブだけ・ログアウトで全部消す・12時間)。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DRAFT_PREFIX, DRAFT_SCREENS, clearAllDrafts, hasDraft, writeDraft } from "../draft-store";
import {
  businessPlanMemoDraftKey,
  dealRequestDraftKey,
  parseLongTextDraft,
  propertyCommentDraftKey,
  restorableText,
} from "../screens/long-text";
import { useLongTextDraft } from "@/hooks/use-long-text-draft";
import { installMemoryStorage, uninstallStorage } from "./memory-storage";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const code = (p: string) => read(p).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");

beforeEach(() => {
  installMemoryStorage();
});
afterEach(() => uninstallStorage());

describe("控えの形と鍵", () => {
  it("3つの欄を控えの画面に足した", () => {
    expect(DRAFT_SCREENS).toEqual(expect.arrayContaining(["property-comment", "deal-request", "business-plan-memo"]));
  });

  it("鍵は欄ごと・返信は返す先ごと・依頼文はひな形と宛先ごと", () => {
    expect(propertyCommentDraftKey("p1")).toBe(`${DRAFT_PREFIX}property-comment:p1`);
    expect(propertyCommentDraftKey("p1", "c9")).toBe(`${DRAFT_PREFIX}property-comment:p1:c9`);
    expect(dealRequestDraftKey("d1", "i1", "t1", "r1")).toBe(`${DRAFT_PREFIX}deal-request:d1:i1:t1:r1`);
    expect(dealRequestDraftKey("d1", "i1", "t1", null)).toBe(`${DRAFT_PREFIX}deal-request:d1:i1:t1:-`);
    expect(businessPlanMemoDraftKey("d1")).toBe(`${DRAFT_PREFIX}business-plan-memo:d1`);
  });

  it("形が違う控えは捨てる", () => {
    expect(parseLongTextDraft({ rev: 1, text: "a" })).toEqual({ rev: 1, text: "a" });
    expect(parseLongTextDraft({ rev: 2, text: "a" })).toBeNull();
    expect(parseLongTextDraft({ rev: 1, text: 1 })).toBeNull();
    expect(parseLongTextDraft({ rev: 1, text: "a", extra: 1 })).toBeNull();
  });

  it("戻すのは、最初の文から変えてあり空白だけでないときだけ", () => {
    expect(restorableText({ rev: 1, text: "続き" }, "")).toBe("続き");
    expect(restorableText({ rev: 1, text: "保存済み" }, "保存済み")).toBeNull();
    expect(restorableText({ rev: 1, text: "  \n" }, "")).toBeNull();
    expect(restorableText(null, "")).toBeNull();
  });

  it("★ログアウト・ログインの全消しで、3つの欄の控えも消える", () => {
    const keys = [propertyCommentDraftKey("p1"), dealRequestDraftKey("d1", "i1", "t1", null), businessPlanMemoDraftKey("d1")];
    for (const k of keys) writeDraft(k, { v: 1, savedAt: Date.now(), data: { rev: 1, text: "書きかけ" } });
    for (const k of keys) expect(hasDraft(k)).toBe(true);
    clearAllDrafts();
    for (const k of keys) expect(hasDraft(k)).toBe(false);
  });
});

function Probe({ k, base }: { k: string | null; base: string }) {
  const d = useLongTextDraft(k, base);
  return (
    <p data-restored={d.restoredAt === null ? "no" : String(d.restoredAt)}>{d.text}</p>
  );
}

describe("開いたときに控えを戻す", () => {
  it("控えがあれば続きを出し、戻した時刻を知らせる", () => {
    const k = businessPlanMemoDraftKey("d1");
    writeDraft(k, { v: 1, savedAt: Date.now() - 1000, data: { rev: 1, text: "書きかけのメモ" } });
    const html = renderToStaticMarkup(<Probe k={k} base="保存済みのメモ" />);
    expect(html).toContain("書きかけのメモ");
    expect(html).not.toContain('data-restored="no"');
  });

  it("控えが無い・最初の文と同じなら、最初の文のまま(知らせない)", () => {
    const k = businessPlanMemoDraftKey("d2");
    expect(renderToStaticMarkup(<Probe k={k} base="保存済み" />)).toBe('<p data-restored="no">保存済み</p>');
    writeDraft(k, { v: 1, savedAt: Date.now(), data: { rev: 1, text: "保存済み" } });
    expect(renderToStaticMarkup(<Probe k={k} base="保存済み" />)).toBe('<p data-restored="no">保存済み</p>');
  });

  it("鍵が null の間(サーバー描画・読み込み前)は控えを使わない", () => {
    const k = propertyCommentDraftKey("p1");
    writeDraft(k, { v: 1, savedAt: Date.now(), data: { rev: 1, text: "書きかけ" } });
    expect(renderToStaticMarkup(<Probe k={null} base="" />)).toBe('<p data-restored="no"></p>');
  });
});

describe("3つの欄のつなぎ方(ソースの確かめ)", () => {
  it("★置き場は今の控えだけ(localStorage・サーバーに残さない)", () => {
    for (const f of ["src/hooks/use-long-text-draft.ts", "src/lib/drafts/screens/long-text.ts"]) {
      const s = code(f);
      expect(s).not.toMatch(/localStorage|indexedDB|\bfetch\(|console\./);
    }
  });

  it("★送れたあとも書き手を閉じない(画面が残ったまま直しても控える・@codex #890 P2)", () => {
    const s = code("src/hooks/use-long-text-draft.ts");
    expect(s).not.toContain("draft.close()");
    expect(s).toContain("sent: (savedText: string) => setState((s) => ({ ...s, base: savedText, restoredAt: null })),");
    // 読み直すのは呼び出し側の最初の文か鍵が変わったときだけ(保存した文に置き換えた base では読み直さない)
    expect(s).toContain("if (state.key !== key || state.propBase !== base) {");
  });

  it("★送れなかったら、送ったときの文ではなく今の欄の文で控え直す(送っている最中に打った分を消さない・@codex #890 P2)", () => {
    const s = code("src/hooks/use-long-text-draft.ts");
    expect(s).toContain("afterFailed: () => draft.writeNow(latest.current),");
    expect(s).toMatch(/useEffect\(\(\) => \{\s*latest\.current = data;\s*\}, \[data\]\);/);
    expect(s).not.toContain("draft.writeNow(data)");
  });

  it("経緯のメモ: サーバー描画の間は控えを使わない・送る前に捨て、失敗したら控え直す", () => {
    const s = code("src/components/properties/comment-tab.tsx");
    expect(s).toContain("useLongTextDraft(clientReady ? propertyCommentDraftKey(propertyId, parentId) : null, \"\")");
    const submit = s.slice(s.indexOf("const handleSubmit"), s.indexOf("return (", s.indexOf("const handleSubmit")));
    expect(submit.indexOf("draft.beforeSend();")).toBeLessThan(submit.indexOf("await postComment("));
    expect(submit).toMatch(/catch \(err\) \{\s*draft\.afterFailed\(\);/);
    expect(s).toContain("<DraftRestoredNotice savedAt={draft.restoredAt} onDiscard={draft.discardRestored} />");
  });

  it("依頼文: ひな形と宛先ごとの鍵・ひな形の文が最初の文", () => {
    const s = code("src/components/deals/deal-request-draft.tsx");
    expect(s).toContain("draft ? dealRequestDraftKey(dealId, itemId, draft.templateId, draft.recipientId ?? null) : null");
    expect(s).toContain('draft?.text ?? ""');
    expect(s).not.toContain("setText(d.text)");
  });

  it("事業計画の社内メモ: 保存済みのメモが最初の文・送る前に捨て、保存できたら保存した文を最初の文に、できなかったら控え直す", () => {
    const s = code("src/components/deals/business-plan-form.tsx");
    expect(s).toContain("useLongTextDraft(businessPlanMemoDraftKey(deal.id), savedMemo)");
    const save = s.slice(s.indexOf("const save = async"), s.indexOf("const calc ="));
    expect(save.indexOf("memoDraft.beforeSend();")).toBeLessThan(save.indexOf("await dealsApi.update("));
    expect(save).toContain("const sentMemo = form.memo;");
    expect(save).toMatch(/stored = true;\s*memoDraft\.sent\(sentMemo\);/);
    expect(save).not.toContain("afterSent");
    expect(save).toContain("if (!stored) memoDraft.afterFailed();");
  });
});
