/**
 * 写真を1枚ずつ順番に読み込むための順番待ちの列(2026-12-03 発注者「一斉に読み込むので表示に時間がかかる」)。
 *
 * - 画面に近い写真(visible)だけを、並び順(compare)の早いものから、同時に concurrency 枚まで読み始める。
 * - 読み終わり・失敗(finish)・時間切れ(timeoutMs)のどれかで次へ進む。時間切れの写真は列の枠を空けるだけで、
 *   読み込み自体は止めない(あとで届けば表示される)。
 * - 部品が消えたら remove で列から外す(読み込み中なら枠を空ける)。
 * - 拡大表示などは startNow で列を飛ばしてすぐ読む(列の枠は使わない)。
 * - 再読み込み(register の retry)は、まだ一度も読んでいない写真より後ろに回す。
 *
 * React にも DOM にも依存しない(テストは時計と並び順の比べ方を渡して動かす)。
 */

/** 同時に読み込む枚数。 */
export const IMAGE_LOAD_CONCURRENCY = 1;
/** 1枚がこれより長く止まったら、次の写真へ進む。 */
export const IMAGE_LOAD_TIMEOUT_MS = 15_000;

export interface ImageLoadTicket {
  /** 画面に近いか。近くなったら列の対象になる(読み始めたあとは関係ない)。 */
  setVisible(visible: boolean): void;
  /** 読み終わった・失敗した。 */
  finish(): void;
  /** 列から外す(部品が消えた・写真が変わった)。 */
  remove(): void;
  /** 列を飛ばしてすぐ読む(拡大表示)。 */
  startNow(): void;
}

export interface ImageLoadQueue<K> {
  register(key: K, start: () => void, opts?: { retry?: boolean }): ImageLoadTicket;
  /** テスト・点検用: 読み込み中(枠を使っている)の数と、待っている数。 */
  stats(): { active: number; waiting: number };
}

export interface ImageLoadQueueOptions<K> {
  concurrency?: number;
  timeoutMs?: number;
  /** 並び順(負なら a が先)。無ければ登録順。 */
  compare?: (a: K, b: K) => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

type State = "waiting" | "active" | "released" | "done" | "removed";

interface Entry<K> {
  key: K;
  seq: number;
  retry: boolean;
  visible: boolean;
  state: State;
  start: () => void;
  timer: unknown;
}

export function createImageLoadQueue<K>(options: ImageLoadQueueOptions<K> = {}): ImageLoadQueue<K> {
  const concurrency = Math.max(1, options.concurrency ?? IMAGE_LOAD_CONCURRENCY);
  const timeoutMs = options.timeoutMs ?? IMAGE_LOAD_TIMEOUT_MS;
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const entries = new Set<Entry<K>>();
  let seq = 0;

  const order = (a: Entry<K>, b: Entry<K>): number => {
    if (a.retry !== b.retry) return a.retry ? 1 : -1;
    if (a.retry) return a.seq - b.seq;
    if (options.compare) {
      const c = options.compare(a.key, b.key);
      if (c !== 0) return c;
    }
    return a.seq - b.seq;
  };

  const activeCount = () => {
    let n = 0;
    for (const e of entries) if (e.state === "active") n++;
    return n;
  };

  const stopTimer = (e: Entry<K>) => {
    if (e.timer !== undefined) clearTimer(e.timer);
    e.timer = undefined;
  };

  const pump = () => {
    while (activeCount() < concurrency) {
      let next: Entry<K> | null = null;
      for (const e of entries) {
        if (e.state !== "waiting" || !e.visible) continue;
        if (!next || order(e, next) < 0) next = e;
      }
      if (!next) return;
      const e = next;
      e.state = "active";
      e.timer = setTimer(() => {
        e.timer = undefined;
        if (e.state !== "active") return;
        e.state = "released"; // 読み込みは続けるが、枠は次へ譲る
        pump();
      }, timeoutMs);
      e.start();
    }
  };

  return {
    register(key, start, opts) {
      const e: Entry<K> = { key, seq: seq++, retry: Boolean(opts?.retry), visible: false, state: "waiting", start, timer: undefined };
      entries.add(e);
      return {
        setVisible(visible) {
          if (e.state === "removed") return;
          e.visible = visible;
          if (visible && e.state === "waiting") pump();
        },
        finish() {
          if (e.state === "removed" || e.state === "done") return;
          const wasActive = e.state === "active";
          stopTimer(e);
          e.state = "done";
          entries.delete(e);
          if (wasActive) pump();
        },
        remove() {
          if (e.state === "removed") return;
          const wasActive = e.state === "active";
          stopTimer(e);
          e.state = "removed";
          entries.delete(e);
          if (wasActive) pump();
        },
        startNow() {
          if (e.state !== "waiting") return;
          e.state = "released"; // 列の枠を使わずに読む
          e.start();
        },
      };
    },
    stats() {
      let waiting = 0;
      for (const e of entries) if (e.state === "waiting") waiting++;
      return { active: activeCount(), waiting };
    },
  };
}

/** 画面の上での並び(a が b より前なら負)。 */
export function compareDocumentOrder(a: Node, b: Node): number {
  if (a === b) return 0;
  const pos = a.compareDocumentPosition(b);
  if (pos & 4 /* Node.DOCUMENT_POSITION_FOLLOWING */) return -1;
  if (pos & 2 /* Node.DOCUMENT_POSITION_PRECEDING */) return 1;
  return 0;
}

let shared: ImageLoadQueue<Element> | null = null;
/** 画面全体で1つの列(ブラウザだけで使う)。 */
export function sharedImageLoadQueue(): ImageLoadQueue<Element> {
  if (!shared) shared = createImageLoadQueue<Element>({ compare: compareDocumentOrder });
  return shared;
}
