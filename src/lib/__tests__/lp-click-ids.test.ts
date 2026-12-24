import { describe, it, expect } from "vitest";
import {
  LP_CLICK_ID_KEEP_SCRIPT,
  LP_CLICK_ID_STORAGE_KEY,
  lpClickIdKinds,
  normalizeLpClickId,
} from "../sale-dm-letter/lp-click-ids";
import { clickIdQuery, readAdParams, safeAdQuery } from "../sale-dm-letter/lp-public";

// 広告のクリックID(広告の成約データを送り返す準備 Phase 1・2026-12-20 発注者)。

const get = (m: Record<string, string>) => (k: string) => (k in m ? m[k] : null);

describe("normalizeLpClickId(許可リスト)", () => {
  it("広告の会社が付ける形(英数字と . _ - ・英字1つ以上)は通す・前後の空白は除く", () => {
    for (const v of ["Cj0KCQiA1234567890abc_-XYZ", "0AAAAA-abc", "YSS.1001234567.EAIaIQobChMI", "a"]) {
      expect(normalizeLpClickId(v)).toBe(v);
    }
    expect(normalizeLpClickId("  Cj0KCQ  ")).toBe("Cj0KCQ");
    expect(normalizeLpClickId("x".repeat(256))).toBe("x".repeat(256));
  });
  it("電話番号・メール・空白・記号・長すぎる値・空は保存しない(切り詰めない)", () => {
    for (const v of ["090-1234-5678", "09012345678", "81.90.1234.5678", "taro@example.com", "a b", "<script>", "a/b", "a%20b", "x".repeat(257), "", "   ", "あいう"]) {
      expect(normalizeLpClickId(v)).toBeNull();
    }
    expect(normalizeLpClickId(null)).toBeNull();
    expect(normalizeLpClickId(undefined)).toBeNull();
  });
});

describe("readAdParams(クリックID)", () => {
  it("5種類を読み、規則外は null", () => {
    const p = readAdParams(get({ gclid: "G1abc", gbraid: "0AAAA-b", wbraid: "Wb_1", yclid: "YSS.1.abc", oppref: "op-ref1", utm_source: "google" }));
    expect(p).toMatchObject({ gclid: "G1abc", gbraid: "0AAAA-b", wbraid: "Wb_1", yclid: "YSS.1.abc", oppref: "op-ref1", utmSource: "google" });
    const bad = readAdParams(get({ gclid: "x".repeat(500), gbraid: "090-1234-5678", yclid: "a@b.c", oppref: "a b" }));
    expect(bad).toMatchObject({ gclid: null, gbraid: null, wbraid: null, yclid: null, oppref: null });
  });
  it("Google のタグに付け直すのは Google のクリックIDだけ(Yahoo!・ChatGPT の印は渡さない)", () => {
    const q = safeAdQuery(readAdParams(get({ gclid: "G1", gbraid: "GB1", wbraid: "WB1", yclid: "Y1", oppref: "O1" })));
    expect(q).toBe("?gclid=G1&gbraid=GB1&wbraid=WB1");
  });
  it("受け口の戻るリンク用: 規則どおりのクリックIDだけ(utm は付けない)", () => {
    expect(clickIdQuery(readAdParams(get({ gclid: "G1", yclid: "Y.1", utm_source: "google", oppref: "a b" })))).toBe("?gclid=G1&yclid=Y.1");
    expect(clickIdQuery(readAdParams(get({})))).toBe("");
  });
});

describe("lpClickIdKinds(値は返さず種類だけ)", () => {
  it("Google は gclid / gbraid / wbraid のどれか・規則外は数えない", () => {
    expect(lpClickIdKinds({ gbraid: "GB1", yclid: "Y1", oppref: "O1" })).toEqual(["google", "yahoo", "chatgpt"]);
    expect(lpClickIdKinds({ gclid: "090-1234-5678" })).toEqual([]);
    expect(lpClickIdKinds({})).toEqual([]);
  });
});

