/**
 * 画面の動きの改善 P2-3(M38 伸びる長い文の欄と文字数・M54 「続きを読む」でその場で全文)。
 * vitest は node 環境のため、決まりは純関数で、描画は renderToStaticMarkup、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import {
  NEAR_LIMIT_RATIO,
  clampSteps,
  countChars,
  counterView,
  growHeight,
  hasMoreText,
} from "@/lib/ui/long-text";
import { GrowTextarea } from "../grow-textarea";
import { ExpandableText } from "../expandable-text";
import { COMMENT_BODY_MAX } from "@/components/properties/comment-tab";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

describe("決まり(src/lib/ui/long-text.ts)", () => {
  it("文字数は前後の空白を数えない(保存のときと同じ数え方)", () => {
    expect(countChars("")).toBe(0);
    expect(countChars("  あいう \n")).toBe(3);
    expect(countChars("あ\nい")).toBe(3);
  });

  it("上限が無い欄は「n文字」だけ", () => {
    expect(counterView(0)).toEqual({ label: "0文字", tone: "plain" });
    expect(counterView(12345)).toEqual({ label: "12345文字", tone: "plain" });
  });

  it("上限の9割から「もうすぐ上限」(見本の 180 / 200)", () => {
    expect(NEAR_LIMIT_RATIO).toBe(0.9);
    expect(counterView(179, 200)).toEqual({ label: "179 / 200", tone: "plain" });
    expect(counterView(180, 200)).toEqual({ label: "180 / 200", tone: "near" });
    expect(counterView(1799, 2000).tone).toBe("plain");
    expect(counterView(1800, 2000).tone).toBe("near");
    expect(counterView(2000, 2000)).toEqual({ label: "2000 / 2000", tone: "near" });
  });

  it("上限を超えたら色だけでなく文でも知らせる", () => {
    expect(counterView(2001, 2000)).toEqual({ label: "2001 / 2000・上限を超えています", tone: "over" });
  });

  it("欄の高さは中身に合わせ、上限で止めて中で動かす", () => {
    expect(growHeight(60, 320)).toEqual({ height: 60, scroll: false });
    expect(growHeight(60.4, 320)).toEqual({ height: 61, scroll: false });
    expect(growHeight(320, 320)).toEqual({ height: 320, scroll: false });
    expect(growHeight(321, 320)).toEqual({ height: 320, scroll: true });
  });

  it("「続きを読む」は中身が切った高さより長いときだけ(1px の揺れは見ない)", () => {
    expect(hasMoreText(40, 40)).toBe(false);
    expect(hasMoreText(41, 40)).toBe(false);
    expect(hasMoreText(42, 40)).toBe(true);
    expect(hasMoreText(20, 40)).toBe(false);
  });

  it("開く: 中身の高さへ伸ばす(伸びきったら上限を外すのは部品)・動きを減らす人はすぐ上限なし", () => {
    expect(clampSteps(true, 123.2, false)).toEqual(["124px"]);
    expect(clampSteps(true, 123, true)).toEqual(["none"]);
  });

  it("閉じる: 今の高さに止めてから「N 行ぶん」へ縮める・動きを減らす人はすぐ", () => {
    expect(clampSteps(false, 300, false)).toEqual(["300px", ""]);
    expect(clampSteps(false, 300, true)).toEqual([""]);
  });
});

describe("伸びる欄(grow-textarea.tsx)", () => {
  it("上限のある欄は「n / 上限」・前後の空白は数えない・maxlength は付けない", () => {
    const html = renderToStaticMarkup(<GrowTextarea value="  あいう  " max={2000} onChange={() => {}} rows={2} />);
    expect(html).toContain(">3 / 2000<");
    expect(html).not.toMatch(/maxlength/i);
    expect(html).toContain('data-pm-grow=""');
    expect(html).toContain('data-pm-counter="plain"');
    expect(html).toContain('rows="2"');
  });

  it("上限が無い欄は「n文字」", () => {
    const html = renderToStaticMarkup(<GrowTextarea value="abc" onChange={() => {}} />);
    expect(html).toContain(">3文字<");
  });

  it("文字数は欄の説明として結ぶ(元の説明=エラーの id も残す)", () => {
    const html = renderToStaticMarkup(<GrowTextarea value="" aria-describedby="err-note" onChange={() => {}} />);
    const counterId = html.match(/<span id="([^"]+)" data-pm-counter/)?.[1];
    expect(counterId).toBeTruthy();
    expect(html).toContain(`aria-describedby="err-note ${counterId}"`);
    // 打つたびに読み上げない
    expect(html).not.toContain("aria-live");
  });

  it("上限を超えたら赤の印(保存は止めない=欄は押せないようにしない)", () => {
    const html = renderToStaticMarkup(<GrowTextarea value={"あ".repeat(2001)} max={2000} onChange={() => {}} />);
    expect(html).toContain('data-pm-counter="over"');
    expect(html).toContain("上限を超えています");
    expect(html).not.toContain("disabled");
  });

  it("部品は決まりの純関数を使う・ms の数字を持たない", () => {
    const src = read("src/components/ui/grow-textarea.tsx");
    expect(src).toContain("counterView(countChars(value), max)");
    expect(src).toContain("growHeight(");
    expect(src).not.toMatch(/maxLength=/);
  });
});

describe("続きを読む(expandable-text.tsx)", () => {
  it("作った直後は閉じた枠だけ(測るまでボタンを出さない)", () => {
    const html = renderToStaticMarkup(<ExpandableText>長い文</ExpandableText>);
    expect(html).toContain('data-pm-clamp=""');
    expect(html).toContain('data-open="false"');
    expect(html).toContain("--pm-lines:2");
    expect(html).not.toContain("続きを読む");
  });

  it("行数を変えられる", () => {
    expect(renderToStaticMarkup(<ExpandableText lines={3}>x</ExpandableText>)).toContain("--pm-lines:3");
  });

  it("ボタンは開閉の状態と対象を持つ・Button 部品(キーボードで押せる)", () => {
    const src = read("src/components/ui/expandable-text.tsx");
    expect(src).toContain("aria-expanded={open}");
    expect(src).toContain("aria-controls={id}");
    expect(src).toContain('{open ? "閉じる" : "続きを読む"}');
    expect(src).toContain("<Button");
    expect(src).toContain("clampSteps(opening, body.offsetHeight, reducedMotion())");
    expect(src).toContain("hasMoreText(body.offsetHeight, el.clientHeight)");
    // 切った所の下のリンクへ Tab で入ったら開く
    expect(src).toMatch(/onFocus=\{\(e\) => \{\s*if \(!open && more/);
    // 伸びきったら上限を外す
    expect(src).toContain('e.propertyName === "max-height" && open) e.currentTarget.style.maxHeight = "none"');
  });

  it("CSS: 閉じたときだけ N 行ぶん・時間は P1a の開閉と同じ・動きを減らす人には動かさない", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain('[data-pm-clamp][data-open="false"] {\n  max-height: calc(var(--pm-lines, 2) * 1.5em);\n  max-height: calc(var(--pm-lines, 2) * 1lh);\n}');
    const at = css.indexOf("@media (prefers-reduced-motion: no-preference) {\n  [data-pm-clamp] {");
    expect(at).toBeGreaterThan(0);
    expect(css.slice(at, at + 200)).toContain("transition: max-height var(--pm-dur-collapse) var(--ease-out-soft);");
    // 動きを減らす人向けの外の決まりで transition を付けない
    expect(count(css, /\[data-pm-clamp\] \{\n\s+transition/g)).toBe(1);
  });
});

describe("配線(plan.md の対象の画面)", () => {
  it("経緯のメモ(コメント): 伸びる欄・上限=サーバーと同じ2000", () => {
    const src = read("src/components/properties/comment-tab.tsx");
    const route = read("src/app/api/properties/[id]/comments/route.ts");
    expect(route).toMatch(/body: z\.string\(\)\.min\(1, "[^"]+"\)\.max\(2000\)/);
    expect(COMMENT_BODY_MAX).toBe(2000);
    expect(src).toContain("max={COMMENT_BODY_MAX}");
    expect(src).not.toContain("<textarea");
    // 送るのは前後の空白を除いた本文=数え方(countChars)と同じ
    expect(src).toContain("postComment(propertyId, body.trim(), parentId)");
  });

  it("経緯のメモ(コメント): 本文と返信を「続きを読む」で", () => {
    const src = read("src/components/properties/comment-tab.tsx");
    expect(count(src, /<ExpandableText className="text-sm[^"]*whitespace-pre-wrap/g)).toBe(2);
    expect(count(src, /<CommentBody body=\{(comment|reply)\.body\} \/>\n\s+<\/ExpandableText>/g)).toBe(2);
  });

  it("物件の備考・建築備考: 伸びる欄・上限なし(max も maxLength も渡さない)", () => {
    const src = read("src/components/properties/property-edit-form.tsx");
    const at = src.indexOf('field.type === "textarea" ? (');
    const block = src.slice(at, src.indexOf("</FieldShake>", at));
    expect(block).toContain("<GrowTextarea");
    expect(block).not.toMatch(/\bmax=\{|maxLength=/);
    expect(block).toContain("aria-describedby={fieldError?.key === field.key ? fieldErrorId(field.key) : undefined}");
    expect(block).toContain("resize-none");
  });

  it("依頼の本文: 伸びる欄・上限なし(サーバーへ送らない)・コピーの ref はそのまま", () => {
    const src = read("src/components/deals/deal-request-draft.tsx");
    expect(src).toMatch(/<GrowTextarea\n\s+ref=\{area\} value=\{text\} rows=\{16\} maxHeight=\{560\}/);
    expect(src).not.toContain("<textarea");
    expect(src).toContain("onCopy={logCopy}");
    expect(src).not.toMatch(/GrowTextarea[^>]*\bmax=/);
  });

  it("物件の変更履歴: 変更前・変更後の値を1行で切らず「続きを読む」で", () => {
    const src = read("src/components/properties/history-tab.tsx");
    expect(count(src, /<ExpandableText className="break-words"><span className="rounded bg-(red|green)-50/g)).toBe(2);
    expect(src).not.toContain("max-w-[200px] truncate");
  });

  it("取引の経緯は P1b の開閉(CollapsePanel)がもう入っている=作り直さない", () => {
    const src = read("src/components/history-timeline/history-timeline.tsx");
    expect(src).toContain("<CollapsePanel open={isOpen} id={id}>");
    expect(src).not.toContain("ExpandableText");
  });
});
