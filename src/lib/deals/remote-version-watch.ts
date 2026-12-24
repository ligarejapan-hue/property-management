/**
 * 画面の動きの改善 P7(M63): 取引をほかで更新したら知らせる(知らせるだけ・鍵ではない)。
 *
 * 取引の詳しい画面を開いている間、決まった間隔で「取引の版の番号+当事者それぞれの版の番号」(=しるし)だけを確かめ、
 * 画面が持っているしるしと違っていたら「ほかで更新されました」を出す。保存の守り(版の番号の 409)は今のまま。
 * ⚠当事者の追加・変更・削除は取引の版の番号を上げないので、当事者の版もしるしに入れる(@codex #907 P2)。
 *
 * ⚠自分の保存では出さない: 保存が終わってから画面が読み直すまでの短い間は、サーバーの番号のほうが新しい。
 *   新しい番号を見つけたら少し待ってから確かめ直し、それでも画面の番号より新しいときだけ出す。
 * ⚠タブが裏にある間は確かめない(戻ったらすぐ1回確かめる)。
 * ⚠失敗(通信など)は黙って次の回にまた試す。
 */

export const DEAL_VERSION_POLL_MS = 30_000;
/** 新しい番号を見つけてから確かめ直すまで(自分の保存の読み直しが終わるのを待つ)。 */
export const DEAL_VERSION_CONFIRM_MS = 3_000;

/** 純関数: 取引の版の番号と当事者それぞれの版から、しるしを作る(並びに左右されない)。 */
export function dealRevision(version: number, parties: readonly { id: string; version: number }[]): string {
  return [String(version), ...parties.map((p) => `${p.id}:${p.version}`).sort()].join("|");
}

export interface DealVersionWatchDeps {
  fetchVersion: () => Promise<string>;
  /** 画面が今持っているしるし。 */
  localVersion: () => string;
  /** 知らせを出す・消す。同じ値では呼ばない。 */
  onStaleChange: (stale: boolean) => void;
  isHidden?: () => boolean;
  intervalMs?: number;
  confirmMs?: number;
}

/** 純関数: サーバーのしるしが画面のしるしと違うか。 */
export function isRemoteNewer(remote: string, local: string): boolean {
  return remote !== "" && remote !== local;
}

export function createDealVersionWatch(deps: DealVersionWatchDeps) {
  const intervalMs = deps.intervalMs ?? DEAL_VERSION_POLL_MS;
  const confirmMs = deps.confirmMs ?? DEAL_VERSION_CONFIRM_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = true;
  let stale = false;
  let busy = false;

  const setStale = (v: boolean) => {
    if (v === stale) return;
    stale = v;
    deps.onStaleChange(v);
  };
  const schedule = (ms: number, fn: () => void) => {
    if (timer) clearTimeout(timer);
    timer = stopped ? null : setTimeout(fn, ms);
  };
  const read = async (): Promise<string | null> => {
    try {
      const v = await deps.fetchVersion();
      return stopped ? null : v;
    } catch {
      return null;
    }
  };

  const confirm = async () => {
    if (stopped) return;
    const v = await read();
    if (v !== null) setStale(isRemoteNewer(v, deps.localVersion()));
    schedule(intervalMs, tick);
  };

  async function tick() {
    if (stopped || busy) return;
    if (deps.isHidden?.()) {
      schedule(intervalMs, tick);
      return;
    }
    busy = true;
    const v = await read();
    busy = false;
    if (stopped) return;
    if (v === null) {
      schedule(intervalMs, tick);
      return;
    }
    if (isRemoteNewer(v, deps.localVersion())) {
      // すでに出しているならそのまま。まだなら少し待って確かめ直す(自分の保存の読み直しかもしれない)。
      schedule(stale ? intervalMs : confirmMs, stale ? tick : confirm);
    } else {
      setStale(false);
      schedule(intervalMs, tick);
    }
  }

  return {
    start(): void {
      if (!stopped) return;
      stopped = false;
      schedule(intervalMs, tick);
    },
    stop(): void {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    /** 画面が読み直した(=その時点のサーバーの値になった): 知らせを消す。まだ違えば次の回にまた出す。 */
    localChanged(): void {
      setStale(false);
    },
    /** タブが表に戻った: すぐ1回確かめる。 */
    checkNow(): void {
      if (stopped) return;
      schedule(0, tick);
    },
    isStale: () => stale,
  };
}
