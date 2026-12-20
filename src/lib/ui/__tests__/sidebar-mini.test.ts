import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_MINI_MEDIA,
  applySidebarMini,
  readSidebarMini,
  readSidebarMiniPref,
  subscribeSidebarMini,
} from "../sidebar-mini";

// 画面の動きの改善 P1b(M51): 左のメニューを細くたたむ。小さな偽の document / window で動かす。
let attrs: Map<string, string>;
let store: Map<string, string>;
let wide: boolean;
let mqListeners: Set<() => void>;
let winListeners: Map<string, Set<() => void>>;

beforeEach(() => {
  attrs = new Map();
  store = new Map();
  wide = true;
  mqListeners = new Set();
  winListeners = new Map();
  vi.stubGlobal("document", {
    documentElement: {
      getAttribute: (k: string) => attrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      removeAttribute: (k: string) => attrs.delete(k),
    },
  });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
    matchMedia: (q: string) => {
      expect(q).toBe(SIDEBAR_MINI_MEDIA);
      return {
        matches: wide,
        addEventListener: (_: string, f: () => void) => mqListeners.add(f),
        removeEventListener: (_: string, f: () => void) => mqListeners.delete(f),
      };
    },
    addEventListener: (t: string, f: () => void) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t)!.add(f);
    },
    removeEventListener: (t: string, f: () => void) => winListeners.get(t)?.delete(f),
    dispatchEvent: (e: Event) => {
      winListeners.get(e.type)?.forEach((f) => f());
      return true;
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("左のメニューを細くたたむ", () => {
  it("たたむと html に data-sidebar=mini を付け、この端末に 'mini' だけを覚える。広げると両方消す", () => {
    applySidebarMini(true);
    expect(attrs.get("data-sidebar")).toBe("mini");
    expect(store.get("pm-sidebar")).toBe("mini");
    expect(readSidebarMini()).toBe(true);
    applySidebarMini(false);
    expect(attrs.has("data-sidebar")).toBe(false);
    expect(store.has("pm-sidebar")).toBe(false);
    expect(readSidebarMini()).toBe(false);
  });

  it("★狭い画面(スマホのメニュー)では、覚えていても広い形の扱い(グループを押しても広い画面の設定を消さない)", () => {
    applySidebarMini(true);
    wide = false;
    expect(readSidebarMiniPref()).toBe(true);
    expect(readSidebarMini()).toBe(false);
  });

  it("切り替えと画面の幅の変化の両方を聞く", () => {
    let n = 0;
    const off = subscribeSidebarMini(() => n++);
    applySidebarMini(true);
    mqListeners.forEach((f) => f());
    expect(n).toBe(2);
    off();
    expect(mqListeners.size).toBe(0);
  });
});
