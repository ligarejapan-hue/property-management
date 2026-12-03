/**
 * 写真を1枚ずつ順番に表示する部品(2026-12-03)。
 * ⚠vitest は env=node(jsdom 無し)。順番の動きは image-load-queue.test.ts で確かめ、ここでは
 * 最初の表示(待ちの枠・src を入れない)と、写真が並ぶ8か所がこの部品を使うことを確かめる。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { SequentialImage } from "../sequential-image";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("SequentialImage の最初の表示", () => {
  it("★読んでよいと言われるまで src を入れず、同じ大きさの灰色の枠とぐるぐるを出す(レイアウトがずれない)", () => {
    const html = renderToStaticMarkup(
      <SequentialImage src="/uploads/properties/p1/a.jpg" alt="写真" wrapperClassName="h-full w-full" className="h-full w-full object-cover" />,
    );
    expect(html).toContain('data-seq-image="pending"');
    expect(html).not.toContain("/uploads/properties/p1/a.jpg");
    // <img> は最初から同じ class で置いておく(見えないだけ)
    expect(html).toMatch(/<img[^>]*class="h-full w-full object-cover invisible"/);
    expect(html).toContain("animate-spin");
    expect(html).toContain("bg-gray-100");
    expect(html).toMatch(/<span[^>]*class="relative block overflow-hidden h-full w-full"/);
  });

  it("待つあいだだけ最小の高さを付けられる・width/height はそのまま渡す", () => {
    const html = renderToStaticMarkup(
      <SequentialImage src="/lp-assets/x" alt="" width={640} height={360} pendingClassName="min-h-32" className="w-full" />,
    );
    expect(html).toContain("min-h-32");
    expect(html).toContain('width="640"');
    expect(html).toContain('height="360"');
  });

  it("部品の配線: 画面に近づいたら列に入り、消えたら外し、priority はすぐ読む・読み終わり/失敗で次へ", () => {
    const src = read("src/components/ui/sequential-image.tsx");
    expect(src).toContain("new IntersectionObserver(");
    expect(src).toContain("rootMargin: SEQUENTIAL_IMAGE_ROOT_MARGIN");
    expect(src).toMatch(/io\.disconnect\(\);\s*ticket\.remove\(\);/);
    expect(src).toMatch(/if \(priority\) \{\s*ticket\.startNow\(\);/);
    expect(src).toMatch(/const handleLoad = \(\) => \{[\s\S]{0,120}finishRef\.current\?\.\(\)/);
    expect(src).toMatch(/const handleError = \(\) => \{[\s\S]{0,120}finishRef\.current\?\.\(\)/);
    // 待ちの高さは失敗のときも残す(拡大表示で再読み込みが見切れない・@codex P2)
    expect(src).toContain('status !== "loaded" && pendingClassName');
    expect(src).toContain("表示できませんでした");
    expect(src).toContain("再読み込み");
  });
});

describe("写真が並ぶ画面は、1枚ずつ順番に読む部品を使う", () => {
  const LISTS = [
    "src/components/properties/photo-tab.tsx",
    "src/components/buildings/building-photo-tab.tsx",
    "src/components/field-survey/pin-detail-panel.tsx",
    "src/components/field-survey/candidate-queue.tsx",
    "src/components/sales-sheet/editor/PhotoGalleryPanel.tsx",
    "src/components/sale-dm/lp-asset-library.tsx",
    "src/app/(dashboard)/admin/lp-assets/page.tsx",
    "src/components/sale-dm/lp-media-panel.tsx",
  ];
  for (const f of LISTS) {
    it(`${f}: 写真は SequentialImage で出し、素の <img> は残さない(図の埋め込み画像だけ例外)`, () => {
      const src = read(f);
      expect(src).toContain('import { SequentialImage } from "@/components/ui/sequential-image";');
      expect(src).toMatch(/<SequentialImage\b/);
      const raw = [...src.matchAll(/<img\b[^>]*?src=\{([^}]+)\}/g)].map((m) => m[1]);
      for (const s of raw) expect(s).toMatch(/^figureDataUrl\(/);
    });
  }

  it("拡大表示(物件・棟の写真・ピンの写真)は priority で順番待ちを飛ばす", () => {
    for (const f of LISTS.slice(0, 3)) {
      expect(read(f)).toMatch(/<SequentialImage\s+priority\b/);
    }
  });
});
