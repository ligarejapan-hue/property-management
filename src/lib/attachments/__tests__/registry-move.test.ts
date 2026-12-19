/**
 * 「謄本に移す」「通常に戻す」の見分けと、戻したときの登記状況(2026-12-14 発注者・12-15 案a)。
 */
import { describe, it, expect, vi } from "vitest";
import {
  ATTACHMENT_TYPE_CHANGE_ACTION,
  decideStatusRevert,
  isMovedFromGeneral,
  latestTypeChanges,
  parseTypeChangeDetail,
} from "../registry-move";

describe("parseTypeChangeDetail", () => {
  it("移した・戻したの記録だけ読む", () => {
    expect(parseTypeChangeDetail({ to: "registry", statusRaised: true, statusChangeLogId: "l1" })).toEqual({
      to: "registry", statusRaised: true, statusChangeLogId: "l1",
    });
    expect(parseTypeChangeDetail({ to: "general" })).toEqual({ to: "general", statusRaised: false, statusChangeLogId: null });
    expect(parseTypeChangeDetail({ to: "report" })).toBeNull();
    expect(parseTypeChangeDetail(null)).toBeNull();
    expect(parseTypeChangeDetail([])).toBeNull();
  });
});

describe("latestTypeChanges / isMovedFromGeneral", () => {
  it("添付ごとにいちばん新しい記録だけ使う(新しい順で返ってくる)", async () => {
    const findMany = vi.fn(async () => [
      { targetId: "a", detail: { to: "general" } },
      { targetId: "a", detail: { to: "registry" } },
      { targetId: "b", detail: { to: "registry" } },
      { targetId: null, detail: { to: "registry" } },
    ]);
    const m = await latestTypeChanges({ auditLog: { findMany } }, ["a", "b", "c"]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { action: ATTACHMENT_TYPE_CHANGE_ACTION, targetTable: "attachments", targetId: { in: ["a", "b", "c"] } },
    }));
    expect(isMovedFromGeneral(m.get("a"))).toBe(false);
    expect(isMovedFromGeneral(m.get("b"))).toBe(true);
    // 記録の無い謄本(有料取得・最初から謄本)は戻せない
    expect(isMovedFromGeneral(m.get("c"))).toBe(false);
  });
  it("添付が無ければ読まない", async () => {
    const findMany = vi.fn();
    expect((await latestTypeChanges({ auditLog: { findMany } }, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("decideStatusRevert(案a)", () => {
  const ok = {
    registryStatus: "obtained",
    registryCountAfter: 0,
    latestStatusLog: { id: "l1", source: "auto", newValue: "obtained" },
    raisedLogIds: new Set(["l1"]),
  };
  it("全部そろったときだけ戻す", () => {
    expect(decideStatusRevert(ok)).toBe(true);
  });
  it.each([
    ["取得済でない(取得中)", { registryStatus: "scheduled" }],
    ["取得済でない(未確認)", { registryStatus: "unconfirmed" }],
    ["謄本が残っている", { registryCountAfter: 1 }],
    ["変更履歴が無い", { latestStatusLog: null }],
    ["そのあと人が変えた", { latestStatusLog: { id: "l2", source: "manual", newValue: "obtained" } }],
    ["新しい行が自動だが移したときの行ではない(取得など)", { latestStatusLog: { id: "l2", source: "auto", newValue: "obtained" } }],
    ["移したときに上げていない", { raisedLogIds: new Set<string>() }],
  ])("%s ときは戻さない", (_l, over) => {
    expect(decideStatusRevert({ ...ok, ...over })).toBe(false);
  });
});
