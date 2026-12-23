/**
 * 画面の動きの改善 P7(M25・2026-12-23 発注者承認): 入力中の候補で、打った言葉と合っている部分を太字にする。
 * 見た目だけ=候補の窓口・権限・間引き・出し始める文字数は変えない。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HighlightText } from "@/components/ui/highlight-text";
import { DirectoryOptionList } from "@/components/deals/bank-directory-combobox";
import { BuildingSuggestionList } from "@/components/buildings/building-name-combobox";
import { QuickJumpResults } from "@/components/layout/quick-jump";
import { suggestBoldTerms, suggestNameBoldTerms } from "@/lib/ui/suggest-bold";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const bold = (html: string) => [...html.matchAll(/<b class="font-bold" data-suggest-hit="">([^<]*)<\/b>/g)].map((m) => m[1]);

describe("太字にする言葉", () => {
  it("空なら何も太字にしない", () => {
    expect(suggestBoldTerms("")).toEqual([]);
    expect(suggestBoldTerms("   ")).toEqual([]);
    expect(suggestNameBoldTerms("")).toEqual([]);
  });

  it("合っている部分だけ太字", () => {
    expect(bold(renderToStaticMarkup(<HighlightText look="bold" text="世田谷区桜新町" terms={suggestBoldTerms("桜新")} />))).toEqual(["桜新"]);
  });

  it("全角と半角の違いでも太字(半角で出す欄に合わせる)", () => {
    expect(bold(renderToStaticMarkup(<HighlightText look="bold" text="中町1-2-3" terms={suggestBoldTerms("１－２")} />))).toEqual(["1-2"]);
  });

  it("ケとヶの違いでも太字", () => {
    expect(bold(renderToStaticMarkup(<HighlightText look="bold" text="駒ヶ谷" terms={suggestBoldTerms("駒ケ")} />))).toEqual(["駒ヶ"]);
  });

  it("人の名前は異体字の違いでも太字", () => {
    expect(bold(renderToStaticMarkup(<HighlightText look="bold" text="山﨑" terms={suggestNameBoldTerms("山崎")} />))).toEqual(["山﨑"]);
  });

  it("★伏せ字の印を含む言葉では太字にしない(伏せた部分で当たったように見せない)", () => {
    const html = renderToStaticMarkup(<HighlightText look="bold" text="山＊＊" terms={suggestNameBoldTerms("山＊")} />);
    expect(bold(html)).toEqual([]);
  });

  it("合わなければ文字はそのまま(包まない)", () => {
    expect(renderToStaticMarkup(<HighlightText look="bold" text="中町" terms={suggestBoldTerms("桜")} />)).toBe("中町");
  });

  it("太字の形は色を付けない(検索した一覧の色付け mark とは別)", () => {
    const html = renderToStaticMarkup(<HighlightText look="bold" text="桜新町" terms={["桜"]} />);
    expect(html).not.toContain("<mark");
    expect(renderToStaticMarkup(<HighlightText text="桜新町" terms={["桜"]} />)).toContain("<mark");
  });
});

describe("4か所の候補", () => {
  it("金融機関", () => {
    const html = renderToStaticMarkup(
      <DirectoryOptionList options={[{ code: "0001", name: "みずほ銀行" }]} activeIndex={-1} listId="l" onPick={() => {}} terms={suggestBoldTerms("みずほ")} />,
    );
    expect(bold(html)).toEqual(["みずほ"]);
  });

  it("棟の名前(棟の候補と名簿)", () => {
    const html = renderToStaticMarkup(
      <BuildingSuggestionList
        suggestions={[{ id: "b1", name: "桜新町ハイツ", area: "", unitCount: 3 } as never]}
        catalog={[{ catalogId: "c1", name: "桜新町レジデンス" } as never]}
        activeIndex={-1}
        onPick={() => {}}
        listId="l"
        terms={suggestBoldTerms("桜新町")}
      />,
    );
    expect(bold(html)).toEqual(["桜新町", "桜新町"]);
  });

  it("「困ったらここ」の画面の名前", () => {
    const html = renderToStaticMarkup(
      <QuickJumpResults query="取引" results={[{ kind: "page", key: "page:/deals", title: "取引の一覧", detail: "取引", href: "/deals", score: 100 }]} activeIndex={0} />,
    );
    expect(bold(html)).toEqual(["取引"]);
  });

  it("物件一覧の候補: 住所・所有者の名前・電話・住所を太字の形で出す。★所有者の行の保護の印は残す", () => {
    const page = read("src/app/(dashboard)/properties/page.tsx");
    expect(page).toContain("const suggestBold = suggestBoldTerms(searchInput);");
    expect(page).toContain("const suggestNameBold = suggestNameBoldTerms(searchInput);");
    expect(page).toContain('<HighlightText look="bold" text={displayHalfWidth(item.address)} terms={suggestBold} />');
    expect(page).toContain('<HighlightText look="bold" text={o.name} terms={suggestNameBold} />');
    expect(page).toContain('<HighlightText look="bold" text={o.phone} terms={suggestBold} />');
    expect(page).toContain('<HighlightText look="bold" text={displayHalfWidth(o.currentAddress)} terms={suggestBold} />');
    expect(page).toContain('<HighlightText look="bold" text={displayHalfWidth(o.address)} terms={suggestBold} />');
    const ownerRow = page.slice(page.indexOf("{item.owners"), page.indexOf("{o.name && <span>"));
    expect(ownerRow).toContain("data-pii-protected");
    expect(ownerRow).toContain('data-pii-surface="owner"');
  });

  it("★候補の窓口・間引き・出し始める文字数は今のまま", () => {
    const page = read("src/app/(dashboard)/properties/page.tsx");
    expect(page).toContain("if (searchInput.length < 2) {");
    expect(page).toContain("const res = await fetchPropertySuggestions(query);");
    const lib = read("src/lib/ui/suggest-bold.ts").replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
    expect(lib).not.toMatch(/\bfetch\(|setTimeout/);
  });
});
