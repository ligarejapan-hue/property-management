import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REMEMBERED_OPEN_EVENT,
  isSafeOpenKey,
  readRememberedOpen,
  resetRememberedOpenMemory,
  subscribeRememberedOpen,
  writeRememberedOpen,
} from "../remembered-open";

// 画面の動きの改善 P1b(M18): 開閉の記憶。小さな偽の window / localStorage で動かす。
let store: Map<string, string>;
let broken: boolean;
let events: string[];
let listeners: Map<string, Set<() => void>>;

beforeEach(() => {
  resetRememberedOpenMemory();
  store = new Map();
  broken = false;
  events = [];
  listeners = new Map();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => {
        if (broken) throw new Error("blocked");
        return store.get(k) ?? null;
      },
      setItem: (k: string, v: string) => {
        if (broken) throw new Error("blocked");
        store.set(k, v);
      },
    },
    addEventListener: (t: string, f: () => void) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(f);
    },
    removeEventListener: (t: string, f: () => void) => listeners.get(t)?.delete(f),
    dispatchEvent: (e: Event) => {
      events.push(e.type);
      listeners.get(e.type)?.forEach((f) => f());
      return true;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("開閉の記憶", () => {
  it("覚えていなければ null・開いた/閉じたを '1'/'0' で覚える", () => {
    expect(readRememberedOpen("sidebar:prop")).toBeNull();
    writeRememberedOpen("sidebar:prop", true);
    expect(store.get("pm-open:sidebar:prop")).toBe("1");
    expect(readRememberedOpen("sidebar:prop")).toBe(true);
    writeRememberedOpen("sidebar:prop", false);
    expect(readRememberedOpen("sidebar:prop")).toBe(false);
  });

  it("★鍵は決まった名前だけ(物件の ID・日本語・空白・大文字を入れない)。合わない鍵は端末に書かない", () => {
    for (const bad of ["", "物件", "deal 1", "Sidebar:prop", "a".repeat(80), "x/../y", "550E8400-E29B"]) {
      expect(isSafeOpenKey(bad), bad).toBe(false);
      writeRememberedOpen(bad, true);
    }
    expect(store.size).toBe(0);
    expect(isSafeOpenKey("deal-schedule:payments")).toBe(true);
  });

  it("知らない値は覚えていない扱い", () => {
    store.set("pm-open:sidebar:prop", "yes");
    expect(readRememberedOpen("sidebar:prop")).toBeNull();
  });

  it("端末に書けない・読めないときも例外を出さない", () => {
    broken = true;
    expect(() => writeRememberedOpen("sidebar:prop", true)).not.toThrow();
    expect(() => readRememberedOpen("sidebar:other")).not.toThrow();
    expect(readRememberedOpen("sidebar:other")).toBeNull();
  });

  it("★端末に書けなくても、この画面の間は開閉が効く(@codex #862 P2: 開けなくなりリンクへ行けない)", () => {
    broken = true;
    writeRememberedOpen("sidebar:prop", true);
    expect(readRememberedOpen("sidebar:prop")).toBe(true);
    writeRememberedOpen("sidebar:prop", false);
    expect(readRememberedOpen("sidebar:prop")).toBe(false);
  });

  it("★書けるが古い値が残る端末(容量いっぱいで書き込みだけ失敗)でも、この画面の控えを先に使う", () => {
    store.set("pm-open:sidebar:prop", "0");
    const realSet = (window as unknown as { localStorage: { setItem: unknown } }).localStorage;
    realSet.setItem = () => {
      throw new Error("quota");
    };
    writeRememberedOpen("sidebar:prop", true);
    expect(readRememberedOpen("sidebar:prop")).toBe(true);
  });

  it("鍵が決まりに合わなくても、この画面の間は開閉が効く(端末には書かない)", () => {
    writeRememberedOpen("物件", true);
    expect(readRememberedOpen("物件")).toBe(true);
    expect(store.size).toBe(0);
  });

  it("別のタブが書いたら(storage)、この画面の控えを捨てて端末の値を見る", () => {
    const off = subscribeRememberedOpen(() => {});
    writeRememberedOpen("sidebar:prop", true);
    store.set("pm-open:sidebar:prop", "0");
    listeners.get("storage")?.forEach((f) => f());
    expect(readRememberedOpen("sidebar:prop")).toBe(false);
    off();
  });

  it("書いたら合図を出し、同じ画面の購読者と別のタブの書き込み(storage)の両方を聞く", () => {
    const seen: number[] = [];
    const off = subscribeRememberedOpen(() => seen.push(1));
    writeRememberedOpen("sidebar:prop", true);
    expect(events).toContain(REMEMBERED_OPEN_EVENT);
    expect(seen.length).toBe(1);
    listeners.get("storage")?.forEach((f) => f());
    expect(seen.length).toBe(2);
    off();
    writeRememberedOpen("sidebar:prop", false);
    expect(seen.length).toBe(2);
  });
});
