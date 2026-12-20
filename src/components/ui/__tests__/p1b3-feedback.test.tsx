/**
 * 画面の動きの改善 P1b-3(M17 コピー・M18 開閉の伸び縮み・M39 スイッチ・M50 押せない理由)。
 * vitest は node 環境のため、描画は renderToStaticMarkup、配線はソースの文字で確かめる。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { CopyButton } from "../copy-button";
import { ReasonButton } from "../reason-button";
import { Switch } from "../switch";
import { flashTarget } from "@/lib/ui/flash-target";
import { MOTION_MS } from "@/lib/ui/motion";
import { ISSUE_TARGET, issueBlockedReason, type IssueBlockInput } from "@/lib/deals/issue-blocked-reason";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("M17 コピーのボタン", () => {
  it("初めはふだんの文言。「コピーしました」は読み上げの枠だけ用意して空", () => {
    const html = renderToStaticMarkup(<CopyButton getText={() => "x"}>案内の文面をコピー</CopyButton>);
    expect(html).toContain("案内の文面をコピー");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("コピーしました");
  });

  it("出しておく時間は 1.2 秒(--pm-copied-life と同じ値)", () => {
    expect(MOTION_MS.copiedLife).toBe(1200);
    expect(read("src/app/globals.css")).toContain("--pm-copied-life: 1200ms;");
    expect(read("src/components/ui/copy-button.tsx")).toContain("MOTION_MS.copiedLife");
  });

  it("書類の案内の2つのボタンと、取引番号がコピーのボタンを使う(今の知らせの文はそのまま)", () => {
    const links = read("src/components/deals/deal-doc-links.tsx");
    expect(links.match(/<CopyButton/g)?.length).toBe(2);
    expect(links).toContain("をコピーしました。ご自分の LINE やメールで送ってください。");
    expect(links).not.toContain("navigator.clipboard");
    const deal = read("src/app/(dashboard)/deals/[id]/page.tsx");
    expect(deal).toContain('aria-label="取引番号をコピー"');
    expect(deal).toContain("getText={() => deal.dealNo}");
  });
});

describe("M18 開閉の伸び縮み", () => {
  it("決済までの段取り: 期限が近いときは必ず開き、それ以外は覚えた開閉(鍵は決まった名前だけ)", () => {
    const src = read("src/components/deals/deal-schedule.tsx");
    expect(src).toContain('useRememberedOpen("deal-schedule", false)');
    expect(src).toContain("const isOpen = manual ?? (nearDue || remembered);");
    expect(src).toContain("<CollapsePanel open={isOpen} id={panelId}>");
    expect(src).toContain("aria-expanded={isOpen}");
    expect(src).not.toContain("<details");
  });

  it("物件一覧の詳細条件: 適用中で開いたときは開き、押したら覚える", () => {
    const src = read("src/app/(dashboard)/properties/page.tsx");
    expect(src).toContain('useRememberedOpen("property-list:advanced", false)');
    expect(src).toContain("const advancedShown = advancedOpen || (!advancedTouched && advancedRemembered);");
    expect(src).toContain('aria-controls="property-list-advanced"');
  });

  it("経緯の1行は開閉を覚えない(行ごとの ID を端末に残さない)", () => {
    const src = read("src/components/history-timeline/history-timeline.tsx");
    expect(src).toContain("<CollapsePanel open={isOpen} id={id}>");
    expect(src).not.toContain("useRememberedOpen");
  });
});

describe("M39 スイッチ", () => {
  it("動きは 160ms の変数・視差効果を減らす人には動かさない", () => {
    const html = renderToStaticMarkup(<Switch checked={false} onChange={() => {}} label="x" />);
    expect(html.match(/duration-\(--pm-dur-toggle\)/g)?.length).toBe(2);
    expect(html.match(/motion-reduce:transition-none/g)?.length).toBe(2);
    expect(read("src/app/globals.css")).toContain("--pm-dur-toggle: 160ms;");
  });

  it("DM の種類の「使う／使わない」(押した瞬間に保存)はスイッチ", () => {
    const src = read("src/app/(dashboard)/admin/dm-scenarios/page.tsx");
    expect(src).toContain('<Switch checked={s.active} disabled={busy} onChange={() => void toggleActive(s)} label={`「${s.name}」を使う`} offLabel="使わない" onLabel="使う" />');
    expect(src).not.toContain('type="checkbox"');
  });
});

describe("M50 押せない理由", () => {
  it("理由があれば本当の disabled にせず aria-disabled(押すと理由を出せる)", () => {
    const html = renderToStaticMarkup(<ReasonButton disabled disabledReason="種類を選んでください">発行する</ReasonButton>);
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toMatch(/<button[^>]* disabled=""/);
    expect(html).toContain('title="種類を選んでください"');
    expect(html).toContain("種類を選んでください");
  });

  it("理由が無い・処理中は今までどおり本当に押せない", () => {
    expect(renderToStaticMarkup(<ReasonButton disabled>発行する</ReasonButton>)).toMatch(/<button[^>]* disabled=""/);
    expect(renderToStaticMarkup(<ReasonButton disabled loading disabledReason="r">発行する</ReasonButton>)).toMatch(/<button[^>]* disabled=""/);
    const ok = renderToStaticMarkup(<ReasonButton disabledReason="r">発行する</ReasonButton>);
    expect(ok).not.toContain("aria-disabled");
    expect(ok).not.toMatch(/ disabled=""/);
  });

  const none: IssueBlockInput = {
    blocking: 0, needsDecision: false, needsKind: false, noMatters: false, keysIncomplete: false,
    costsIncomplete: false, feeInvalid: false, tooMany: [], tooManyIsCosts: false,
  };

  it("書類: 押せるなら理由は無い", () => {
    expect(issueBlockedReason(none)).toBeNull();
  });

  it("書類: 条件ごとに直す場所を返す(取引の画面で入れるものが先)", () => {
    expect(issueBlockedReason({ ...none, blocking: 2, needsKind: true })?.target).toBe(ISSUE_TARGET.blocking);
    expect(issueBlockedReason({ ...none, needsDecision: true })?.target).toBe(ISSUE_TARGET.exempt);
    expect(issueBlockedReason({ ...none, needsKind: true })?.target).toBe(ISSUE_TARGET.kind);
    expect(issueBlockedReason({ ...none, noMatters: true })?.target).toBe(ISSUE_TARGET.matters);
    expect(issueBlockedReason({ ...none, keysIncomplete: true })?.target).toBe(ISSUE_TARGET.keys);
    expect(issueBlockedReason({ ...none, costsIncomplete: true })?.target).toBe(ISSUE_TARGET.costs);
    expect(issueBlockedReason({ ...none, feeInvalid: true })?.target).toBe(ISSUE_TARGET.fee);
    expect(issueBlockedReason({ ...none, tooMany: ["多い"], tooManyIsCosts: false })).toEqual({ reason: "多い", target: ISSUE_TARGET.belongings });
    expect(issueBlockedReason({ ...none, tooMany: ["多い"], tooManyIsCosts: true })?.target).toBe(ISSUE_TARGET.costs);
  });

  it("書類: 直す場所の id が欄に付いている・押せない条件そのものは変えていない", () => {
    const src = read("src/components/deals/business-docs-section.tsx");
    for (const k of Object.keys(ISSUE_TARGET)) expect(src).toContain(`id={ISSUE_TARGET.${k}}`);
    expect(src).toContain("disabled={busy || needsDecision || incomplete || doc.blocking.length > 0}");
    expect(src).toContain("disabledReason={busy ? null : blockedReason?.reason}");
  });

  it("物件一覧: 検索語が入力途中のときだけ理由を出し、検索窓を光らせる", () => {
    const src = read("src/app/(dashboard)/properties/page.tsx");
    expect(src).toContain('reasonTargetId="property-list-search"');
    expect(src).toContain('<div id="property-list-search"');
    expect(src).toContain("disabled={creatingDm || loading || selectedIds.size === 0 || searchPending}");
  });

  it("光らせる枠は動かない人にも出し、動く光だけを視差効果を減らさない人に出す", () => {
    const css = read("src/app/globals.css");
    const at = css.indexOf("[data-pm-flash] {");
    expect(at).toBeGreaterThan(-1);
    expect(css.slice(at, at + 120)).toContain("outline: 2px solid");
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\s*\[data-pm-flash\] \{\s*animation: pm-flash var\(--pm-dur-flash\)/);
  });

  describe("flashTarget", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });
    const fakeEl = () => {
      const attrs = new Set<string>();
      const field = { focus: vi.fn() };
      return {
        attrs,
        field,
        el: {
          scrollIntoView: vi.fn(),
          matches: () => false,
          querySelector: () => field,
          removeAttribute: (n: string) => attrs.delete(n),
          setAttribute: (n: string) => attrs.add(n),
          offsetWidth: 0,
        },
      };
    };

    it("場所が無ければ何もしない", () => {
      vi.stubGlobal("document", { getElementById: () => null });
      expect(flashTarget("x")).toBe(false);
    });

    it("見える所まで動かし、中の欄へフォーカスし、決まった時間のあとに光を外す", () => {
      vi.useFakeTimers();
      const f = fakeEl();
      vi.stubGlobal("document", { getElementById: () => f.el });
      vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
      expect(flashTarget("x")).toBe(true);
      expect(f.el.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
      expect(f.field.focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(f.attrs.has("data-pm-flash")).toBe(true);
      vi.advanceTimersByTime(MOTION_MS.flash);
      expect(f.attrs.has("data-pm-flash")).toBe(false);
    });
  });
});
