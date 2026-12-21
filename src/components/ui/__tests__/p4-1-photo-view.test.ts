/**
 * 画面の動きの改善 P4-1(M29 写真をぼんやりからくっきりに・M28 押した場所から大きく)。
 * vitest は node 環境のため、決まりは純関数で、配線はソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { zoomFromTransform } from "@/lib/ui/zoom-from";
import { MOTION_MS } from "@/lib/ui/motion";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const css = read("src/app/globals.css");
const hook = read("src/hooks/use-zoom-from.ts");
const photo = read("src/components/properties/photo-tab.tsx");
const building = read("src/components/buildings/building-photo-tab.tsx");
const seq = read("src/components/ui/sequential-image.tsx");

describe("押した場所から大きくする決まり(src/lib/ui/zoom-from.ts)", () => {
  it("大きく出した枠を、押した写真の真ん中・大きさに見えるように動かす(縦横の比は変えない)", () => {
    const from = { left: 100, top: 200, width: 100, height: 100 };
    const to = { left: 300, top: 100, width: 600, height: 400 };
    // 真ん中: from=(150,250) to=(600,300) → (-450,-50)。比: min(100/600, 100/400)=0.167
    expect(zoomFromTransform(from, to)).toBe("translate(-450px, -50px) scale(0.167)");
  });

  it("大きさが分からないときは動かさない", () => {
    const ok = { left: 0, top: 0, width: 10, height: 10 };
    expect(zoomFromTransform({ ...ok, width: 0 }, ok)).toBeNull();
    expect(zoomFromTransform(ok, { ...ok, height: 0 })).toBeNull();
    expect(zoomFromTransform(ok, { ...ok, left: Number.NaN })).toBeNull();
  });

  it("動きの時間は CSS の --pm-dur-panel と同じ", () => {
    expect(css).toContain(`--pm-dur-panel: ${MOTION_MS.panel}ms;`);
    expect(hook).toContain("transform var(--pm-dur-panel) var(--ease-out-soft)");
    expect(hook).toContain("setTimeout(finish, MOTION_MS.panel);");
  });
});

describe("大きく出す覆い(useZoomFrom)", () => {
  it("視差効果を減らす人・押した写真が無いときは動かさずにすぐ閉じる", () => {
    expect(hook).toContain("if (!panel || !origin || !origin.isConnected || prefersReducedMotion()) return;");
    expect(hook).toMatch(/const t = panel && origin\?\.isConnected && !prefersReducedMotion\(\)/);
  });

  it("閉じたら押した写真へフォーカスを戻す。Esc で閉じる(開いている間だけ聞く)", () => {
    expect(hook).toContain("if (origin?.isConnected) origin.focus({ preventScroll: true });");
    expect(hook).toMatch(/if \(!isOpen\) return;[\s\S]*?e\.key === "Escape"[\s\S]*?close\(\);/);
    expect(hook).toContain('window.removeEventListener("keydown", onKey);');
  });

  for (const [name, src] of [["物件の写真タブ", photo], ["棟の写真タブ", building]] as const) {
    it(`${name}: 押した写真を覚えて開き、外側・閉じるボタンは元の位置へ戻して閉じる`, () => {
      expect(src).toContain("const { open: openZoom, attachPanel: attachZoomPanel, close: closeZoom } = useZoomFrom(lightboxPhoto !== null, () => setLightboxPhoto(null));");
      expect(src).toMatch(/openZoom\(e\.currentTarget\);\s*setLightboxPhoto\(photo\);/);
      expect(src).toContain("ref={attachZoomPanel}");
      expect(src.match(/onClick=\{closeZoom\}/g)).toHaveLength(2);
      expect(src).not.toContain("setLightboxPhoto(null)}");
      expect(src).toMatch(/aria-label="閉じる"\s+autoFocus\s+onClick=\{closeZoom\}/);
      expect(src).toContain("animate-pm-backdrop-in motion-reduce:animate-none");
    });
  }
});

describe("ぼんやりからくっきり(M29)", () => {
  it("読み終わった写真だけ。視差効果を減らす人には動かさない", () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\[data-seq-image="loaded"\] > img \{\s*animation: pm-img-in var\(--pm-dur-panel\)/);
    expect(css).toMatch(/@keyframes pm-img-in \{\s*from \{\s*opacity: 0;\s*filter: blur\(8px\);/);
  });

  it("読む順番・URL の渡し方は今のまま(読み終わりの印は今の data-seq-image)", () => {
    expect(seq).toContain("data-seq-image={status}");
    expect(seq).toContain("src={granted ? src : undefined}");
    expect(seq).toContain("sharedImageLoadQueue().register(");
  });
});
