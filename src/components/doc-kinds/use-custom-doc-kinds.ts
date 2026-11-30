"use client";

/**
 * 人が作った添付ファイルの種類を画面で使うための共通の入れ物(2026-11-30)。
 * 添付タブ・受け取り箱・PDF を分ける画面が同じ一覧を共有し、作ったら全部の一覧に出す。
 *
 * ⚠一度読んだら終わりにしない(@codex P2): ほかの人が作った・直した・使わないにした種類が古いまま残り、
 *   使わない種類を選んで保存すると断られる。画面を開くとき・ブラウザに戻ってきたときに、
 *   前に読んでから STALE_MS 過ぎていれば読み直す。読めなかったときも次の機会に読み直す。
 */
import { useEffect, useSyncExternalStore } from "react";
import { fetchCustomDocKinds, type CustomDocKindData } from "@/lib/api-client";

export interface CustomDocKindsState {
  kinds: CustomDocKindData[];
  canCreate: boolean;
  canManage: boolean;
  loaded: boolean;
}

/** これより古ければ読み直す。 */
export const STALE_MS = 30_000;

const EMPTY: CustomDocKindsState = { kinds: [], canCreate: false, canManage: false, loaded: false };

let state: CustomDocKindsState = EMPTY;
/** 最後に読めた時刻(読めなかった・まだ読んでいない=0)。 */
let fetchedAt = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

/** 読み直す(作った・直したあと)。失敗しても今の一覧のまま(選ぶ一覧は決まった種類だけで使える)。 */
export function reloadCustomDocKinds(): Promise<void> {
  if (inflight) return inflight;
  inflight = fetchCustomDocKinds()
    .then((r) => {
      state = { kinds: r.kinds, canCreate: r.canCreate, canManage: r.canManage, loaded: true };
      fetchedAt = Date.now();
      emit();
    })
    .catch(() => {
      // 読めなかった=次に開いたとき・戻ってきたときにもう一度読む。
      fetchedAt = 0;
      state = { ...state, loaded: true };
      emit();
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 古ければ(または読めていなければ)読み直す。 */
export function revalidateCustomDocKinds(now = Date.now()): Promise<void> | null {
  if (fetchedAt !== 0 && now - fetchedAt < STALE_MS) return null;
  return reloadCustomDocKinds();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useCustomDocKinds(): CustomDocKindsState {
  const snap = useSyncExternalStore(subscribe, () => state, () => EMPTY);
  useEffect(() => {
    void revalidateCustomDocKinds();
    const onFocus = () => {
      if (document.visibilityState === "visible") void revalidateCustomDocKinds();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, []);
  return snap;
}

/** テストのために入れ物を空に戻す。 */
export function resetCustomDocKindsForTest() {
  state = EMPTY;
  fetchedAt = 0;
  inflight = null;
  emit();
}
