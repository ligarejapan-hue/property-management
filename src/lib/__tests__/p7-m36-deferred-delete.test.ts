import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { announceRestored, deferDelete, isNotFoundError, isPendingDelete, subscribePendingDeletes, type DeferredDeleteHandlers } from "../ui/deferred-delete";

// 画面の動きの改善 M36(2026-12-24): 消したあと5秒は、その場で取り消せる。

const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(opts: { shown?: boolean; fail?: unknown; sameUser?: () => boolean; key?: string; origin?: unknown } = {}) {
  let handlers: DeferredDeleteHandlers | null = null;
  let pageHide: (() => void) | null = null;
  const detach = vi.fn();
  const run = vi.fn(async (o: { keepalive: boolean }) => {
    void o;
    if (opts.fail !== undefined) throw opts.fail;
  });
  const onUndo = vi.fn();
  const onDone = vi.fn();
  const onFailed = vi.fn();
  const d = deferDelete({
    run,
    show: (h) => {
      handlers = h;
      return opts.shown ?? true;
    },
    onUndo,
    onDone,
    onFailed,
    onPageHide: (fn) => {
      pageHide = fn;
      return detach;
    },
    stillSameUser: opts.sameUser ?? (() => true),
    key: opts.key,
    origin: opts.origin,
  });
  return { d, run, onUndo, onDone, onFailed, detach, h: () => handlers!, hide: () => pageHide!() };
}

type Signal = "undo" | "close" | "abandon" | "pagehide";
const fire = (s: ReturnType<typeof setup>, sig: Signal) => {
  if (sig === "undo") s.h().onUndo();
  if (sig === "close") s.h().onClose("closed");
  if (sig === "abandon") s.h().onClose("abandoned");
  if (sig === "pagehide") s.hide();
};

