/**
 * 画面の動きの改善 P5-2(M31 週の予定を横に滑らせる・M33 数字を 0 から数え上げる)。
 * vitest は node 環境のため、決まりは純関数で、部品は renderToStaticMarkup で、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { weekSlideDirection } from "@/lib/ui/week-slide";
import { CountUp } from "@/components/ui/count-up";
import { MOTION_MS } from "@/lib/ui/motion";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const css = read("src/app/globals.css");
const week = read("src/components/home/home-week-calendar.tsx");
const kpi = read("src/components/home/home-kpi-summary.tsx");

describe("週の予定を滑らせる向き(src/lib/ui/week-slide.ts)", () => {
  it("先の週へ=右から・前の週へ=左から", () => {
    expect(weekSlideDirection("2026-12-21", "2026-12-28")).toBe("next");
    expect(weekSlideDirection("2026-12-21", "2026-12-14")).toBe("prev");
    expect(weekSlideDirection("2026-12-28", "2027-01-04")).toBe("next");
  });

  it("初めて出したとき・同じ週・形の違う値は滑らせない", () => {
    expect(weekSlideDirection(null, "2026-12-21")).toBeNull();
    expect(weekSlideDirection("2026-12-21", "2026-12-21")).toBeNull();
    expect(weekSlideDirection("x", "2026-12-21")).toBeNull();
  });
});

describe("週の予定の配線(M31)", () => {
  it("週の始まりが変わったときだけ向きを決め、中身を入れ替えて滑らせる", () => {
    expect(week).toContain("if (shownWeek !== data.weekStart) {");
    expect(week).toContain("setSlide(weekSlideDirection(shownWeek, data.weekStart));");
    expect(week).toContain('<div key={data.weekStart} data-pm-week-slide={slide ?? undefined} className={slideCls}>');
    expect(week).toContain('"animate-pm-week-next motion-reduce:animate-none"');
    expect(week).toContain('"animate-pm-week-prev motion-reduce:animate-none"');
  });

  it("滑る動きは --pm-dur-panel・横へはみ出さない", () => {
    expect(css).toContain("--animate-pm-week-next: pm-week-next var(--pm-dur-panel) var(--ease-out-soft);");
    expect(css).toContain("--animate-pm-week-prev: pm-week-prev var(--pm-dur-panel) var(--ease-out-soft);");
    expect(css).toMatch(/@keyframes pm-week-next \{\s*from \{\s*opacity: 0;\s*transform: translateX\(24px\);/);
    expect(css).toMatch(/@keyframes pm-week-prev \{\s*from \{\s*opacity: 0;\s*transform: translateX\(-24px\);/);
    expect(week).toMatch(/<div className="overflow-hidden">\s*<div key=\{data\.weekStart\}/);
  });
});

describe("数え上げ(M33・CountUp)", () => {
  it("数は CSS の変数に入れ、読み上げは最後の数だけ", () => {
    const html = renderToStaticMarkup(<CountUp value={12} />);
    expect(html).toContain('style="--pm-n:12"');
    expect(html).toContain('<span class="sr-only">12</span>');
    expect(html).toContain("data-pm-count");
  });

  it("負の数・小数・数でない値は 0 以上の整数にそろえる", () => {
    expect(renderToStaticMarkup(<CountUp value={-3} />)).toContain('style="--pm-n:0"');
    expect(renderToStaticMarkup(<CountUp value={2.6} />)).toContain('style="--pm-n:3"');
    expect(renderToStaticMarkup(<CountUp value={Number.NaN} />)).toContain('style="--pm-n:0"');
  });

  it("0.5秒(--pm-dur-count)で 0 から。見た目の数は読み上げに出さない。視差効果を減らす人には動かさない", () => {
    expect(css).toContain("--pm-dur-count: 500ms;");
    expect(css).toMatch(/@property --pm-n \{\s*syntax: "<integer>";\s*initial-value: 0;\s*inherits: false;/);
    expect(css).toContain('content: counter(pm-n) / "";');
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\.pm-count \{\s*animation: pm-count-up var\(--pm-dur-count\)/);
    expect(css).toMatch(/@keyframes pm-count-up \{\s*from \{\s*--pm-n: 0;/);
    expect(MOTION_MS).not.toHaveProperty("count");
  });

  it("ホームの件数の札の大きい数に使う", () => {
    expect(kpi).toContain("<CountUp value={t.count} />");
  });
});
