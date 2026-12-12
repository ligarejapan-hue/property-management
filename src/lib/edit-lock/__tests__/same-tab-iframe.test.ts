/**
 * 同じ人が同じ物件を「同じタブの中の2画面目(iframe)」で開いて閉じても、
 * 1画面目の鍵が残って保存でき、キャンセルで自分の鍵が外れる(2026-12-12 実機確認)。
 *
 * 同じタブの iframe は sessionStorage を親の画面と**共有**する(複製タブは写し)。
 * ここでは「同じ保存場所を指す、別のモジュールインスタンス」(vi.resetModules で読み直す)
 * を2画面目として使い、偽のサーバーは本物の窓口と同じく「利用者+合言葉」が一致する
 * ときだけ合図・解放を受け付ける(service.ts の heartbeatEditLock / releaseEditLock の条件)。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import * as firstScreen from "../screen-token-client";
import type { ScreenTokenChannel, ScreenTokenEnv } from "../screen-token-client";
import { createEditLockController } from "../controller";
import type { AcquireResponse, HeartbeatResponse, EditLockUiState } from "../ui-state";
import { EDIT_SCREEN_HEADER } from "../header-names";

/** 同じ名前で開いた相手にだけ届ける BroadcastChannel の代役(送った本人には届かない)。 */
function createChannelHub() {
  const rooms = new Map<string, Map<symbol, (data: unknown) => void>>();
  return {
    openChannel(name: string): ScreenTokenChannel {
      const id = Symbol("endpoint");
      const room = rooms.get(name) ?? new Map<symbol, (data: unknown) => void>();
      rooms.set(name, room);
      return {
        postMessage(data) {
          for (const [other, handler] of room.entries()) if (other !== id) handler(data);
        },
        onMessage(handler) {
          room.set(id, handler);
        },
        close() {
          room.delete(id);
        },
      };
    },
  };
}

/** 1つのタブ=1つの sessionStorage を、親の画面と iframe の両方が使う。 */
function createSharedTabEnv(): { env: ScreenTokenEnv; storage: Map<string, string> } {
  const storage = new Map<string, string>();
  const hub = createChannelHub();
  let n = 0;
  return {
    storage,
    env: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => {
        storage.set(k, v);
      },
      openChannel: (name) => hub.openChannel(name),
      newId: () => `token-${++n}`,
    },
  };
}

const LOCK_ID = "22222222-2222-4222-8222-222222222222";
const SINCE = "2026-12-12T04:48:00.000Z";

/** 本物の窓口と同じ条件(同じ合言葉のときだけ)で答える偽のサーバー(利用者は1人)。 */
function createFakeServer() {
  let lock: { id: string; token: string } | null = null;
  return {
    acquire(token: string): AcquireResponse {
      if (lock && lock.token !== token) {
        return { state: "held_by_self_other_screen", holderName: "自分", since: SINCE } as AcquireResponse;
      }
      lock = { id: LOCK_ID, token };
      return { state: "mine", lockId: LOCK_ID, since: SINCE };
    },
    heartbeat(token: string): HeartbeatResponse {
      return lock && lock.token === token ? { state: "mine", idleSince: SINCE } : { state: "lost", reason: "expired" };
    },
    release(lockId: string, token: string): void {
      if (lock && lock.id === lockId && lock.token === token) lock = null;
    },
    current: () => lock,
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe("同じタブの2画面目(iframe)を開いて閉じても、1画面目の鍵は残る", () => {
  beforeEach(() => {
    firstScreen.resetScreenTokenForTest();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });
  afterEach(() => {
    firstScreen.setScreenTokenEnvForTest(null);
    vi.useRealTimers();
  });

  async function openFirstScreenAndAcquire() {
    const { env, storage } = createSharedTabEnv();
    firstScreen.setScreenTokenEnvForTest(env);
    // 1画面目を開く: 複製タブ確認(誰も答えない=300ms待つ)→応答器を張る。
    const probe = firstScreen.ensureUniqueScreenToken();
    await vi.advanceTimersByTimeAsync(firstScreen.SCREEN_TOKEN_PROBE_MS);
    const firstToken = await probe;
    const stopFirst = firstScreen.answerScreenTokenProbes();

    const server = createFakeServer();
    // 本物の api-client と同じく、送るたびに editLockHeaders() の合言葉を使う。
    const sentToken = () => firstScreen.editLockHeaders()[EDIT_SCREEN_HEADER];
    let tick: (() => void) | null = null;
    let state: EditLockUiState = { kind: "idle" };
    const controller = createEditLockController({
      acquire: async () => server.acquire(sentToken()),
      heartbeat: async () => server.heartbeat(sentToken()),
      release: async (lockId) => server.release(lockId, sentToken()),
      releaseByBeacon: (lockId) => server.release(lockId, sentToken()),
      onState: (next) => {
        state = next;
      },
      now: () => Date.parse(SINCE),
      setInterval: (fn) => {
        tick = fn;
        return 1;
      },
      clearInterval: () => {
        tick = null;
      },
    });
    // 「物件を編集」を開く=鍵を取る。
    await controller.acquire();
    expect(state.kind).toBe("mine");
    return {
      env,
      storage,
      firstToken,
      server,
      controller,
      sentToken,
      stopFirst,
      state: () => state,
      fireHeartbeat: async () => {
        tick?.();
        await flush();
      },
    };
  }

  async function openAndCloseSecondScreen(env: ScreenTokenEnv) {
    // 2画面目=同じ保存場所を指す別のモジュールインスタンス(別の文書)。
    vi.resetModules();
    const second = await import("../screen-token-client");
    second.setScreenTokenEnvForTest(env);
    const secondToken = await second.ensureUniqueScreenToken();
    const stopSecond = second.answerScreenTokenProbes();
    // 2画面目を閉じる。
    stopSecond();
    return secondToken;
  }

  it("2画面目は別の合言葉になり、1画面目の合言葉は変わらない(保存場所も1画面目の値に戻る)", async () => {
    const h = await openFirstScreenAndAcquire();
    const secondToken = await openAndCloseSecondScreen(h.env);

    expect(secondToken).not.toBe(h.firstToken);
    expect(firstScreen.getScreenToken()).toBe(h.firstToken);
    expect(h.sentToken()).toBe(h.firstToken);
    // 再読み込みしても自分の鍵を引き継げるよう、保存場所は1画面目の値に戻っている。
    expect(h.storage.get("edit-screen-token")).toBe(h.firstToken);
    h.stopFirst();
  });

  it("2画面目を開いて閉じたあとも、1画面目の合図が通り鍵が残る(保存できる)", async () => {
    const h = await openFirstScreenAndAcquire();
    await openAndCloseSecondScreen(h.env);

    await h.fireHeartbeat();
    expect(h.state().kind).toBe("mine");
    // 保存の入口が送る合言葉は、サーバーの鍵の持ち主と同じ(=同じ画面からの保存として通る)。
    expect(h.server.current()?.token).toBe(h.sentToken());
    h.stopFirst();
  });

  it("2画面目を開いて閉じたあと、キャンセル(release)で自分の鍵が外れる", async () => {
    const h = await openFirstScreenAndAcquire();
    await openAndCloseSecondScreen(h.env);

    await h.controller.release();
    expect(h.state().kind).toBe("idle");
    expect(h.server.current()).toBeNull();
    h.stopFirst();
  });
});
