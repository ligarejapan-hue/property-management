/**
 * 写真を1枚ずつ順番に読む列(2026-12-03 発注者「一斉に読み込むので表示に時間がかかる」)。
 * 時計と並び順を渡して、順番・時間切れ・画面の外・列から外す・すぐ読む、を確かめる。
 */
import { describe, it, expect } from "vitest";
import { createImageLoadQueue, IMAGE_LOAD_CONCURRENCY, IMAGE_LOAD_TIMEOUT_MS, type ImageLoadTicket } from "../image-load-queue";

function setup(opts: { concurrency?: number } = {}) {
  let now = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const started: number[] = [];
  const q = createImageLoadQueue<number>({
    concurrency: opts.concurrency,
    compare: (a, b) => a - b,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimer: (h) => {
      const i = timers.findIndex((t) => t.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const add = (order: number, visible = true, opts2?: { retry?: boolean }): ImageLoadTicket => {
    const t = q.register(order, () => started.push(order), opts2);
    if (visible) t.setVisible(true);
    return t;
  };
  const advance = (ms: number) => {
    now += ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      due.fn();
    }
  };
  return { q, add, started, advance };
}

describe("写真を読む列(createImageLoadQueue)", () => {
  it("既定は同時に1枚・15秒で次へ", () => {
    expect(IMAGE_LOAD_CONCURRENCY).toBe(1);
    expect(IMAGE_LOAD_TIMEOUT_MS).toBe(15_000);
  });

  it("★並び順(上から)に1枚ずつ読む。前の1枚が読み終わったら次へ", () => {
    const { add, started } = setup();
    // 登録の順番がばらばらでも、並び順で読む
    const t3 = add(3);
    const t1 = add(1);
    const t2 = add(2);
    expect(started).toEqual([3]); // 最初に登録された1枚はすぐ始まる(その時点で列にいたのは3だけ)
    t3.finish();
    expect(started).toEqual([3, 1]);
    t1.finish();
    expect(started).toEqual([3, 1, 2]);
    t2.finish();
    expect(started).toEqual([3, 1, 2]);
  });

  it("★まとめて列に入ったときは、いちばん上の写真から読む", () => {
    const { add, started } = setup();
    const ts = [5, 2, 9, 1].map((o) => add(o, false));
    for (const t of ts) t.setVisible(true);
    // 最初に見えた5がすぐ始まり、そのあとは並び順
    expect(started).toEqual([5]);
    ts[0].finish();
    expect(started).toEqual([5, 1]);
    ts[3].finish();
    expect(started).toEqual([5, 1, 2]);
    ts[1].finish();
    expect(started).toEqual([5, 1, 2, 9]);
  });

  it("★失敗(error)しても後ろは止まらない(finish で次へ)", () => {
    const { add, started } = setup();
    const a = add(1);
    add(2);
    a.finish(); // onError でも finish を呼ぶ
    expect(started).toEqual([1, 2]);
  });

  it("★1枚が15秒止まったら次へ進む。止まった写真があとで届いても、二重には進まない", () => {
    const { q, add, started, advance } = setup();
    const a = add(1);
    const b = add(2);
    add(3);
    advance(IMAGE_LOAD_TIMEOUT_MS - 1);
    expect(started).toEqual([1]);
    advance(1);
    expect(started).toEqual([1, 2]);
    a.finish(); // 遅れて届いた
    expect(started).toEqual([1, 2]);
    expect(q.stats().active).toBe(1);
    b.finish();
    expect(started).toEqual([1, 2, 3]);
  });

  it("★画面の外の写真は後回し。画面に近づいてから順番に入る", () => {
    const { add, started } = setup();
    const top = add(1);
    const far = add(2, false); // 画面の外
    const near = add(3);
    top.finish();
    expect(started).toEqual([1, 3]); // 2 は飛ばす
    far.setVisible(true);
    expect(started).toEqual([1, 3]); // 読み込み中の3が終わるまで待つ
    near.finish();
    expect(started).toEqual([1, 3, 2]);
  });

  it("画面から外れた待ちの写真は、また近づくまで読まない", () => {
    const { add, started } = setup();
    const a = add(1);
    const b = add(2);
    b.setVisible(false);
    a.finish();
    expect(started).toEqual([1]);
    b.setVisible(true);
    expect(started).toEqual([1, 2]);
  });

  it("★部品が消えたら列から外れる(待ちなら読まない・読み込み中なら次へ譲る)", () => {
    const { q, add, started } = setup();
    const a = add(1);
    const b = add(2);
    add(3);
    b.remove(); // 待ちのまま消えた
    a.remove(); // 読み込み中に消えた → 次へ
    expect(started).toEqual([1, 3]);
    expect(q.stats()).toEqual({ active: 1, waiting: 0 });
    b.setVisible(true); // 消えたあとに呼ばれても何もしない
    expect(started).toEqual([1, 3]);
  });

  it("★拡大表示(startNow)は順番待ちを飛ばしてすぐ読み、列の枠は使わない", () => {
    const { q, add, started } = setup();
    add(1); // 読み込み中
    add(2);
    const big = add(99, false);
    big.startNow();
    expect(started).toEqual([1, 99]);
    expect(q.stats().active).toBe(1);
    big.finish(); // すぐ読んだ分が終わっても、列は進めない(枠を使っていないので)
    expect(started).toEqual([1, 99]);
  });

  it("再読み込みは、まだ読んでいない写真より後ろに回る", () => {
    const { add, started } = setup();
    const a = add(5);
    const retry = add(1, true, { retry: true });
    add(2);
    a.finish();
    expect(started).toEqual([5, 2]);
    void retry;
  });

  it("同時に読む枚数は定数で変えられる", () => {
    const { add, started } = setup({ concurrency: 2 });
    add(1);
    add(2);
    add(3);
    expect(started).toEqual([1, 2]);
  });
});