// ── ブラウザで動く「タブの中に覚える」スクリプト(固定文字列)を、最小の偽物の画面で動かす ──
type FakeInput = { type: string; name: string; value: string };
function makeEnv(search: string, stored: string | null, forms: Array<FakeInput[]>, opts: { noStorage?: boolean } = {}) {
  const store = new Map<string, string>();
  if (stored !== null) store.set(LP_CLICK_ID_STORAGE_KEY, stored);
  const formEls = forms.map((inputs) => ({
    inputs,
    querySelector(sel: string) {
      const m = /^input\[name="([^"]+)"\]$/.exec(sel);
      return m ? inputs.find((i) => i.name === m[1]) ?? null : null;
    },
    appendChild(el: FakeInput) {
      inputs.push(el);
    },
  }));
  const sessionStorage = opts.noStorage ? undefined : {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
  const window = { sessionStorage, URLSearchParams };
  const location = { search };
  const document = {
    querySelectorAll: (sel: string) => (sel === "form[data-inquiry]" ? formEls : []),
    createElement: () => ({ type: "", name: "", value: "" }),
  };
  return { window, location, document, store, formEls };
}
function run(env: ReturnType<typeof makeEnv>) {
  new Function("window", "location", "document", "URLSearchParams", LP_CLICK_ID_KEEP_SCRIPT)(env.window, env.location, env.document, URLSearchParams);
}

