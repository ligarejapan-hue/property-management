/**
 * 画面の動きの改善 P1a(2026-12-20・docs/ui-motion/plan.md §1): 動きの時間の決まりと、その配線。
 * CSS は実行できないので、決まりの存在を文字列で固定する(globals-motion.test.ts と同じやり方)。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { EASE_OUT_SOFT, MOTION_CSS_VARS, MOTION_MS } from "@/lib/ui/motion";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");
const css = read("src/app/globals.css");
const rootBlock = (() => {
  const at = css.indexOf("\n:root {\n  --pm-dur-press");
  return css.slice(at, css.indexOf("\n}\n", at));
})();

describe("時間の変数(:root の --pm-*)", () => {
  it("決まりの表の値を持つ(plan.md §1.2)", () => {
    const expected: Record<string, string> = {
      "--pm-dur-press": "120ms",
      "--pm-dur-hover": "150ms",
      "--pm-dur-toggle": "160ms",
      "--pm-dur-page": "160ms",
      "--pm-dur-menu-in": "150ms",
      "--pm-dur-menu-out": "100ms",
      "--pm-dur-dialog-in": "200ms",
      "--pm-dur-dialog-out": "120ms",
      "--pm-dur-toast-in": "220ms",
      "--pm-dur-toast-out": "150ms",
      "--pm-toast-life": "4000ms",
      "--pm-undo-life": "5000ms",
      "--pm-done-life": "1200ms",
      "--pm-dur-panel": "250ms",
      "--pm-dur-reorder": "260ms",
      "--pm-dur-flash": "1200ms",
      "--pm-dur-count": "500ms",
      "--pm-dur-grow": "420ms",
      "--pm-stagger": "40ms",
      "--pm-dur-shake": "280ms",
      "--pm-shake-distance": "6px",
      "--pm-dur-check": "200ms",
      "--pm-copied-life": "1200ms",
      // P1b(見本の値): 伸び縮み 220ms・左のメニューの幅 200ms・上へ戻る 180ms
      "--pm-dur-collapse": "220ms",
      "--pm-dur-sidebar": "200ms",
      "--pm-dur-totop": "180ms",
      "--pm-dur-tab": "220ms",
      // P1b-2: 進み具合の円(見本1-05)
      "--pm-dur-ring": "200ms",
    };
    for (const [name, value] of Object.entries(expected)) {
      expect(rootBlock, name).toContain(`${name}: ${value};`);
    }
  });

  it("★消えるときは出るときより速い", () => {
    const ms = (name: string) => Number(new RegExp(`${name}: (\\d+)ms;`).exec(rootBlock)?.[1]);
    expect(ms("--pm-dur-dialog-out")).toBeLessThan(ms("--pm-dur-dialog-in"));
    expect(ms("--pm-dur-toast-out")).toBeLessThan(ms("--pm-dur-toast-in"));
    expect(ms("--pm-dur-menu-out")).toBeLessThan(ms("--pm-dur-menu-in"));
  });

  it("★JavaScript の定数(src/lib/ui/motion.ts)と CSS の値が同じ", () => {
    for (const key of Object.keys(MOTION_MS) as (keyof typeof MOTION_MS)[]) {
      expect(rootBlock, key).toContain(`${MOTION_CSS_VARS[key]}: ${MOTION_MS[key]}ms;`);
    }
    expect(css).toContain(`--ease-out-soft: ${EASE_OUT_SOFT};`);
  });

  it("揺らす・トーストが消える動きを持つ", () => {
    expect(css).toMatch(/--animate-pm-shake: pm-shake var\(--pm-dur-shake\) var\(--ease-out-soft\);/);
    expect(css).toMatch(/--animate-pm-toast-out: pm-toast-out var\(--pm-dur-toast-out\) var\(--ease-pm-exit\) forwards;/);
    expect(css).toContain("@keyframes pm-shake");
    expect(css).toContain("@keyframes pm-toast-out");
    expect(css).toContain("translateX(calc(var(--pm-shake-distance) * -1))");
  });

  it("上の細い線は、視差効果を減らす人には伸びる動きを出さない(線は残す)", () => {
    const reduce = css.slice(css.indexOf(".pm-route-progress {"));
    const media = reduce.slice(reduce.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(media).toMatch(/\.pm-route-progress\[data-phase="running"\] \{\s*animation: none;\s*transform: scaleX\(1\);/);
  });
});

describe("今回の部品に数字の時間を直接書かない", () => {
  for (const f of [
    "src/components/ui/field-error.tsx",
    "src/components/ui/toast-stack.tsx",
    "src/components/layout/route-progress.tsx",
    "src/components/layout/dashboard-layout.tsx",
    "src/components/notifications/notice-provider.tsx",
    "src/hooks/use-save-action.ts",
    // P1b-1
    "src/components/ui/menu-button.tsx",
    "src/components/ui/collapse-panel.tsx",
    "src/components/ui/tabs.tsx",
    "src/components/layout/sidebar.tsx",
    "src/components/layout/back-to-top.tsx",
    "src/hooks/use-remembered-open.ts",
    // P1b-2
    "src/components/ui/progress-ring.tsx",
    "src/hooks/use-done-title.ts",
    // P1b-3
    "src/components/ui/copy-button.tsx",
    "src/components/ui/reason-button.tsx",
    "src/components/ui/switch.tsx",
    "src/lib/ui/flash-target.ts",
    // P2-1
    "src/components/ui/changed-value.tsx",
    "src/lib/ui/yen-typing.ts",
    "src/components/deals/form-parts.tsx",
    // P2-2
    "src/lib/ui/saved-flash.ts",
    "src/hooks/use-saved-flash.ts",
    "src/components/ui/unsaved-mark.tsx",
    "src/components/ui/sticky-top.tsx",
    "src/lib/ui/contact-format.ts",
    "src/components/ui/contact-check.tsx",
    "src/components/ui/page-header.tsx",
    // P2-3
    "src/lib/ui/long-text.ts",
    "src/components/ui/grow-textarea.tsx",
    "src/components/ui/expandable-text.tsx",
    // P2-4
    "src/lib/ui/sheet-select.ts",
    "src/components/ui/sheet-select.tsx",
    // P3-1
    "src/lib/ui/table-motion.ts",
    "src/components/ui/table-crosshair.ts",
    "src/hooks/use-row-slide.ts",
    // P3-3
    "src/lib/ui/row-presence.ts",
    "src/components/ui/row-presence.tsx",
    // P3-4
    "src/lib/ui/return-spot.ts",
    "src/hooks/use-return-spot.ts",
    "src/lib/ui/highlight.ts",
    "src/components/ui/highlight-text.tsx",
    // P4-1
    "src/lib/ui/zoom-from.ts",
    "src/hooks/use-zoom-from.ts",
    // P4-2
    "src/lib/ui/upload-queue.ts",
    "src/hooks/use-upload-queue.ts",
    "src/components/ui/upload-queue.tsx",
    // P4-3
    "src/lib/ui/reorder.ts",
    // P5-2
    "src/lib/ui/week-slide.ts",
    "src/components/ui/count-up.tsx",
    // P5-3(M40): 「次の違い」
    "src/lib/ui/diff-nav.ts",
    "src/components/ui/next-diff-button.tsx",
    // P6(M66): 表の中でそのまま直す
    "src/lib/ui/inline-edit.ts",
    "src/components/ui/inline-edit-cell.tsx",
    // P7(M25): 入力中の候補を太字に
    "src/lib/ui/suggest-bold.ts",
    "src/components/ui/highlight-text.tsx",
    // P7(M64): 通信が切れたら知らせる
    "src/lib/ui/network-status.ts",
    "src/components/layout/network-notice.tsx",
    // P7(M44): ベルの通知を1件ずつ既読に
    "src/components/notifications/header-bell.tsx",
    "src/components/ui/notification-panel.tsx",
    // P3-2
    "src/lib/ui/range-select.ts",
    "src/components/properties/registry-bulk-fetch-button.tsx",
  ]) {
    it(f, () => {
      const src = read(f);
      expect(src).not.toMatch(/\b\d{2,4}ms\b/);
      expect(src).not.toMatch(/duration-\d|duration:\s*\d|setTimeout\([^)]*,\s*\d{3,}\)/);
    });
  }
});

describe("配線", () => {
  const layout = read("src/components/layout/dashboard-layout.tsx");
  const provider = read("src/components/notifications/notice-provider.tsx");
  const editForm = read("src/components/properties/property-edit-form.tsx");
  const basic = read("src/components/deals/deal-basic-panel.tsx");
  const dealPage = read("src/app/(dashboard)/deals/[id]/page.tsx");

  it("M14・M47: 画面の枠に上の線と中身の入れ替え。★中身は作り直さない(key を変えない)・transform を使わない", () => {
    expect(layout).toContain("<RouteProgress locationKey={locationKey(pathname, search)} />");
    expect(layout).toContain("<PageSwap pathname={pathname}>{children}</PageSwap>");
    expect(layout).not.toMatch(/key=\{pathname\}/);
    const swap = layout.slice(layout.indexOf("function PageSwap"), layout.indexOf("export default function DashboardLayout"));
    expect(swap).toContain("el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_MS.page, easing: EASE_OUT_SOFT });");
    const swapCode = swap.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
    expect(swapCode).not.toMatch(/transform|translate/i);
    expect(swap).toContain("prefersReducedMotion()");
    expect(swap).toContain("useLayoutEffect");
  });

  it("M02: トーストの一覧は控えから読み、更新関数の中で副作用を起こさない", () => {
    expect(provider).toContain("toastsRef.current");
    expect(provider).not.toMatch(/setToasts\(\(prev\)/);
    expect(provider).toContain("<ToastStack toasts={toasts} onDismiss={dismissToast} onUndo={undoToast} onHold={holdToast} />");
    expect(provider).toContain("toastLifeMs(item)");
    // マウスと選択は別々に覚え、両方が離れたときだけ数え直す(@codex #861 P2)
    expect(provider).toContain("if (updateToastHold(holds, reason, hold)) {");
    const stack = read("src/components/ui/toast-stack.tsx");
    expect(stack).toContain('onHold(t.id, "hover", false)');
    expect(stack).toContain("e.currentTarget.contains(e.relatedTarget)");
  });

  it("M01・M02・M03: 物件の編集は二度押しを止め、成功したらトースト、入力の間違いは欄に示す", () => {
    expect(editForm).toContain("const saveAction = useSaveAction();");
    expect(editForm).toContain('loadingLabel="保存中"');
    expect(editForm).toContain('toast({ tone: "green", icon: "check", title: "物件情報を保存しました" });');
    expect(editForm).toContain("showFieldError(badYen.key,");
    expect(editForm).toContain("showFieldError(\n        tooLong.key,");
    expect(editForm).toContain("showFieldError(parcelsField.key,");
    expect(editForm).toContain("<FieldErrorText id={fieldErrorId(field.key)} error={fieldErrorFor(fieldError, field.key)} />");
    expect(editForm).toMatch(/aria-invalid=\{fieldError\?\.key === field\.key \? true : undefined\}/);
    // 保存に失敗したときは✓もトーストも出さない(false を返す)
    const send = editForm.slice(editForm.indexOf("const sendSave = async"));
    expect(send.slice(0, send.indexOf("/** ×:"))).toMatch(/setError\(code === "VERSION_CONFLICT"[^\n]*\n\s*return false;/);
  });

  it("M01: 取引の基本タブは「保存中→保存しました」", () => {
    expect(basic).toContain("const saveAction = useSaveAction();");
    expect(basic).toContain('done={saveAction.state === "done"}');
    expect(basic).toContain('doneLabel="保存しました"');
  });

  it("M02・M04: 取引の詳細は、読み込み中に形を出し、タブの保存をトーストで知らせる", () => {
    expect(dealPage).toContain('data-testid="deal-detail-skeleton"');
    expect(dealPage).not.toContain("animate-spin");
    for (const w of ["物件", "集合ポスト", "鍵", "宅配ボックス", "当事者", "金額・費用", "精算", "OC"]) {
      // P2-2 から2つ目に保存のまとまりの名前(直した欄の色付け・未保存の印)を渡す。
      expect(dealPage, w).toMatch(new RegExp(`onSaved=\\{savedThenReload\\("${w}", "[a-zA-Z]+"\\)\\}`));
    }
    expect(dealPage).toContain("title: `${what}を保存しました`");
  });

  it("M04: 経緯タブの最初の読み込みは形を先に出す(続きの読み込みは下にくるくる)", () => {
    const tl = read("src/components/history-timeline/history-timeline.tsx");
    expect(tl).toContain('{loading && events.length === 0 && <SkeletonRows rows={5} label="経緯を読み込み中" />}');
    expect(tl).toMatch(/\{loading && events\.length > 0 && <p/);
  });

  it("M01: 物件の編集は、入力の間違いの欄を自分の窓の中だけで探す", () => {
    expect(editForm).toContain("formRootRef.current?.querySelector(`[data-field-key=\"${key}\"]`)");
  });
});
