/**
 * 画面の動きの改善 P5-3(M40・docs/ui-motion/plan.md): 「次の違い」で違いのある行へ移って光らせ、「2 / 3件目」。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { diffNavLabel, nextDiffIndex } from "@/lib/ui/diff-nav";
import { flashTarget } from "@/lib/ui/flash-target";
import { NextDiffButton } from "@/components/ui/next-diff-button";
import { CrosscheckPanel } from "@/components/deals/deal-crosscheck";
import OwnerComparison from "@/components/registry-owner-review/owner-comparison";
import { buildCrosscheck, type CrosscheckInput } from "@/lib/deals/crosscheck";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

describe("nextDiffIndex(次に回る行)", () => {
  it("違いが無ければ null", () => {
    expect(nextDiffIndex(null, 0)).toBeNull();
    expect(nextDiffIndex(2, 0)).toBeNull();
  });
  it("まだ押していなければ1件目、順に進み、最後の次は1件目へ戻る", () => {
    expect(nextDiffIndex(null, 3)).toBe(0);
    expect(nextDiffIndex(0, 3)).toBe(1);
    expect(nextDiffIndex(1, 3)).toBe(2);
    expect(nextDiffIndex(2, 3)).toBe(0);
    expect(nextDiffIndex(0, 1)).toBe(0);
  });
  it("違いが減って範囲の外になったら1件目から", () => {
    expect(nextDiffIndex(5, 2)).toBe(0);
    expect(nextDiffIndex(-1, 2)).toBe(0);
  });
  it("「2 / 3件目」は1から数える", () => {
    expect(diffNavLabel(1, 3)).toBe("2 / 3件目");
  });
});

describe("flashTarget の focus: false", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("見える所まで動かして光らせるが、フォーカスは動かさない(ボタンに残す)", () => {
    const attrs = new Set<string>();
    const field = { focus: vi.fn() };
    const el = {
      scrollIntoView: vi.fn(), matches: () => false, querySelector: () => field,
      removeAttribute: (n: string) => attrs.delete(n), setAttribute: (n: string) => attrs.add(n), offsetWidth: 0,
    };
    vi.stubGlobal("document", { getElementById: () => el });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    expect(flashTarget("x", { focus: false })).toBe(true);
    expect(el.scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
    expect(field.focus).not.toHaveBeenCalled();
    expect(attrs.has("data-pm-flash")).toBe(true);
  });
});

describe("NextDiffButton", () => {
  it("違いが無ければ何も出さない", () => {
    expect(renderToStaticMarkup(<NextDiffButton ids={[]} />)).toBe("");
  });
  it("ボタンと、読み上げの件数(押す前=違い N件)を出す", () => {
    const html = renderToStaticMarkup(<NextDiffButton ids={["a", "b", "c"]} />);
    expect(html).toContain(">次の違い</button>");
    expect(html).toMatch(/role="status"[^>]*>違い 3件</);
  });
  it("フォーカスを動かさない・行の中身は読ませない(source)", () => {
    const src = read("src/components/ui/next-diff-button.tsx");
    expect(src).toContain("flashTarget(ids[next], { focus: false })");
    expect(src).toContain("diffNavLabel(index, ids.length)");
  });
});

describe("照合(取引)", () => {
  const input = (over: Partial<CrosscheckInput> = {}): CrosscheckInput => ({
    kindBase: "unit", price: 30_000_000, settlementDate: "2026-11-30",
    registry: { status: "none" }, sellerCompare: "allowed", sellers: [], documents: [], ...over,
  });
  const plan = (price: number) => ({ documentId: "doc-1", docType: "funding_plan", variant: "purchase", version: 1, title: "資金計画表(購入)", issuedAt: "2026-10-01T00:00:00.000Z", price });
  const render = (i: CrosscheckInput) => renderToStaticMarkup(
    <CrosscheckPanel result={buildCrosscheck(i)} dealId="d" propertyId="p" canOpenProperty onOpenTab={() => {}} />,
  );

  it("食い違いがあれば「次の違い」を出し、その行に光らせ先の id がある", () => {
    const html = render(input({ documents: [plan(29_000_000)] }));
    expect(html).toContain(">次の違い</button>");
    expect(html).toContain("違い 1件");
    const rows = html.split("<li ").slice(1).filter((r) => r.includes("不一致"));
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatch(/^id="[^"]+-row-\d+"/);
  });
  it("違いが無ければ出さない(未入力だけは違いではない)", () => {
    expect(render(input({ documents: [plan(30_000_000)] }))).not.toContain("次の違い");
  });
});

describe("名義の確認", () => {
  it("同じ以外の行を回る(違い 2件)・同じの行は回らない", () => {
    const html = renderToStaticMarkup(
      <OwnerComparison
        registryLabel="x"
        systemOwners={[
          { ownerId: "a", name: "見本 一郎", address: null, isPrimary: true, willBeRemoved: false, hasNote: false },
          { ownerId: "b", name: "例示 花子", address: null, isPrimary: false, willBeRemoved: true, hasNote: false },
        ]}
        registryOwners={[
          { name: "見本 一郎", address: null, share: null, willBeAdded: false },
          { name: "株式会社例示ホーム", address: null, share: null, willBeAdded: true },
        ]}
      />,
    );
    expect(html).toContain("違い 2件");
    const rows = html.split("<li ").slice(1);
    const same = rows.find((r) => r.includes('data-row="same"'));
    expect(same).toBeDefined();
    expect(rows.filter((r) => r.includes('data-row="same"')).length).toBe(1);
    expect(rows.every((r) => /id="[^"]+-owner-\d+"/.test(r))).toBe(true);
  });
  it("全員が同じなら出さない", () => {
    const html = renderToStaticMarkup(
      <OwnerComparison
        registryLabel="x"
        systemOwners={[{ ownerId: "a", name: "見本 一郎", address: null, isPrimary: true, willBeRemoved: false, hasNote: false }]}
        registryOwners={[{ name: "見本 一郎", address: null, share: null, willBeAdded: false }]}
      />,
    );
    expect(html).not.toContain("次の違い");
  });
});
