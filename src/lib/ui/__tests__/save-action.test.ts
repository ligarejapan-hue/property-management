/**
 * 画面の動きの改善 P1a(M01): 保存ボタンの「保存中→保存しました」と二度押しの守り。
 */
import { describe, expect, it, vi } from "vitest";
import { createSaveAction, type SaveActionState } from "../save-action";

function setup() {
  const states: SaveActionState[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const c = createSaveAction({
    onState: (s) => states.push(s),
    doneMs: 1200,
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length - 1;
    },
    clearTimer: (h) => {
      timers[h as number] = { fn: () => {}, ms: -1 };
    },
  });
  return { c, states, timers };
}

function deferred() {
  let resolve!: (v: boolean | void) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<boolean | void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("createSaveAction", () => {
  it("★走っている間に押しても2回目は走らない(同じ瞬間の連打も止める)", async () => {
    const { c } = setup();
    const d = deferred();
    const fn = vi.fn(() => d.promise);
    const first = c.run(fn);
    const second = c.run(fn);
    const third = c.run(fn);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(await second).toBe(false);
    expect(await third).toBe(false);
    d.resolve(true);
    expect(await first).toBe(true);
  });

  it("成功したら saving → done、doneMs のあと idle に戻る", async () => {
    const { c, states, timers } = setup();
    await c.run(async () => true);
    expect(states).toEqual(["saving", "done"]);
    expect(timers.at(-1)?.ms).toBe(1200);
    timers.at(-1)!.fn();
    expect(states).toEqual(["saving", "done", "idle"]);
  });

  it("何も返さない fn も成功として扱う", async () => {
    const { c, states } = setup();
    expect(await c.run(async () => {})).toBe(true);
    expect(states.at(-1)).toBe("done");
  });

  it("★false を返したら(保存しなかった)✓を出さない", async () => {
    const { c, states, timers } = setup();
    expect(await c.run(async () => false)).toBe(false);
    expect(states).toEqual(["saving", "idle"]);
    expect(timers).toHaveLength(0);
  });

  it("★失敗(例外)したら✓を出さずに idle へ戻し、例外はそのまま返す", async () => {
    const { c, states } = setup();
    await expect(c.run(async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(states).toEqual(["saving", "idle"]);
    expect(c.isBusy()).toBe(false);
  });

  it("終わったあとは、また押せる", async () => {
    const { c } = setup();
    const fn = vi.fn(async () => true);
    await c.run(fn);
    await c.run(fn);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("「保存しました」の間にもう一度保存したら、前の戻すタイマーを止める", async () => {
    const { c, states, timers } = setup();
    await c.run(async () => true);
    const firstTimer = timers.length - 1;
    await c.run(async () => true);
    expect(timers[firstTimer].ms).toBe(-1);
    expect(states).toEqual(["saving", "done", "saving", "done"]);
  });

  it("外したあとは状態を知らせず、走らせない", async () => {
    const { c, states } = setup();
    const d = deferred();
    const p = c.run(() => d.promise);
    c.dispose();
    d.resolve(true);
    await p;
    expect(states).toEqual(["saving"]);
    const fn = vi.fn(async () => true);
    expect(await c.run(fn)).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });
});
