/**
 * 画面の動きの改善 P3-4(M43 戻ったら元の位置・M55 検索した言葉の色付け・M58 もっと見る)。
 * vitest は node 環境のため、決まりは純関数・見た目は renderToStaticMarkup・配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import {
  RETURN_SPOT_MAX_AGE,
  decodeReturnSpot,
  encodeReturnSpot,
  returnSpotKey,
  rowIdToRemember,
  saveReturnSpot,
  takeReturnSpot,
} from "@/lib/ui/return-spot";
import { highlightParts, highlightTerms } from "@/lib/ui/highlight";
import { HighlightText } from "@/components/ui/highlight-text";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const props = read("src/app/(dashboard)/properties/page.tsx");
const deals = read("src/app/(dashboard)/deals/page.tsx");
const owners = read("src/components/owners/owner-link-modal.tsx");
const history = read("src/components/properties/history-tab.tsx");
const css = read("src/app/globals.css");

function memoryStore() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

const ID = "3f1c2a90-1111-4222-8333-444455556666";

describe("戻る位置の決まり(src/lib/ui/return-spot.ts)", () => {
  it("覚えるのは ID・位置・時刻だけで、1回読んだら消える", () => {
    const st = memoryStore();
    saveReturnSpot(st, "properties", ID, 812.6, 1000);
    expect(JSON.parse(st.m.get(returnSpotKey("properties"))!)).toEqual({ id: ID, top: 813, at: 1000 });
    expect(takeReturnSpot(st, "properties", 2000)).toEqual({ id: ID, top: 813, at: 1000 });
    expect(st.m.size).toBe(0);
    expect(takeReturnSpot(st, "properties", 2000)).toBeNull();
  });

  it("一覧ごとに分かれ、鍵は決まった名前だけ", () => {
    expect(returnSpotKey("properties")).toBe("pm-return-spot:properties");
    expect(returnSpotKey("deals")).toBe("pm-return-spot:deals");
  });

  it("古いもの・未来の時刻・形の違うものは使わない", () => {
    const ok = encodeReturnSpot({ id: ID, top: 10, at: 0 });
    expect(decodeReturnSpot(ok, RETURN_SPOT_MAX_AGE)).not.toBeNull();
    expect(decodeReturnSpot(ok, RETURN_SPOT_MAX_AGE + 1)).toBeNull();
    expect(decodeReturnSpot(encodeReturnSpot({ id: ID, top: 10, at: 5 }), 4)).toBeNull();
    for (const bad of ["{", "null", '{"id":"","top":1,"at":1}', '{"id":"a","top":-1,"at":1}', '{"id":"a","top":"1","at":1}', `{"id":"${"x".repeat(65)}","top":1,"at":1}`]) {
      expect(decodeReturnSpot(bad, 2)).toBeNull();
    }
    expect(decodeReturnSpot(null, 2)).toBeNull();
  });

  it("保存できない端末では何もしない", () => {
    const broken = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => {} };
    expect(() => saveReturnSpot(broken, "deals", ID, 1, 1)).not.toThrow();
    expect(takeReturnSpot(broken, "deals", 1)).toBeNull();
    expect(takeReturnSpot(null, "deals", 1)).toBeNull();
  });

  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
  function target(hits: Record<string, string | null>) {
    return {
      closest: (sel: string) => {
        if (sel === "[data-pm-row]") return hits.row === null ? null : { getAttribute: () => hits.row ?? null };
        if (sel === "a[href]") return hits.link ? { getAttribute: () => null } : null;
        return hits.control ? { getAttribute: () => null } : null;
      },
    };
  }

  it("行を押したら行の ID。箱・ボタンを押したとき・修飾キー・左以外は覚えない", () => {
    expect(rowIdToRemember(target({ row: ID }), click, false)).toBe(ID);
    expect(rowIdToRemember(target({ row: ID, control: "1" }), click, false)).toBeNull();
    expect(rowIdToRemember(target({ row: ID }), { ...click, ctrlKey: true }, false)).toBeNull();
    expect(rowIdToRemember(target({ row: ID }), { ...click, metaKey: true }, false)).toBeNull();
    expect(rowIdToRemember(target({ row: ID }), { ...click, button: 1 }, false)).toBeNull();
    expect(rowIdToRemember(target({ row: null }), click, false)).toBeNull();
    expect(rowIdToRemember(null, click, false)).toBeNull();
  });

  it("リンクだけで移る一覧(取引)は、リンクを押したときだけ", () => {
    expect(rowIdToRemember(target({ row: ID }), click, true)).toBeNull();
    expect(rowIdToRemember(target({ row: ID, link: "1" }), click, true)).toBe(ID);
  });
});

describe("一覧への組み込み(M43)", () => {
  it("物件一覧: PC の表とスマホのカードの両方で覚え、読み込めたら戻す", () => {
    expect(props).toMatch(/useReturnSpot\("properties", \{\s*ready: !loading && properties\.length > 0,\s*rowIds: properties\.map\(\(p\) => p\.id\),/);
    expect(props.match(/onClickCapture=\{rememberRow\}/g)).toHaveLength(2);
    expect(props).toContain("data-pm-row={property.id}\n                className=\"rounded-lg border");
  });

  it("取引一覧: リンクを押したときだけ覚える", () => {
    expect(deals).toMatch(/useReturnSpot\("deals", \{\s*ready: rows !== null && rows\.length > 0,[\s\S]*?requireLink: true,/);
    expect(deals).toContain("onClickCapture={rememberRow}");
    expect(deals).toContain("<tr key={r.id} data-pm-row={r.id}");
  });

  it("表の行は各マスに内側の影で色を重ねる(左に残す列の背景に隠れない)。動きを減らす人には動かさない", () => {
    expect(css).toMatch(/tr\[data-pm-row-in\] > td \{\s*box-shadow: inset/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*tr\[data-pm-row-in\] > td \{\s*animation: pm-row-in-cell var\(--pm-dur-flash\)/);
    expect(css).toContain("[data-pm-row-in]:not(tr)::after {");
  });
});

describe("検索した言葉の色付けの決まり(src/lib/ui/highlight.ts)", () => {
  it("出している文字の中で見つかった所だけ。英字の大小は区別しない", () => {
    expect(highlightParts("東京都品川区1-2", ["品川"])).toEqual([
      { text: "東京都", hit: false },
      { text: "品川", hit: true },
      { text: "区1-2", hit: false },
    ]);
    expect(highlightParts("Grand Tower", ["tower"])).toEqual([
      { text: "Grand ", hit: false },
      { text: "Tower", hit: true },
    ]);
  });

  it("見つからなければそのまま。何度でも当てる・長い候補を先に", () => {
    expect(highlightParts("大田区", ["品川"])).toEqual([{ text: "大田区", hit: false }]);
    expect(highlightParts("1-1-1", ["1"]).filter((p) => p.hit)).toHaveLength(3);
    expect(highlightParts("ケ丘", ["ケ", "ケ丘"])).toEqual([{ text: "ケ丘", hit: true }]);
  });

  it("伏せ字の印を含む候補・空の候補は使わない(伏せた部分で当たったように見せない)", () => {
    expect(highlightTerms(["山田*", "＊", "", " ", "●田", "山田"])).toEqual(["山田"]);
    expect(highlightParts("山田 **", ["*"])).toEqual([{ text: "山田 **", hit: false }]);
    expect(highlightParts("山田 **", ["太郎"])).toEqual([{ text: "山田 **", hit: false }]);
  });

  it("<mark> で包むだけで、文字は変えない", () => {
    const html = renderToStaticMarkup(<HighlightText text="品川区の家" terms={["品川"]} />);
    expect(html).toContain("<mark");
    expect(html.replace(/<[^>]+>/g, "")).toBe("品川区の家");
    expect(renderToStaticMarkup(<HighlightText text="大田区" terms={[]} />)).toBe("大田区");
  });
});

describe("色付けの組み込み(M55)", () => {
  it("物件一覧: 検索の対象の住所・物件名・地番だけ(サーバーと同じ書き方の候補+半角)", () => {
    expect(props).toContain("searchText ? [...new Set(searchVariants(searchText).flatMap((v) => [v, displayHalfWidth(v)]))] : []");
    expect(props.match(/<HighlightText text=\{displayHalfWidth\(property\.address\)\} terms=\{searchHighlight\} \/>/g)).toHaveLength(2);
    expect(props.match(/<HighlightText text=\{property\.buildingName\} terms=\{searchHighlight\} \/>/g)).toHaveLength(2);
    expect(props).toContain("<HighlightText text={displayHalfWidth(property.lotNumber)} terms={searchHighlight} />");
    // 所有者の欄はこの検索の対象ではない
    expect(props).not.toMatch(/<InquirerOrOwnerNames[^>]*terms=/);
  });

  it("所有者のひも付けの検索: 出している(伏せ済みの)名前・かな・住所の中だけ", () => {
    expect(owners).toContain("<HighlightText text={h.name} terms={hitTerms} />");
    expect(owners).toContain("<HighlightText terms={hitTerms} text={[");
    expect(owners).toContain("hitQuery ? [...new Set([...nameSearchVariants(hitQuery), ...searchVariants(hitQuery)])] : []");
  });
});

describe("変更履歴の「もっと見る」(M58)", () => {
  it("ページの番号はやめ、続きを下に足す(同じ行は足さない)", () => {
    expect(history).not.toContain("前へ");
    expect(history).not.toContain("次へ");
    expect(history).toContain("onClick={() => void fetchLogs(page + 1)}");
    expect(history).toContain("もっと見る");
    expect(history).toContain("return [...prev, ...rows.filter((l) => !seen.has(l.id))];");
  });

  it("条件を変えたら1ページ目から入れ替え、前の条件の続きは足さない", () => {
    expect(history).toContain("fetchLogs(1);");
    expect(history).toContain("if (seq !== fetchSeqRef.current) return;");
    expect(history).toContain("}, [propertyId, fieldNameFilter, sourceFilter, dateFrom, dateTo]);");
  });

  it("続きの失敗は表を残してボタンのそばに出す。読めたときだけページを進める", () => {
    const at = history.indexOf("if (more) {\n        // 表は残す");
    expect(at).toBeGreaterThan(-1);
    expect(history).toContain("setMoreError(message);");
    expect(history.indexOf("setPage(target);")).toBeGreaterThan(history.indexOf("const json = await apiFetchChangeLogs(propertyId, target, {"));
  });
});