describe("LP_CLICK_ID_KEEP_SCRIPT(タブを閉じるまで覚える)", () => {
  it("URL の印を覚え、隠し欄が無いフォームに足す(サーバーが書いた欄は重ねない)", () => {
    const env = makeEnv("?gclid=G1abc&utm_source=google", null, [[{ type: "hidden", name: "gclid", value: "G1abc" }], []]);
    run(env);
    // 2026-12-24 から utm も一緒に覚える(広告から来てページを移っても、どこから来たかが残る)。
    expect(JSON.parse(env.store.get(LP_CLICK_ID_STORAGE_KEY)!)).toEqual({ gclid: "G1abc", utm_source: "google" });
    expect(env.formEls[0].inputs.filter((i) => i.name === "gclid")).toHaveLength(1);
    expect(env.formEls[1].inputs).toEqual([
      { type: "hidden", name: "gclid", value: "G1abc" },
      { type: "hidden", name: "utm_source", value: "google" },
    ]);
  });
  it("utm だけで来ても覚え、印の無いページの申込に足す(SmartNews はクリックIDが無い)", () => {
    const env = makeEnv("?utm_source=smartnews&utm_medium=display&utm_campaign=c1", null, [[]]);
    run(env);
    const env2 = makeEnv("", env.store.get(LP_CLICK_ID_STORAGE_KEY)!, [[]]);
    run(env2);
    expect(env2.formEls[0].inputs).toEqual([
      { type: "hidden", name: "utm_source", value: "smartnews" },
      { type: "hidden", name: "utm_medium", value: "display" },
      { type: "hidden", name: "utm_campaign", value: "c1" },
    ]);
  });
  it("同じタブで別の広告(utm だけ)から来直しても、最初に覚えた印を残す(最初に来た広告・2026-12-24)", () => {
    const env = makeEnv("?utm_source=yahoo", JSON.stringify({ gclid: "OLD1" }), [[]]);
    run(env);
    expect(JSON.parse(env.store.get(LP_CLICK_ID_STORAGE_KEY)!)).toEqual({ gclid: "OLD1" });
    expect(env.formEls[0].inputs).toEqual([{ type: "hidden", name: "gclid", value: "OLD1" }]);
  });
  it("utm は制御文字を除き前後の空白を取り、200字まで(空になったら覚えない)", () => {
    const long = "あ".repeat(250);
    const env = makeEnv(`?utm_source=${encodeURIComponent(" goo\u0007gle ")}&utm_term=${encodeURIComponent(long)}&utm_medium=${encodeURIComponent("\u0001 ")}`, null, [[]]);
    run(env);
    const kept = JSON.parse(env.store.get(LP_CLICK_ID_STORAGE_KEY)!);
    expect(kept.utm_source).toBe("google");
    expect([...kept.utm_term]).toHaveLength(200);
    expect(kept).not.toHaveProperty("utm_medium");
  });
  it("ほかの公開名へ移った(URL に印が無い)ページでも、覚えた印をフォームに足す", () => {
    const env = makeEnv("", JSON.stringify({ yclid: "YSS.1.abc", oppref: "op1" }), [[]]);
    run(env);
    expect(env.formEls[0].inputs).toEqual([
      { type: "hidden", name: "yclid", value: "YSS.1.abc" },
      { type: "hidden", name: "oppref", value: "op1" },
    ]);
  });
  it("別の広告のクリック(URL に印あり)が来ても置き換えない・サーバーが今の URL から書いた欄は最初の印にそろえる", () => {
    const env = makeEnv("?yclid=YSS.2&utm_source=yahoo", JSON.stringify({ gclid: "OLD1", utm_source: "google" }), [[
      { type: "hidden", name: "yclid", value: "YSS.2" },
      { type: "hidden", name: "utm_source", value: "yahoo" },
    ]]);
    run(env);
    expect(JSON.parse(env.store.get(LP_CLICK_ID_STORAGE_KEY)!)).toEqual({ gclid: "OLD1", utm_source: "google" });
    // 最初の広告と混ぜない: 最初の印に無い鍵(yclid)は空にする(受け口は空を NULL にする)。
    expect(env.formEls[0].inputs).toEqual([
      { type: "hidden", name: "yclid", value: "" },
      { type: "hidden", name: "utm_source", value: "google" },
      { type: "hidden", name: "gclid", value: "OLD1" },
    ]);
  });
  it("覚えた印が規則外だけ(使えない)なら、まだ覚えていないのと同じ=URL の印を覚える", () => {
    const env = makeEnv("?wbraid=WB1", JSON.stringify({ gclid: "090-1234-5678" }), [[]]);
    run(env);
    expect(JSON.parse(env.store.get(LP_CLICK_ID_STORAGE_KEY)!)).toEqual({ wbraid: "WB1" });
    expect(env.formEls[0].inputs).toEqual([{ type: "hidden", name: "wbraid", value: "WB1" }]);
  });
  it("印の無いページから入って、あとで広告の印つき URL を開いたら、その広告を覚える", () => {
    const env = makeEnv("", null, [[]]);
    run(env);
    expect(env.store.has(LP_CLICK_ID_STORAGE_KEY)).toBe(false);
    const env2 = makeEnv("?utm_source=smartnews", null, [[]]);
    run(env2);
    expect(JSON.parse(env2.store.get(LP_CLICK_ID_STORAGE_KEY)!)).toEqual({ utm_source: "smartnews" });
  });
  it("規則外の値は URL からも覚えた値からも使わない(電話・メール・タグ)", () => {
    const env = makeEnv("?gclid=090-1234-5678&yclid=a%40b.c", JSON.stringify({ oppref: "<script>", gbraid: 123 }), [[]]);
    run(env);
    expect(env.formEls[0].inputs).toEqual([]);
    const env2 = makeEnv("", "{壊れたJSON", [[]]);
    run(env2);
    expect(env2.formEls[0].inputs).toEqual([]);
  });
  it("sessionStorage が使えない端末では何もしない(落ちない)", () => {
    const env = makeEnv("?gclid=G1", null, [[]], { noStorage: true });
    expect(() => run(env)).not.toThrow();
    expect(env.formEls[0].inputs).toEqual([]);
  });
  it("クッキー・長く残る保存(localStorage)は使わない", () => {
    expect(LP_CLICK_ID_KEEP_SCRIPT).not.toMatch(/cookie|localStorage/i);
    expect(LP_CLICK_ID_KEEP_SCRIPT).not.toContain("</");
  });
});
