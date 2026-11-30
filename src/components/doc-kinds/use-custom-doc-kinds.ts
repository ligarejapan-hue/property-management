"use client";

/**
 * 人が作った添付ファイルの種類を画面で使うための共通の入れ物(2026-11-30)。
 * 添付タブ・受け取り箱・PDF を分ける画面が同じ一覧を1回だけ読み、作ったら全部の一覧に出す。
 */
import { useEffect, useSyncExternalStore } from "react";
import { fetchCustomDocKinds, type CustomDocKindData } from "@/lib/api-client";

export interface CustomDocKindsState {
  kinds: CustomDocKindData[];
  canCreate: boolean;
  canManage: boolean;
  loaded: boolean;
}

const EMPTY: CustomDocKindsState = { kinds: [], canCreate: false, canManage: false, loaded: false };

let state: CustomDocKindsState = EMPTY;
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
      emit();
    })
    .catch(() => {
      state = { ...state, loaded: true };
      emit();
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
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
    if (!state.loaded) void reloadCustomDocKinds();
  }, []);
  return snap;
}

/** テストのために入れ物を空に戻す。 */
export function resetCustomDocKindsForTest() {
  state = EMPTY;
  inflight = null;
  emit();
}
