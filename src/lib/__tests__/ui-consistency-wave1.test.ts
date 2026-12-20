/**
 * UI一貫性 第1弾 (発注者承認 2026-08-23) の固定。
 *  (1) 物件一覧の検索窓は1本(統合)
 *  (3) 共通 Button 部品が存在する
 *  (4) 主ボタンに bg-blue-600 を使わない(藍=indigoに統一)
 *  (5) 詳細条件は折りたたみ+適用件数表示
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) =>
  readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

const PAGE = read("src/app/(dashboard)/properties/page.tsx");

describe("(1) 検索窓の統合", () => {
  it("常時表示の検索系 input は絞り込み窓の1本だけ(3連に戻さない)", () => {
    // 所有者検索は「所有者で探す」小窓の中(ownerSearchOpen のときだけ描画)。
    // 常時並ぶ入力が1本であることを、小窓ブロックを除いた本文で数える。
    // ⚠語はハンドラのコメントにも出るため、JSX ブロックのマーカーで切る。
    const popAt = PAGE.indexOf("{/* 所有者で探す");
    expect(popAt).toBeGreaterThan(-1);
    const popEnd = PAGE.indexOf("</div>\n\n        <select", popAt);
    const withoutPopover =
      PAGE.slice(0, popAt) + (popEnd > 0 ? PAGE.slice(popEnd) : "");
    const boxes = withoutPopover.match(/placeholder="[^"]*(検索|絞り込み)[^"]*"/g) ?? [];
    expect(boxes).toHaveLength(1);
    // 小窓側の専用入力は存在する(用途がラベルで分かる)。
    expect(PAGE).toContain('placeholder="所有者名・電話番号で検索"');
    expect(PAGE).toContain("ownerSearchOpen");
  });

  it("旧・専用窓の状態(searchDraft/mgmtIdDraft)が残っていない", () => {
    expect(PAGE).not.toContain("searchDraft");
    expect(PAGE).not.toContain("mgmtIdDraft");
  });
});

describe("(5) 詳細条件の折りたたみ", () => {
  it("詳細条件トグルがあり、適用件数を表示する", () => {
    expect(PAGE).toContain("詳細条件");
    expect(PAGE).toContain("advancedFilterCount");
    expect(PAGE).toContain("件適用中");
    // 画面の動きの改善 P1b(M18): 開いているか=URL の適用中で開いた・押した・この端末に覚えた、から決める
    expect(PAGE).toMatch(/aria-expanded=\{advancedShown\}/);
  });

  it("⚠詳細条件が適用された状態で開くと、最初から展開されている", () => {
    // 畳んだまま適用されていると「なぜ絞れているのか」が分からない。
    const at = PAGE.indexOf("const [advancedOpen, setAdvancedOpen] = useState(() =>");
    expect(at).toBeGreaterThan(-1);
    const init = PAGE.slice(at, at + 700);
    expect(init).toContain('sp.get("propertyType")');
    expect(init).toContain('sp.get("updatedFrom")');
    expect(init).toContain('sp.get("resendOnly")');
  });

  // 画面すっきり化 第3回(発注者決定 2026-10-16): いつも出すのは検索窓だけにし、
  // DM判断・担当者は詳細条件の中へ移した(適用中は「（N件適用中）」で分かり、最初から開く)。
  it("検索窓は折りたたみの外、DM判断・担当者は詳細条件の中", () => {
    const advancedAt = PAGE.indexOf("<CollapsePanel open={advancedShown}"); // 画面の動きの改善 P1b(M18): 伸び縮みの枠
    expect(advancedAt).toBeGreaterThan(-1);
    const before = PAGE.slice(PAGE.indexOf("よく使う条件"), advancedAt);
    expect(before).toContain("value={searchAllDraft}");
    expect(before).not.toContain("value={dmFilter}");
    expect(before).not.toContain("value={assigneeFilter}");
    const after = PAGE.slice(advancedAt);
    expect(after).toContain("value={dmFilter}");
    expect(after).toContain("value={assigneeFilter}");
    // 詳細側の代表(種別・更新日)は前半に無い。
    expect(before).not.toContain("value={typeFilter}");
    expect(before).not.toContain("value={updatedFromFilter}");
  });
});

describe("(3)(4) ボタンの統一", () => {
  it("共通 Button 部品が存在する", () => {
    const src = read("src/components/ui/button.tsx");
    expect(src).toContain('primary');
    expect(src).toContain('secondary');
    expect(src).toContain('danger');
  });

  it("⚠bg-blue-600 のボタンをリポに増やさない(バッジ用途の status-badge のみ許可)", () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
          if (name === "node_modules" || name === "__tests__" || name === "generated") continue;
          walk(full);
        } else if (/\.tsx$/.test(name) && !full.includes("status-badge")) {
          if (readFileSync(full, "utf8").includes("bg-blue-600")) offenders.push(full);
        }
      }
    };
    walk(join(process.cwd(), "src"));
    expect(offenders, `青いボタンが残っている:\n${offenders.join("\n")}`).toEqual([]);
  });
});