describe("消したあと5秒は取り消せる(deferDelete)", () => {
  it("押しただけでは消さない(小窓が閉じるまで待つ)", () => {
    const s = setup();
    expect(s.run).not.toHaveBeenCalled();
    expect(s.d.state()).toBe("pending");
  });
  it("小窓が閉じたら(5秒・×・押し出し)1回だけ消す", async () => {
    const s = setup();
    fire(s, "close");
    await flush();
    expect(s.run).toHaveBeenCalledTimes(1);
    expect(s.run).toHaveBeenCalledWith({ keepalive: false });
    expect(s.onDone).toHaveBeenCalledTimes(1);
    expect(s.detach).toHaveBeenCalled();
  });
  it("元に戻すを押したら消さない・画面に戻す", async () => {
    const s = setup();
    fire(s, "undo");
    await flush();
    expect(s.run).not.toHaveBeenCalled();
    expect(s.onUndo).toHaveBeenCalledTimes(1);
  });
  it("タブを閉じるときは keepalive つきでその場で消す", () => {
    const s = setup();
    fire(s, "pagehide");
    expect(s.run).toHaveBeenCalledWith({ keepalive: true });
  });
  it("このタブで別の人がログインしたら消さない(前の人の操作を次の人で送らない)", () => {
    const s = setup();
    fire(s, "abandon");
    expect(s.run).not.toHaveBeenCalled();
  });
  it("小窓を出せなかった画面では、すぐ消す(今までと同じ)", () => {
    const s = setup({ shown: false });
    expect(s.run).toHaveBeenCalledTimes(1);
  });
  it("ほかの人が先に消していた(見つからない)=消えたものとして扱う・ほかの失敗は戻して知らせる", async () => {
    const nf = setup({ fail: Object.assign(new Error("x"), { status: 404 }) });
    fire(nf, "close");
    await flush();
    expect(nf.onDone).toHaveBeenCalled();
    expect(nf.onFailed).not.toHaveBeenCalled();
    const ng = setup({ fail: Object.assign(new Error("x"), { status: 500 }) });
    fire(ng, "close");
    await flush();
    expect(ng.onFailed).toHaveBeenCalledTimes(1);
    expect(ng.onDone).not.toHaveBeenCalled();
    expect(isNotFoundError({ status: 404 })).toBe(true);
    expect(isNotFoundError(new Error("x"))).toBe(false);
  });

  it("消す直前に別の人に替わっていたら送らない(閉じた・タブを閉じた、のどちらでも)", async () => {
    for (const sig of ["close", "pagehide"] as const) {
      let same = true;
      const s = setup({ sameUser: () => same });
      same = false;
      fire(s, sig);
      await flush();
      expect(s.run).not.toHaveBeenCalled();
      expect(s.d.state()).toBe("undone");
    }
    // 小窓を出せず、すぐ消す道でも同じ
    const n = setup({ shown: false, sameUser: () => false });
    expect(n.run).not.toHaveBeenCalled();
  });

  it("印は画面の外で持つ: 待っている間・消えたあとは読み直しから外す。戻した・消せなかったら外して今の画面に知らせる(@codex #902 P2)", async () => {
    const seen: Array<[string, string, unknown]> = [];
    const off = subscribePendingDeletes((k, o, origin) => seen.push([k, o, origin]));
    const A = {};
    const u = setup({ key: "photo:u", origin: A });
    expect(isPendingDelete("photo:u")).toBe(true);
    fire(u, "undo");
    expect(isPendingDelete("photo:u")).toBe(false);
    const d = setup({ key: "photo:d", origin: A });
    fire(d, "close");
    await flush();
    expect(isPendingDelete("photo:d")).toBe(true);
    const f = setup({ key: "photo:f", origin: A, fail: Object.assign(new Error("x"), { status: 500 }) });
    fire(f, "close");
    await flush();
    expect(isPendingDelete("photo:f")).toBe(false);
    expect(seen).toEqual([
      ["photo:u", "undone", A],
      ["photo:d", "done", A],
      ["photo:f", "failed", A],
    ]);
    off();
  });

  it("すでに消えた物を戻したことも、今の画面に知らせられる(添付)", () => {
    const seen: string[] = [];
    const off = subscribePendingDeletes((k, o) => seen.push(`${k} ${o}`));
    announceRestored("attachment:x", {});
    expect(seen).toEqual(["attachment:x undone"]);
    off();
  });

  // 合図の順番を総当たり: 最初の合図で決まり、あとの合図では何も変わらない。
  const SIGNALS: Signal[] = ["undo", "close", "abandon", "pagehide"];
  const perms = (xs: Signal[]): Signal[][] =>
    xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
  for (const order of perms(SIGNALS)) {
    it(`順番 ${order.join("→")}: 最初の合図だけが効く`, async () => {
      const s = setup();
      for (const sig of order) fire(s, sig);
      await flush();
      const first = order[0];
      const deletes = first === "close" || first === "pagehide";
      expect(s.run).toHaveBeenCalledTimes(deletes ? 1 : 0);
      expect(s.onUndo).toHaveBeenCalledTimes(deletes ? 0 : 1);
      if (first === "pagehide") expect(s.run).toHaveBeenCalledWith({ keepalive: true });
    });
  }
});

