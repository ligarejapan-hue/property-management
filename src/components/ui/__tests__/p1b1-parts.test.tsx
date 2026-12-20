/**
 * 画面の動きの改善 P1b-1(共通の部品)の描画と配線。
 * vitest は node 環境のため、描画は renderToStaticMarkup、動きはソースの文字で確かめる。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { CollapsePanel } from "../collapse-panel";
import { Tabs } from "../tabs";
import { MenuButton } from "../menu-button";
import { ConfirmDialog } from "../confirm-dialog";
import { BACK_TO_TOP_AFTER_PX, shouldShowBackToTop } from "@/components/layout/back-to-top";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("M18 伸び縮みの枠(CollapsePanel)", () => {
  it("開いているときは data-open=true で、操作できる", () => {
    const html = renderToStaticMarkup(
      <CollapsePanel open id="p1" className="pl-2">
        <a href="/x">x</a>
      </CollapsePanel>,
    );
    expect(html).toContain('id="p1"');
    expect(html).toContain('class="pm-collapse"');
    expect(html).toContain('data-open="true"');
    expect(html).not.toContain("inert");
    expect(html).toContain('class="pl-2"');
  });

  it("★閉じている間も中身は作ったまま、inert で Tab・読み上げから外す", () => {
    const html = renderToStaticMarkup(
      <CollapsePanel open={false}>
        <a href="/x">x</a>
      </CollapsePanel>,
    );
    expect(html).toContain('data-open="false"');
    expect(html).toContain("inert");
    expect(html).toContain('href="/x"');
  });

  it("CSS: 行の高さで動かし、視差効果を減らす人には動かさない", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain("transition: grid-template-rows var(--pm-dur-collapse) var(--ease-out-soft);");
    const reduce = css.slice(css.indexOf(".pm-collapse {"), css.indexOf("@keyframes pm-collapse-unclip") + 400);
    expect(reduce).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.pm-collapse \{\s*transition: none;/);
  });
});

describe("M16 タブ(横に流す形)", () => {
  const tabs = [
    { key: "a", label: "基本" },
    { key: "b", label: "所有者" },
  ] as const;

  it("scroll のときは折り返さずに横へ流す・既定は折り返す", () => {
    const wrap = renderToStaticMarkup(<Tabs tabs={tabs} active="a" onChange={() => {}} idBase="t" />);
    expect(wrap).toContain("flex-wrap");
    expect(wrap).not.toContain("overflow-x-auto");
    const scroll = renderToStaticMarkup(<Tabs tabs={tabs} active="a" onChange={() => {}} idBase="t" scroll />);
    expect(scroll).toContain("overflow-x-auto");
    expect(scroll).not.toContain("flex-wrap");
    expect(scroll).toContain("whitespace-nowrap");
    expect(scroll).toContain('role="tablist"');
  });

  it("物件の詳細の主タブは Tabs(選んだタブの中身だけを作る作りは変えない)", () => {
    const page = read("src/app/(dashboard)/properties/[id]/page.tsx");
    expect(page).toContain('<Tabs tabs={tabItems} active={activeTab} onChange={setActiveTab} idBase="property-detail" scroll');
    expect(page).toContain('{...tabPanelProps("property-detail", activeTab)}');
    expect(page).toContain('{activeTab === "basic" && (');
    expect(page).toContain('{activeTab === "history" && (');
    expect(page).not.toContain("border-b-2");
  });
});

describe("M49 メニュー", () => {
  const src = read("src/components/ui/menu-button.tsx");

  it("閉じているときはボタンだけ(項目0件ならボタンも出さない)", () => {
    const html = renderToStaticMarkup(
      <MenuButton label="その他" items={[{ key: "a", label: "印刷", onSelect: () => {} }]} />,
    );
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="menu"');
    expect(renderToStaticMarkup(<MenuButton label="その他" items={[]} />)).toBe("");
  });

  it("ボタンの角から開き、閉じる動きの間は押せない(inert)。視差効果を減らす人には動かさない", () => {
    expect(src).toContain('alignRight ? "right-0 origin-top-right" : "left-0 origin-top-left"');
    expect(src).toContain('open ? "animate-pm-menu-in" : "pointer-events-none animate-pm-menu-out"');
    expect(src).toContain("inert={!open}");
    expect(src).toContain("motion-reduce:animate-none");
    expect(src).toMatch(/if \(prefersReducedMotion\(\)\) \{\s*setClosing\(false\);/);
    expect(src).toContain("MOTION_MS.menuOut");
  });

  it("キーボード: Enter・Space・↓で最初へ、↑で最後へ。中は↑↓・Home・End。Escape でボタンへ戻る", () => {
    expect(src).toContain('openMenu(e.detail === 0 ? "first" : null)');
    expect(src).toContain('openMenu(e.key === "ArrowDown" ? "first" : "last")');
    expect(src).toContain('e.key === "Home"');
    expect(src).toContain('e.key === "End"');
    expect(src).toContain("closeRef.current(inside)");
  });

  it("★項目を選んだら、先にボタンへフォーカスを戻してから操作する(開いた小窓が閉じたらボタンに戻る)", () => {
    expect(src).toMatch(/closeMenu\(true\);\s*item\.onSelect\?\.\(\);/);
  });

  it("CSS: 開く 150ms・閉じる 100ms の変数を使う", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain("--animate-pm-menu-in: pm-menu-in var(--pm-dur-menu-in) var(--ease-out-soft) both;");
    expect(css).toContain("--animate-pm-menu-out: pm-menu-out var(--pm-dur-menu-out) var(--ease-pm-exit) forwards;");
  });
});

describe("M48 確認の小窓(今の作りを守る)", () => {
  it("★最初のボタンはキャンセル(削除の確認で Enter 1回で消えない)・処理中は Esc で閉じない", () => {
    const html = renderToStaticMarkup(<ConfirmDialog title="消しますか" onCancel={() => {}} onConfirm={() => {}} />);
    expect(html.indexOf("キャンセル")).toBeGreaterThan(-1);
    expect(html.indexOf("キャンセル")).toBeLessThan(html.lastIndexOf("削除"));
    const src = read("src/components/ui/confirm-dialog.tsx");
    expect(src).toContain("onClose={busy ? undefined : onCancel}");
    expect(src).not.toMatch(/autoFocus/);
  });
});

describe("M42 上へ戻る", () => {
  it("下へ動かしたら出す", () => {
    expect(shouldShowBackToTop(0)).toBe(false);
    expect(shouldShowBackToTop(BACK_TO_TOP_AFTER_PX)).toBe(false);
    expect(shouldShowBackToTop(BACK_TO_TOP_AFTER_PX + 1)).toBe(true);
  });

  it("困ったらここ の置き場所に合わせ、隠れている間は inert。戻ったら中身へフォーカス", () => {
    const src = read("src/components/layout/back-to-top.tsx");
    expect(src).toContain("PLACEMENT_CLASSES[quickJumpPlacement(currentPath)]");
    expect(src).toContain("inert={!shown}");
    expect(src).toContain('behavior: prefersReducedMotion() ? "auto" : "smooth"');
    expect(src).toContain("el.focus({ preventScroll: true })");
    const layout = read("src/components/layout/dashboard-layout.tsx");
    expect(layout).toContain("<main ref={mainRef}");
    expect(layout).toContain('<BackToTop targetRef={mainRef} currentPath={pathname ?? ""} />');
  });
});

describe("M51・M18 左のメニュー", () => {
  const sidebar = read("src/components/layout/sidebar.tsx");
  const css = read("src/app/globals.css");

  it("広い画面だけでたためる(html の data-sidebar・画面を描く前に付く)。幅は変数で動かす", () => {
    expect(css).toMatch(/@custom-variant sidebar-mini \{\s*@media \(min-width: 64rem\) \{\s*&:where\(html\[data-sidebar="mini"\] \*\)/);
    expect(sidebar).toContain("sidebar-mini:w-14");
    expect(sidebar).toContain("duration-(--pm-dur-sidebar)");
    expect(sidebar).toContain("motion-reduce:transition-none");
    expect(read("src/lib/appearance/boot-script.ts")).toContain('==="mini")e.setAttribute("data-sidebar","mini")');
  });

  it("たたんでも名前は読み上げに残し(sr-only)、マウスを乗せると出す(title)。切り替えボタンはキーボードで押せる", () => {
    expect(sidebar).toContain('const LABEL = "sidebar-mini:sr-only";');
    expect(sidebar).toContain("title={mini ? label : undefined}");
    expect(sidebar).toContain("aria-pressed={mini}");
    expect(sidebar).toContain('"左のメニューを広げる" : "左のメニューを細くたたむ"');
  });

  it("グループは伸び縮みで開閉し、開閉は決まった鍵で覚える。たたんだときに押すと広げて開く", () => {
    expect(sidebar).toContain("<CollapsePanel open={open} id={panelId}");
    expect(sidebar).toContain("aria-controls={panelId}");
    expect(sidebar).toMatch(/if \(mini\) \{\s*applySidebarMini\(false\);\s*setRemembered\(true\);/);
  });
});
