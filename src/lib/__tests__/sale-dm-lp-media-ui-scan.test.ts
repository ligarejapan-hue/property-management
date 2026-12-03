import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const FILES = [
  "src/components/sale-dm/lp-asset-library.tsx",
  "src/components/sale-dm/lp-media-panel.tsx",
  "src/app/(dashboard)/admin/lp-assets/page.tsx",
].map((f) => [f, readFileSync(path.resolve(process.cwd(), f), "utf8").replace(/\r\n/g, "\n")] as const);

describe("LP写真の画面: 公開口だけを使い、生HTMLを流し込まない", () => {
  for (const [f, src] of FILES) {
    it(`${f}: /uploads/ を書かない・dangerouslySetInnerHTML を使わない・img src は LP_ASSET_URL か figureDataUrl 経由・createObjectURL を使わない`, () => {
      expect(src).not.toContain("/uploads/");
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toContain("createObjectURL");
      // 2026-12-03: 写真は SequentialImage(1枚ずつ順番に読む <img>)で出す。どちらも src={…} の決まりは同じ。
      const imgTags = [...src.matchAll(/<(?:img|SequentialImage)\b/g)];
      const srcAttrs = [...src.matchAll(/\bsrc=\{([^}]+)\}/g)];
      expect(imgTags.length).toBeGreaterThan(0);
      // <img> の数と src={…} の数が一致すること(素の src="…" が紛れていない確認)。
      expect(srcAttrs.length).toBe(imgTags.length);
      for (const m of srcAttrs) expect(m[1]).toMatch(/LP_ASSET_URL\(|figureDataUrl\(/);
    });
  }
  it("ライブラリは貼り付け(Ctrl+V)とドロップを受け、端末側で縮小してから送る", () => {
    const src = FILES[0][1];
    expect(src).toContain("onPaste");
    expect(src).toContain("onDrop");
    expect(src).toContain("prepareLpAssetForUpload(");
  });
  it("管理者向け「LPの写真」はLPメニューの中にある(画面すっきり化 第2回で左メニューから移した)", () => {
    const lp = readFileSync(path.resolve(process.cwd(), "src/app/(dashboard)/lp/page.tsx"), "utf8");
    expect(lp).toMatch(/href:\s*"\/admin\/lp-assets"[^}]*minRole:\s*"admin"/);
  });
  it("LP型パネルは枠ごとに『外す』を持ち(ヒーロー・節)、LP型ごとに作り直される", () => {
    const panelSrc = readFileSync(path.resolve(process.cwd(), "src/components/sale-dm/lp-media-panel.tsx"), "utf8");
    const count = (panelSrc.match(/外す/g) ?? []).length;
    expect(count).toBeGreaterThanOrEqual(2);
    const managerSrc = readFileSync(path.resolve(process.cwd(), "src/components/sale-dm/lp-variant-manager.tsx"), "utf8");
    expect(managerSrc).toContain("key={mediaFor.id}");
  });
  it("写真ライブラリの追加は、途中で失敗しても成功分の反映(finally での onAssetsChanged)を止めない", () => {
    const src = FILES[0][1];
    expect(src).toContain("finally");
    expect(src).toContain("uploaded > 0");
  });
  it("写真ライブラリの追加は5枚で打ち切らない(バッチ全件を処理する)", () => {
    const src = FILES[0][1];
    expect(src).not.toMatch(/\.slice\(0,/);
  });
  it("LP型パネルの保存後リロード失敗は、保存成功とは別に案内する", () => {
    const panelSrc = readFileSync(path.resolve(process.cwd(), "src/components/sale-dm/lp-media-panel.tsx"), "utf8");
    expect(panelSrc).toContain("最新の状態を読み込めませんでした");
  });
  it("LPの写真の削除は、一覧の再読み込みが失敗しても削除自体をローカルで反映する", () => {
    const src = FILES[2][1];
    expect(src).toContain("一覧の再読み込みに失敗しました");
    expect(src).toContain("filter((x) => x.id !== ");
  });
});