describe("小窓の仕組み(notice-provider)", () => {
  const src = code("src/components/notifications/notice-provider.tsx");
  it("閉じるとき(時間切れ・×)に知らせる・元に戻すでは知らせない", () => {
    expect(src).toMatch(/const dismissToast = useCallback\(\(id: string\) => \{\s*clearToastTimer\(id\);\s*finishToastClose\(id, "closed"\);/);
    expect(src).toMatch(/const \{ onUndo \} = item\.undo;[\s\S]{0,80}toastClosesRef\.current\.delete\(id\);[\s\S]{0,200}dismissToast\(id\);\s*onUndo\(\);/);
  });
  it("ほかの小窓に押し出されたときも知らせる(消すものは消す)", () => {
    expect(src).toMatch(/if \(!next\.includes\(t\)\) \{\s*clearToastTimer\(t\.id\);\s*finishToastClose\(t\.id, "closed"\);/);
  });
  it("別の人がログインした合図では、待っている分を abandoned で知らせる(送らない)", () => {
    expect(src).toMatch(/const markSwitched = \(\) => \{\s*switchedRef\.current = true;\s*abandonToastCloses\(\);/);
    expect(src).toMatch(/switchedRef\.current = true;\s*abandonToastCloses\(\);\s*commitToasts\(\[\]\);/);
    expect(src).toContain('for (const fn of fns) fn("abandoned");');
    // 仕組みごと外れる(ログアウトなど)ときも送らない
    expect(src).toMatch(/timers\.clear\(\);\s*\/\/[^\n]*\n\s*abandonToastCloses\(\);/);
  });
  it("出せたかを返す(仕組みの外・前の人のタブでは false=呼び出し側はすぐ消す)", () => {
    expect(src).toContain("toast: () => false,");
    expect(src).toMatch(/if \(switchedRef\.current\) return false;/);
    expect(src).toMatch(/startToastTimer\(item\);\s*return true;/);
  });
});

describe("画面のつなぎ", () => {
  it("写真・次回対応は5秒待ってから消す(押したときは隠すだけ・読み直しても出さない)", () => {
    for (const [file, call] of [
      ["src/components/properties/photo-tab.tsx", "deletePhoto(propertyId, id, { keepalive })"],
      ["src/components/properties/next-action-tab.tsx", "deleteNextAction(propertyId, actionId, { keepalive })"],
    ] as const) {
      const s = code(file);
      expect(s).toContain(`run: ({ keepalive }) => ${call}`);
      expect(s).toMatch(/isPendingDelete\(`(photo|next_action):\$\{(p|a)\.id\}`\)/);
      // 前の画面で押したものが戻った・消せなかったら読み直す(タブを移って戻ったとき)
      expect(s).toMatch(/subscribePendingDeletes\(\(key, outcome, origin\) => \{\s*if \(origin === originRef\.current \|\| !key\.startsWith\("(photo|next_action):"\) \|\| outcome === "done"\) return;/);
      expect(s).toContain("origin: originRef.current,");
      expect(s).toContain('undo: { label: "元に戻す", onUndo }, onClose');
      expect(s).not.toMatch(/await delete(Photo|NextAction)\(/);
    }
  });
  it("小窓の文に名前・住所・ファイル名を入れない(決まった文だけ)", () => {
    expect(code("src/components/properties/photo-tab.tsx")).toContain('title: "写真を消しました"');
    expect(code("src/components/properties/next-action-tab.tsx")).toContain('title: "次回対応を消しました"');
    expect(code("src/components/properties/attachment-tab.tsx")).toContain('title: "ゴミ箱に移しました"');
  });
  it("添付は消したあと、今の戻す窓口で元に戻す", () => {
    const a = code("src/components/properties/attachment-tab.tsx");
    expect(a).toContain('undo: { label: "元に戻す", onUndo: () => void undoDelete(id, wasRegistry) }');
    expect(a).toMatch(/await restoreAttachment\(propertyId, id\);[\s\S]{0,80}announceRestored\(`attachment:\$\{id\}`, originRef\.current\);\s*await fetchAttachmentsData\(\{ silent: true \}\);/);
    // タブを移って戻ったあとに押されても、今の画面が読み直す(@codex #902 P2)
    expect(a).toMatch(/subscribePendingDeletes\(\(key, outcome, origin\) => \{\s*if \(origin === originRef\.current \|\| !key\.startsWith\("attachment:"\) \|\| outcome !== "undone"\) return;\s*void fetchAttachmentsData\(\{ silent: true \}\);/);
    const api = code("src/lib/api-client.ts");
    expect(api).toContain("/api/properties/${propertyId}/attachments/${attachmentId}/restore`, {\n    method: \"POST\",");
  });
  it("タブを閉じるときの消す通信は keepalive", () => {
    const api = code("src/lib/api-client.ts");
    expect(api.match(/\.\.\.\(opts\.keepalive \? \{ keepalive: true \} : \{\}\),/g)?.length).toBe(2);
  });
});
