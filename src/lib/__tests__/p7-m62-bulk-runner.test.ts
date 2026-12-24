import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createBulkRunner, isRunnableStatus, pausedMessage, type ProcessNextLike } from "../registry-fetch/bulk/runner";
import type { RegistryFetchJobProgress } from "../api-client";
import { dockStatusText } from "@/components/registry-fetch/registry-bulk-dock";

// 画面の動きの改善 M62(2026-12-24): 謄本の一括取得を、ほかの画面へ移っても進め、右下の小窓に出す。

const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

const prog = (status: RegistryFetchJobProgress["status"], done = 0, total = 3): RegistryFetchJobProgress => ({
  jobId: "J",
  status,
  certificateType: "owner",
  pausedReason: status === "paused" ? "charged_but_failed" : null,
  activeItemId: null,
  counts: { total, pending: total - done, processing: 0, done, failed: 0, skipped: 0, chargedButFailed: 0 } as RegistryFetchJobProgress["counts"],
  items: [],
});

function setup(outcomes: ProcessNextLike["outcome"][], opts: { mark?: () => string | null } = {}) {
  const queue = [...outcomes];
  let status: RegistryFetchJobProgress["status"] = "processing";
  let done = 0;
  const processNext = vi.fn(async () => {
    const outcome = queue.shift() ?? "drained";
    if (outcome === "processed") done += 1;
    if (outcome === "drained") status = "completed";
    if (outcome === "paused") status = "paused";
    if (outcome === "cancelled") status = "cancelled";
    return { outcome, errorCode: outcome === "paused" ? "charged_but_failed" : null, retryAfterMs: 1 };
  });
  const fetchJob = vi.fn(async () => prog(status, done));
  const cancel = vi.fn(async () => {
    status = "cancelled";
    return {};
  });
  const store = { v: null as string | null };
  const storage = { get: () => store.v, set: (v: string) => (store.v = v), clear: () => (store.v = null) };
  const runner = createBulkRunner({
    processNext,
    fetchJob,
    cancel,
    sleep: async () => {},
    readMark: opts.mark ?? (() => "m1"),
    storage,
  });
  return { runner, processNext, fetchJob, cancel, store, setStatus: (s: typeof status) => (status = s) };
}

