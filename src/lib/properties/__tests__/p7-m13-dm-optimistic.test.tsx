import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

vi.mock("@/lib/api-client", () => ({ executePropertyAction: vi.fn() }));

import ActionBar from "@/components/properties/action-bar";
import {
  DM_ROLLBACK_TITLE,
  isConflictError,
  optimisticDmValue,
  runDmOptimistic,
  shownDmStatus,
  type DmOptimisticDeps,
} from "@/lib/properties/dm-optimistic";

/**
 * 画面の動きの改善 P7 M13(2026-12-24 発注者 OK): 物件の画面の「DM判断」3つのボタンだけ、
 * 押したら先に画面へ反映し、保存できなかったら必ず元に戻してトーストで知らせる。
 */

const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

function makeDeps(over: Partial<DmOptimisticDeps> = {}) {
  const log: string[] = [];
  const deps: DmOptimisticDeps = {
    execute: async () => {
      log.push("execute");
      return { message: "DM送付可に設定しました" };
    },
    refreshQuietly: async () => {
      log.push("quiet");
      return true;
    },
    refreshFully: () => log.push("full"),
    setOptimistic: (v) => log.push(`optimistic:${v}`),
    setMessage: (m) => log.push(`message:${m}`),
    notifyRollback: (r) => log.push(`rollback:${r}`),
    ...over,
  };
  return { deps, log };
}

const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

describe("先に見せてよいのは DM判断の3つだけ", () => {
  it("DM判断の3つは値に、ほかの操作は null(今までどおり結果を待つ)", () => {
    expect(optimisticDmValue("set_dm_send")).toBe("send");
    expect(optimisticDmValue("set_dm_no_send")).toBe("no_send");
    expect(optimisticDmValue("set_dm_hold")).toBe("hold");
    for (const k of ["assign_to_me", "mark_registry_obtained", "confirm_investigation", "toString", "constructor"]) {
      expect(optimisticDmValue(k)).toBeNull();
    }
  });

  it("画面の値: 待っている間は先に見せた値、それ以外はサーバーの値", () => {
    expect(shownDmStatus("hold", "send")).toBe("send");
    expect(shownDmStatus("hold", null)).toBe("hold");
  });

  it("409 だけを「ほかの人が先に更新した」とみなす", () => {
    expect(isConflictError(apiError(409, "x"))).toBe(true);
    expect(isConflictError(apiError(422, "x"))).toBe(false);
    expect(isConflictError(new Error("network"))).toBe(false);
    expect(isConflictError("409")).toBe(false);
  });
});

describe("保存の流れ", () => {
  it("保存できた: 先に見せる→保存→そっと読み直す→先に見せた値を外す(本筋の読み直しはしない)", async () => {
    const { deps, log } = makeDeps();
    await runDmOptimistic("send", deps);
    expect(log).toEqual(["optimistic:send", "execute", "message:DM送付可に設定しました", "quiet", "optimistic:null"]);
  });

  it("保存できたが静かに読み直せなかった: 本筋の読み直しに回す(元に戻したとは知らせない)", async () => {
    const { deps, log } = makeDeps({
      refreshQuietly: async () => {
        log.push("quiet");
        return false;
      },
    });
    await runDmOptimistic("send", deps);
    expect(log).toEqual(["optimistic:send", "execute", "message:DM送付可に設定しました", "quiet", "full", "optimistic:null"]);
    expect(log.some((l) => l.startsWith("rollback"))).toBe(false);
  });

  it("保存できたあと読み直しが投げても、元に戻したとは知らせない", async () => {
    const { deps, log } = makeDeps({
      refreshQuietly: async () => {
        log.push("quiet");
        throw new Error("boom");
      },
    });
    await runDmOptimistic("send", deps);
    expect(log).toEqual(["optimistic:send", "execute", "message:DM送付可に設定しました", "quiet", "full", "optimistic:null"]);
  });

  it("保存できなかった(所有者がいない等): 必ず元に戻し、理由を知らせる。読み直しはしない", async () => {
    const { deps, log } = makeDeps({
      execute: async () => {
        log.push("execute");
        throw apiError(422, "所有者が入っていない物件は送付可にできません");
      },
    });
    await runDmOptimistic("send", deps);
    expect(log).toEqual([
      "optimistic:send",
      "execute",
      "rollback:所有者が入っていない物件は送付可にできません",
      "optimistic:null",
    ]);
  });

  it("ほかの人が先に更新していた(409): 元に戻し、知らせ、最新をそっと読み直す", async () => {
    const { deps, log } = makeDeps({
      execute: async () => {
        log.push("execute");
        throw apiError(409, "他のユーザーが先に更新しました。");
      },
    });
    await runDmOptimistic("hold", deps);
    expect(log).toEqual(["optimistic:hold", "execute", "rollback:他のユーザーが先に更新しました。", "quiet", "optimistic:null"]);
  });

  it("通信が切れた(Error でない値が投げられた): 決まった文で知らせて元に戻す", async () => {
    const { deps, log } = makeDeps({
      execute: async () => {
        throw "offline";
      },
    });
    await runDmOptimistic("no_send", deps);
    expect(log).toEqual(["optimistic:no_send", "rollback:アクションに失敗しました", "optimistic:null"]);
  });
});

