/**
 * 同時に作る ZIP の数の上限(サーバーの負荷を抑える)。プロセス内の数(本番は1プロセス運用)。
 */
export interface SlotPool {
  /** 1つ使ってよければ、終わったときに呼ぶ関数を返す(2回呼んでも1つだけ戻す)。いっぱいなら null。 */
  acquire(): (() => void) | null;
  inUse(): number;
  reset(): void;
}

export function createSlotPool(max: number): SlotPool {
  let used = 0;
  return {
    acquire() {
      if (used >= max) return null;
      used += 1;
      let done = false;
      return () => {
        if (done) return;
        done = true;
        used -= 1;
      };
    },
    inUse: () => used,
    reset() {
      used = 0;
    },
  };
}

/** 流れが終わった・途中で切れた・失敗したときに、使った枠を戻す。 */
export function withRelease(stream: ReadableStream<Uint8Array>, release: () => void): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          release();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        release();
        controller.error(err);
      }
    },
    async cancel(reason) {
      release();
      await reader.cancel(reason);
    },
  });
}

/** 社外の相手の ZIP(サーバー全体で同時に2つまで)。 */
export const publicZipSlots = createSlotPool(2);
/** 社内のまとめてダウンロード(同時に3つまで)。 */
export const internalZipSlots = createSlotPool(3);
