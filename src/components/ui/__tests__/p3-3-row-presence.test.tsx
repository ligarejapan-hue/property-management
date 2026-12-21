/**
 * 画面の動きの改善 P3-3(M19 行を足したら色付きで入れ・消したら縮めて消す／M56 空の画面に最初の1件を入れるボタン)。
 * vitest は node 環境のため、決まりは純関数・見た目は renderToStaticMarkup・配線はソースの文字で確かめる。
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { RowPresence } from "@/components/ui/row-presence";
import { afterCollapse, newIds } from "@/lib/ui/row-presence";
import { MOTION_MS } from "@/lib/ui/motion";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const attach = read("src/components/properties/attachment-tab.tsx");
const schedule = read("src/components/deals/deal-schedule.tsx");
const css = read("src/app/globals.css");
const dropZone = read("src/components/ui/file-drop-zone.tsx");

describe("決まり(src/lib/ui/row-presence.ts)", () => {
  it("初めて出すとき(前が null)は、どれも新しく入った行にしない", () => {
    expect(newIds(null, ["a", "b"])).toEqual([]);
  });

  it("前の並びに無かった ID だけを、今の並びの順で返す", () => {
    expect(newIds(new Set(["a", "c"]), ["b", "a", "d", "c"])).toEqual(["b", "d"]);
    expect(newIds(new Set(["a", "b"]), ["a"])).toEqual([]);
  });

  it("縮める動きの終わりまで待つ(視差効果を減らす人はすぐ)", async () => {
    vi.useFakeTimers();
    try {
      let done = false;
      void afterCollapse(false).then(() => { done = true; });
      await vi.advanceTimersByTimeAsync(MOTION_MS.collapse - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toBe(true);
      let quick = false;
      void afterCollapse(true).then(() => { quick = true; });
      await Promise.resolve();
      expect(quick).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("縮める時間は CSS の開け閉めと同じ", () => {
    expect(css).toContain(`--pm-dur-collapse: ${MOTION_MS.collapse}ms;`);
  });
});

describe("RowPresence", () => {
  it("ふだんは開いた枠で、新しく入った行だけ色付けの印", () => {
    const html = renderToStaticMarkup(<RowPresence fresh>行</RowPresence>);
    expect(html).toContain('class="pm-collapse" data-open="true"');
    expect(html).toContain("data-pm-row-in");
    expect(renderToStaticMarkup(<RowPresence>行</RowPresence>)).not.toContain("data-pm-row-in");
  });

  it("消すときは縮め、中を押せない・フォーカスできないようにする", () => {
    const html = renderToStaticMarkup(<RowPresence leaving>行</RowPresence>);
    expect(html).toContain('data-open="false"');
    expect(html).toContain("inert");
  });

  it("色は行の上に重ねる膜で描く(行が白い背景を持っていても見える・押せる所は塞がない)", () => {
    const rule = css.slice(css.indexOf("[data-pm-row-in]:not(tr)::after {"), css.indexOf("}", css.indexOf("[data-pm-row-in]:not(tr)::after {")));
    expect(css).toMatch(/\[data-pm-row-in\]:not\(tr\) \{\s*position: relative;\s*\}/);
    for (const d of ['content: "";', "position: absolute;", "inset: 0;", "pointer-events: none;", "background-color: color-mix("]) expect(rule).toContain(d);
  });

  it("色の動きは視差効果を減らさない人だけ。減らす人には動かさずに色だけ(膜の色はそのまま)", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\[data-pm-row-in\]:not\(tr\)::after \{\s*animation: pm-row-in var\(--pm-dur-flash\)/);
    expect(css).not.toMatch(/\[data-pm-row-in\] \{\s*animation/);
  });
});

describe("添付タブ", () => {
  it("各行を RowPresence で包み、新しく入った行・消える行を ID で渡す", () => {
    expect(attach).toContain("<RowPresence key={att.id} fresh={freshIds.has(att.id)} leaving={leavingId === att.id}>");
    expect(attach).toContain("useFreshIds(loading ? null : attachments.map((a) => a.id))");
  });

  it("消す動きは、サーバーで消えたのを確かめてから。縮め終わったら一覧から外して静かに読み直す", () => {
    const start = attach.indexOf("const handleDelete = async");
    const body = attach.slice(start, attach.indexOf("const handleKindChange", start));
    const order = [
      "await deleteAttachment(propertyId, id);",
      "setLeavingId(id);",
      "await afterCollapse();",
      "setAttachments((prev) => prev.filter((a) => a.id !== id));",
      "await fetchAttachmentsData({ silent: true });",
    ].map((s) => body.indexOf(s));
    for (const at of order) expect(at).toBeGreaterThan(-1);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // 謄本を消したときの親への知らせはそのまま
    expect(body).toContain("if (wasRegistry) onRegistryMutated?.();");
  });

  it("空の表示の「ファイルを選んで入れる」は、物件を編集できる人だけ。上の枠を押したのと同じ", () => {
    expect(attach).toContain('const canAddAttachment = permissions !== null && hasPermission(permissions, "property", "write");');
    expect(attach).toMatch(/\{canAddAttachment && \(\s*<Button[\s\S]*?onClick=\{\(\) => document\.getElementById\(dropZoneId\)\?\.click\(\)\}[\s\S]*?ファイルを選んで入れる/);
    expect(attach).toMatch(/<FileDropZone\s+id=\{dropZoneId\}/);
    expect(dropZone).toMatch(/<div\s+id=\{id\}\s+data-file-drop-zone/);
  });
});

describe("段取り", () => {
  it("足した段取りを一瞬色付けする(行は消さないので縮めない)", () => {
    expect(schedule).toContain("const freshIds = useFreshIds(items.map((i) => i.id));");
    expect(schedule.match(/fresh=\{freshIds\.has\(i\.id\)\}/g)).toHaveLength(2);
    expect(schedule).toContain('data-pm-row-in={fresh ? "" : undefined}');
  });
});