describe("画面のつなぎ方", () => {
  const idle = { loading: null, message: null, error: null, run: async () => {} };
  const render = (dmStatus: string, optimisticDm: string | null, loading: string | null = null) =>
    renderToStaticMarkup(
      createElement(ActionBar, {
        dmStatus,
        hasOwners: true,
        assignedToMe: true,
        action: { ...idle, loading, optimisticDm },
      }),
    );
  const pressedLabel = (html: string) => {
    const at = html.indexOf('aria-pressed="true"');
    return html.slice(at, html.indexOf("</button>", at)).replace(/<[^>]+>/g, "").replace(/^[^>]*>/, "");
  };

  it("待っている間は先に見せた値が選ばれ、ほかのボタンは押せない(続けて押して順番が入れ替わらない)", () => {
    const html = render("hold", "send", "set_dm_send");
    expect(pressedLabel(html)).toContain("送付可");
    expect(pressedLabel(html)).not.toContain("未判断");
    const buttons = html.match(/<button[^>]*aria-pressed[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(3);
    for (const b of buttons) expect(b).toContain("disabled");
  });

  it("先に見せた値が外れたら(元に戻したら)サーバーの値の選択に戻る", () => {
    expect(pressedLabel(render("hold", null))).toContain("未判断");
  });

  it("物件の画面: 静かな読み直しを渡し、基本情報タブの札も同じ値を出す", () => {
    const s = code("src/app/(dashboard)/properties/[id]/page.tsx");
    expect(s).toContain("usePropertyAction(id, fetchProperty, refreshPropertyQuietly)");
    expect(s).toContain("dmStatus={shownDmStatus(property.dmStatus, propertyAction.optimisticDm)}");
    expect(s).toMatch(/label="DM判断"\s*value=\{dmStatus\}/);
  });

  it("元に戻したら赤いトーストで知らせる(住所・所有者名は入れない=理由の文だけ)", () => {
    const s = code("src/components/properties/action-bar.tsx");
    expect(s).toContain(
      'notifyRollback: (reason) => toast({ tone: "red", icon: "info", title: DM_ROLLBACK_TITLE, body: reason }),',
    );
    expect(DM_ROLLBACK_TITLE).toBe("DM判断を変えられませんでした");
  });

  it("対象外: 段取りのチェック・取引の状態・謄本の取得には使わない", () => {
    for (const p of [
      "src/components/deals/deal-schedule.tsx",
      "src/components/deals/deal-basic-panel.tsx",
      "src/app/(dashboard)/properties/registry-fetch/[jobId]/page.tsx",
    ]) {
      expect(code(p)).not.toContain("dm-optimistic");
    }
  });

  it("操作の記録はサーバーが保存できたときだけ(窓口は変えない)", () => {
    const s = code("src/app/api/properties/[id]/actions/route.ts");
    const conflict = s.indexOf("if (result.count === 0)");
    const audit = s.indexOf("await writeAuditLog(");
    expect(conflict).toBeGreaterThan(0);
    expect(audit).toBeGreaterThan(conflict);
  });
});
