import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bulkChangeConfirm } from "@/lib/properties/bulk-change-confirm";

// 従業員の指摘⑨(2026-10-25)「エクセルから入れたデータに担当者の振り分けをしてほしい」。
// 物件一覧の「まとめて変更」で担当者を付けられる(取り込み済みの物件にも)。
// 2026-12-09 発注者: 担当者・案件ステータス・DM判断の3つとも、選んだあと確認の小窓を出してから変える。
const src = readFileSync(join(__dirname, "..", "page.tsx"), "utf8").replace(/\r\n/g, "\n");

describe("物件一覧のまとめて変更: 担当者", () => {
  it("★選んだ物件の担当者を bulk-update の assignedTo で変える(確認のあとで)", () => {
    expect(src).toContain("askBulkUpdate(e, (v) => ({ assignedTo: v === BULK_UNASSIGN ? null : v }))");
    expect(src).toContain("担当者変更...");
  });

  it("★「担当者なしにする」は null を送る(ユーザーの id と重ならない値で選ぶ)", () => {
    expect(src).toContain('const BULK_UNASSIGN = "__unassign__"');
    expect(src).toContain("担当者なしにする");
  });

  it("選べる人は担当者の絞り込みと同じユーザー一覧", () => {
    const at = src.indexOf("担当者変更...");
    expect(src.slice(at, at + 300)).toContain("users.map(");
  });
});

describe("物件一覧のまとめて変更: 確認の小窓(2026-12-09)", () => {
  it("★3つのプルダウンとも、選んだ瞬間には変えず確認を挟む", () => {
    for (const k of ["caseStatus", "dmStatus", "assignedTo"]) {
      expect(src).toMatch(new RegExp(`askBulkUpdate\\(e, \\(v\\) => \\(\\{ ${k}: `));
    }
    // handleBulkUpdate を呼ぶのは確認の小窓の「変更する」の1か所だけ
    expect((src.match(/handleBulkUpdate\(/g) ?? []).length).toBe(1);
    expect(src.indexOf("handleBulkUpdate(change)")).toBeGreaterThan(src.indexOf("<ConfirmDialog"));
  });

  it("★選んだらプルダウンの表示を戻し、キャンセルなら何も送らない", () => {
    const fn = src.slice(src.indexOf("const askBulkUpdate"), src.indexOf("const pendingBulkText"));
    expect(fn).toContain('e.target.value = "";');
    expect(fn.indexOf('e.target.value = "";')).toBeLessThan(fn.indexOf("setPendingBulk("));
    expect(fn).not.toContain("handleBulkUpdate");
    expect(src).toContain("onCancel={() => setPendingBulk(null)}");
  });

  it("小窓は「変更する」(赤い削除のボタンにしない)・件数は選んでいる数", () => {
    expect(src).toContain('confirmLabel="変更する"');
    expect(src).toContain('confirmVariant="primary"');
    expect(src).toContain("bulkChangeConfirm(pendingBulk, selectedIds.size, users)");
  });
});

describe("確認の文(件数と変更後の値)", () => {
  const users = [{ id: "u1", name: "山田" }];
  it("担当者: 名前・担当者なし", () => {
    expect(bulkChangeConfirm({ assignedTo: "u1" }, 5, users).message).toBe("選んだ 5 件の担当者を「山田」に変えます。");
    expect(bulkChangeConfirm({ assignedTo: null }, 2, users).message).toBe("選んだ 2 件の担当者を「担当者なし」に変えます。");
  });
  it("案件ステータス: 取引の状態も変わることを添える", () => {
    const m = bulkChangeConfirm({ caseStatus: "appraisal" }, 3, users).message;
    expect(m).toBe("選んだ 3 件の案件ステータスを「査定中」に変えます。取引がある物件は、取引の状態も変わります。");
  });
  it("DM判断", () => {
    expect(bulkChangeConfirm({ dmStatus: "no_send" }, 1, users).message).toBe("選んだ 1 件のDM判断を「送付不可」に変えます。");
    expect(bulkChangeConfirm({ dmStatus: "send" }, 4, users).title).toBe("DM判断をまとめて変更");
  });
});
