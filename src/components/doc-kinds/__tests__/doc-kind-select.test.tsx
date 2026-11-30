/**
 * 種類を選ぶ共通の一覧(2026-11-30)。作った種類の一覧を読む前は、今の種類を「読み込み中」で残す
 * (先頭の選択肢が選ばれて見えて、別の種類だと思われないように・提出前レビュー)。
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: null }) }));
vi.mock("@/lib/api-client", () => ({
  USE_MOCK: false,
  fetchCustomDocKinds: vi.fn(async () => ({ kinds: [], canCreate: false, canManage: false })),
  createCustomDocKind: vi.fn(),
}));

import DocKindSelect, { NEW_KIND_OPTION } from "../doc-kind-select";

const render = (value: string) =>
  renderToStaticMarkup(
    <DocKindSelect ariaLabel="書類の種類" value={value} onChange={() => {}} before={<option value="">その他</option>} />,
  );

describe("DocKindSelect", () => {
  it("作った種類が付いていて一覧をまだ読んでいないときは「読み込み中」を先頭に残す", () => {
    const out = render("custom_0123456789abcdef");
    expect(out).toContain("(読み込み中…)");
    expect(out.indexOf("(読み込み中…)")).toBeLessThan(out.indexOf(">その他<"));
  });

  it("決まった種類なら「読み込み中」は出さず、段階ごとに並ぶ(足した請求書も出る)", () => {
    const out = render("invoice_contract");
    expect(out).not.toContain("読み込み中");
    expect(out).toContain('label="③ 契約関係"');
    expect(out).toContain('value="invoice_contract"');
  });

  it("作れるか分からない(読む前)は「＋ 種類を新しく作る」を出さない", () => {
    expect(render("")).not.toContain(NEW_KIND_OPTION);
  });
});