describe("進め役(runner)", () => {
  it("1件ずつ進め、最後にもう一度頼んで完了にする(前の画面の進め方と同じ)", async () => {
    const s = setup(["processed", "processed", "drained"]);
    s.runner.start("J", "U");
    await flush();
    expect(s.processNext).toHaveBeenCalledTimes(3);
    const st = s.runner.getState()!;
    expect(st.progress?.status).toBe("completed");
    expect(st.running).toBe(false);
    expect(st.notice).toBe("すべての項目の処理が終わりました。");
    // 終わったジョブは控えを消す(読み直しで再開しない)
    expect(s.store.v).toBeNull();
  });

  it("⚠課金済みの失敗で一時停止したら、そこで止まる(自分からは再開しない)", async () => {
    const s = setup(["processed", "paused", "processed"]);
    s.runner.start("J", "U");
    await flush();
    expect(s.processNext).toHaveBeenCalledTimes(2);
    expect(s.runner.getState()!.notice).toBe(pausedMessage("charged_but_failed"));
    expect(s.runner.getState()!.progress?.status).toBe("paused");
  });

  it("順番待ち・ほかで実行中は待ってから続ける", async () => {
    const s = setup(["rate_limited", "busy", "processed", "drained"]);
    s.runner.start("J", "U");
    await flush();
    expect(s.processNext).toHaveBeenCalledTimes(4);
  });

  it("止める=今の中止の窓口。ループは節目で止まる", async () => {
    const s = setup(["processed", "processed", "processed", "processed"]);
    s.runner.start("J", "U");
    await s.runner.cancel("J");
    await flush();
    expect(s.cancel).toHaveBeenCalledWith("J");
    expect(s.processNext.mock.calls.length).toBeLessThanOrEqual(2);
    expect(s.runner.getState()!.notice).toBe("中止しました（実行中の1件は最後まで進みます）。");
    expect(s.store.v).toBeNull();
  });

  it("中止を待つ間に別のジョブを始めたら、そちらに中止の一言を付けず控えも消さない(@codex #906 P2)", async () => {
    const s = setup([]);
    s.processNext.mockImplementation(() => new Promise(() => {})); // 回り続ける(終わらない)
    s.runner.start("A", "U");
    let releaseFetch: () => void = () => {};
    s.fetchJob.mockImplementationOnce(() => new Promise((res) => (releaseFetch = () => res(prog("cancelled")))));
    const pending = s.runner.cancel("A");
    await flush(); // 中止の窓口が返り、表示の取り直しを待っている
    s.runner.start("B", "U");
    releaseFetch();
    await pending;
    expect(s.runner.getState()!.jobId).toBe("B");
    expect(s.runner.getState()!.notice).toBeNull();
    expect(s.store.v).toBe(JSON.stringify({ jobId: "B", userId: "U" }));
  });

  it("⚠ログアウト・別の人がログイン(後片付けの合図が変わった)なら、次の1件を頼まない", async () => {
    let mark = "m1";
    const s = setup(["processed", "processed", "processed", "drained"], { mark: () => mark });
    s.runner.start("J", "U");
    mark = "m2";
    await flush();
    expect(s.processNext.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("⚠別の人のセッションになったら止めて、持っている数も消す", async () => {
    const s = setup(["processed", "processed", "drained"]);
    s.runner.start("J", "U");
    s.runner.stopIfNotUser("OTHER");
    await flush();
    expect(s.runner.getState()).toBeNull();
    expect(s.store.v).toBeNull();
    expect(s.processNext.mock.calls.length).toBeLessThanOrEqual(1);
    // 同じ人なら何もしない
    s.runner.start("J", "U");
    s.runner.stopIfNotUser("U");
    expect(s.runner.getState()).not.toBeNull();
  });

  it("同じジョブで回っている間に start をもう一度呼んでも、二重に回さない", async () => {
    const s = setup(["processed", "drained"]);
    s.runner.start("J", "U");
    s.runner.start("J", "U");
    await flush();
    expect(s.processNext).toHaveBeenCalledTimes(2);
  });

  it("同じタブで読み直したら、控えてあった同じ人の runnable なジョブを続きから進める", async () => {
    const s = setup(["processed", "drained"]);
    s.store.v = JSON.stringify({ jobId: "J", userId: "U" });
    s.runner.stopIfNotUser("U"); // 小窓はログインしている人を先に知らせる
    await s.runner.restore("U");
    await flush();
    expect(s.processNext).toHaveBeenCalledTimes(2);
  });

  it("⚠読み直しの続きを待っている間に人が替わったら、前の人のジョブを始めない(@codex #906 P2)", async () => {
    const s = setup(["processed", "drained"]);
    s.store.v = JSON.stringify({ jobId: "J", userId: "U" });
    s.runner.stopIfNotUser("U");
    let release: () => void = () => {};
    s.fetchJob.mockImplementationOnce(() => new Promise((res) => (release = () => res(prog("processing")))));
    const pending = s.runner.restore("U");
    s.runner.stopIfNotUser("OTHER");
    release();
    await pending;
    await flush();
    expect(s.runner.getState()).toBeNull();
    expect(s.processNext).not.toHaveBeenCalled();
  });

  it("ログインしている人を知らせても、同じ人で始めたばかりの取得は止めない", async () => {
    const s = setup(["processed", "drained"]);
    s.runner.start("J", "U");
    s.runner.stopIfNotUser("U");
    await flush();
    expect(s.processNext).toHaveBeenCalledTimes(2);
    expect(s.runner.getState()!.progress?.status).toBe("completed");
  });

  it("読み直しの続きの取得が失敗しても、待つ間に始めた別のジョブの控えを消さない(@codex #906 P2)", async () => {
    const s = setup([]);
    s.processNext.mockImplementation(() => new Promise(() => {}));
    s.store.v = JSON.stringify({ jobId: "A", userId: "U" });
    s.runner.stopIfNotUser("U");
    let fail: () => void = () => {};
    s.fetchJob.mockImplementationOnce(() => new Promise((_res, rej) => (fail = () => rej(new Error("net")))));
    const pending = s.runner.restore("U");
    s.runner.start("B", "U");
    fail();
    await pending;
    expect(s.store.v).toBe(JSON.stringify({ jobId: "B", userId: "U" }));
  });

  it("中止が失敗したら、止まったことを状態に残す(小窓が「取得中」と出し続けない・@codex #906 P2)", async () => {
    const s = setup([]);
    s.processNext.mockImplementation(async () => ({ outcome: "busy", errorCode: null, retryAfterMs: 1 }));
    s.cancel.mockRejectedValueOnce(new Error("中止できませんでした"));
    s.runner.start("J", "U");
    await expect(s.runner.cancel("J")).rejects.toThrow("中止できませんでした");
    await flush();
    const st = s.runner.getState()!;
    expect(st.running).toBe(false);
    expect(st.error).toBe("中止できませんでした");
    expect(dockStatusText(st.progress?.status, st.running, st.error)).toBe("止まりました（画面を開くと続きから進みます）");
  });

  it("小窓: 進め役が失敗で止まったら「取得中」と出さない", () => {
    expect(dockStatusText("processing", false, "処理に失敗しました")).toBe("止まりました（画面を開くと続きから進みます）");
    expect(dockStatusText("processing", true, null)).toBe("取得中…");
    expect(dockStatusText("paused", false, null)).toBe("一時停止（マイページを確認してください）");
  });

  it("読み直しの続きを待つ間に別のジョブを始めて終わり、小窓を閉じても、古い続きは始めない(@codex #906 P2)", async () => {
    const s = setup(["drained"]);
    s.store.v = JSON.stringify({ jobId: "A", userId: "U" });
    s.runner.stopIfNotUser("U");
    let release: () => void = () => {};
    s.fetchJob.mockImplementationOnce(() => new Promise((res) => (release = () => res({ ...prog("processing"), jobId: "A" }))));
    const pending = s.runner.restore("U");
    s.runner.start("B", "U");
    await flush();
    s.runner.dismiss();
    expect(s.runner.getState()).toBeNull();
    const calls = s.processNext.mock.calls.length;
    release();
    await pending;
    await flush();
    expect(s.processNext.mock.calls.length).toBe(calls);
    expect(s.runner.getState()).toBeNull();
  });

  it("控えが別の人・終わったジョブ・壊れた値なら進めず、控えを消す", async () => {
    const a = setup([]);
    a.store.v = JSON.stringify({ jobId: "J", userId: "OTHER" });
    await a.runner.restore("U");
    expect(a.processNext).not.toHaveBeenCalled();
    expect(a.store.v).toBeNull();
    const b = setup([]);
    b.setStatus("paused");
    b.store.v = JSON.stringify({ jobId: "J", userId: "U" });
    b.runner.stopIfNotUser("U");
    await b.runner.restore("U");
    expect(b.processNext).not.toHaveBeenCalled();
    expect(b.store.v).toBeNull();
    const c = setup([]);
    c.store.v = "{oops";
    await c.runner.restore("U");
    expect(c.store.v).toBeNull();
  });

  it("ほかのジョブを進めている間に別のジョブを取り直しても、進めている取得を止めない", async () => {
    let release: () => void = () => {};
    const s = setup([]);
    s.processNext.mockImplementationOnce(() => new Promise((res) => (release = () => res({ outcome: "drained", errorCode: null, retryAfterMs: 1 }))));
    s.runner.start("J", "U");
    const p = await s.runner.refresh("OLD", "U");
    expect(p.jobId).toBe("J"); // 偽の窓口の値(取った値をそのまま返す)
    expect(s.runner.getState()!.jobId).toBe("J");
    expect(s.runner.getState()!.running).toBe(true);
    release();
    await flush();
  });

  it("見ているだけのジョブを取り直しても進め役の状態を作らない=控えてあったジョブの続きを塞がない(@codex #906 P2)", async () => {
    const s = setup(["processed", "drained"]);
    s.store.v = JSON.stringify({ jobId: "A", userId: "U" });
    s.runner.stopIfNotUser("U");
    await s.runner.refresh("B", "U"); // 終わったジョブ B の画面を読み直した
    expect(s.runner.getState()).toBeNull();
    await s.runner.restore("U");
    await flush();
    expect(s.runner.getState()!.jobId).toBe("A");
    expect(s.processNext).toHaveBeenCalledTimes(2);
  });

  it("始める前に取った進み具合を持って始める(最初の1件を待つ間も件数が出る・@codex #906 P2)", () => {
    const s = setup([]);
    s.processNext.mockImplementation(() => new Promise(() => {}));
    s.runner.start("J", "U", prog("processing", 1, 5));
    expect(s.runner.getState()!.progress?.counts.total).toBe(5);
    expect(s.runner.getState()!.running).toBe(true);
    expect(code("src/components/registry-fetch/registry-bulk-dock.tsx")).toContain("const canCancel = state.running || isRunnableStatus(st)");
  });

  it("持つのは件数と状態だけ(物件名・住所・所有者名の欄が無い)", () => {
    const src = code("src/lib/registry-fetch/bulk/runner.ts");
    expect(src).not.toMatch(/address|ownerName|buildingName/);
    expect(isRunnableStatus("pending")).toBe(true);
    expect(isRunnableStatus("paused")).toBe(false);
  });
});

describe("画面のつなぎ", () => {
  it("全画面の枠に小窓を置く", () => {
    expect(code("src/app/(dashboard)/layout.tsx")).toContain("<RegistryBulkDock />");
  });
  it("進み具合の画面は、離れても止めない(進め役に任せる)。再開は画面の「残りの取得を再開する」だけ", () => {
    const page = code("src/app/(dashboard)/properties/registry-fetch/[jobId]/page.tsx");
    // ⚠遅れて届いた古いジョブの値で、今進めているジョブを替えない(@codex #906 P2)
    expect(page).toMatch(/const p = await bulkRunner\.refresh\(jobId, userId\);[\s\S]{0,120}if \(!mounted\) return;\s*setLocalProgress\(p\);\s*[\s\S]{0,80}if \(isRunnableStatus\(p\.status\)\) bulkRunner\.start\(jobId, userId, p\);/);
    // 見ているだけのジョブを止めたら、その画面の値も取り直す(@codex #906 P2)
    expect(page).toMatch(/await bulkRunner\.cancel\(jobId\);\s*\/\/[^\n]*\n\s*setLocalProgress\(await bulkRunner\.refresh\(jobId, userId \?\? ""\)\);/);
    expect(page).not.toContain("stopRef");
    // ⚠再開を待つ間に別のジョブへ移ったら始めない(@codex #906 P2)
    expect(page).toMatch(/await resumeRegistryFetchJob\(jobId\);[\s\S]{0,200}if \(viewingRef\.current !== jobId\) return;\s*setLocalProgress\(p\);\s*bulkRunner\.start\(jobId, userId, p\);/);
    // 再開したあとの値を取り直してから始める(@codex #906 P2)
    expect(page).toMatch(/await resumeRegistryFetchJob\(jobId\);\s*\/\/[^\n]*\n\s*const p = await bulkRunner\.refresh\(jobId, userId\);/);
    expect(page).toContain("このタブを開いている間は、ほかの画面へ移っても取得が続きます");
  });
  it("⚠小窓からは再開しない(再開の窓口を呼ばない)・止めるは中止の窓口", () => {
    const dock = code("src/components/registry-fetch/registry-bulk-dock.tsx");
    expect(dock).not.toMatch(/resume/i);
    expect(dock).toContain("bulkRunner.cancel(state.jobId)");
    expect(dock).toContain("一時停止（マイページを確認してください）");
    // 進み具合の画面を開いているときは出さない
    expect(dock).toContain("if (pathname === pageHref) return null;");
    // 別の人になったら止める・同じ人なら続きから
    expect(dock).toMatch(/bulkRunner\.stopIfNotUser\(userId\);\s*if \(userId\) void bulkRunner\.restore\(userId\);/);
  });
});
