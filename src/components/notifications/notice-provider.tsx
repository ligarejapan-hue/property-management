"use client";

/**
 * 通知の土台(通知 段階1・設計書 §4)。ログイン後の画面全体を包む。
 *
 * - `notify()` 1つで「ベルに残す」「別の画面を見ているとき OS の通知を出す」「右下のポップアップ」
 *   を出し分ける。何を出すかの判断は呼び出し側(編集ロック・自動ログオフ)。
 * - Service Worker を登録し、「切り替えの世代」を受け取っておく。世代が変わった
 *   (共用 PC で別の人がログインした)と知らされたタブは、以後 OS の通知を出さない。
 * - Provider の外(テストの静的描画など)では何もしない既定値を返す。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ToastStack, type ToastHoldReason, type ToastIcon, type ToastItem, type ToastTone, type ToastUndo } from "@/components/ui/toast-stack";
import { toastLifeMs, updateToastHold } from "@/lib/ui/toast-life";
import { MOTION_MS, prefersReducedMotion } from "@/lib/ui/motion";
import type { ToastCloseReason } from "@/lib/ui/deferred-delete";
import {
  NOTICE_SWITCH_KEY,
  addNotice,
  readSwitchMark,
  loadNotices,
  markAllNoticesRead,
  markNoticeRead,
  readNoticeSnapshot,
  saveNotices,
  serverNoticeSnapshot,
  subscribeNotices,
  withNoticeLock,
  type Notice,
  type NoticeKind,
} from "@/lib/notifications/notice-store";
import {
  closeOsNotification,
  fetchSwGeneration,
  notificationSupport,
  extendPushDevice,
  registerNotificationWorker,
  requestNotificationPermission,
  setupPushDevice,
  showOsNotification,
  type DeviceScope,
  type NotificationSupport,
} from "@/lib/notifications/sw-client";

/**
 * 画面を閉じていても届く通知(段階4a)の状態。
 * on = この端末を登録済み / not_configured = サーバーの準備がまだ(VAPID 未設定) /
 * reload_required = 古い Service Worker が動いている(再読み込みが要る) / failed・unsupported = 使えない。
 */
export type PushState =
  | { status: "on"; deviceScope: DeviceScope }
  | { status: "off" | "not_configured" | "reload_required" | "failed" | "unsupported" | "working" };

export interface NotifyInput {
  kind: NoticeKind;
  /** 同じ知らせを重ねないための印(UUID 以外の ID・PII を入れない)。 */
  tag: string;
  title: string;
  body: string;
  context?: string;
  url?: string;
  /** ベルに残す(既定 true)。 */
  bell?: boolean;
  /** タブが見えていないときだけ OS の通知を出す(既定 false)。 */
  osWhenHidden?: boolean;
}

export interface ToastInput {
  tone: ToastTone;
  icon: ToastIcon;
  title: string;
  body?: string;
  /** 押すと該当の画面へ(段階2の「開く」)。 */
  action?: ReactNode;
  /**
   * 「取り消す」(画面の動きの改善 P1a・M02)。戻す窓口がある操作だけに付ける
   * (書類の発行・謄本の取得・メールの送信など、戻せない操作には付けない)。
   * ⚠title・body に所有者名・住所などを入れない。
   */
  undo?: ToastUndo;
  /**
   * 小窓が「元に戻す」以外で閉じたとき1回だけ呼ぶ(M36 消したあと5秒は取り消せる)。
   * closed=時間切れ・×・ほかの小窓に押し出された / abandoned=このタブで別の人がログインした。
   */
  onClose?: (reason: ToastCloseReason) => void;
}

interface NoticeContextValue {
  notify: (input: NotifyInput) => void;
  /** 出せたら true(前の人のタブ・仕組みの外では false)。 */
  toast: (input: ToastInput) => boolean;
  /** 取り下げた知らせ(同じ tag)の OS の通知を閉じる。ベルの記録は残す。 */
  withdraw: (tag: string) => void;
  notices: Notice[];
  markAllRead: () => void;
  /** 押した1件だけを既読にする(M44)。 */
  markRead: (id: string) => void;
  permission: NotificationSupport;
  requestPermission: () => Promise<void>;
  push: PushState;
  /** 「この端末は自分専用」の切り替え(今の利用者が自分で選ぶ)。 */
  setDeviceScope: (scope: DeviceScope) => Promise<void>;
  /** 自動ログオフの延長(5分ごと)に合わせて、shared の端末の期限を延ばす。 */
  extendPush: () => void;
}

const noop = () => {};
const NoticeContext = createContext<NoticeContextValue>({
  notify: noop,
  toast: () => false,
  withdraw: noop,
  notices: [],
  markAllRead: noop,
  markRead: noop,
  permission: "unsupported",
  requestPermission: async () => {},
  push: { status: "off" },
  setDeviceScope: async () => {},
  extendPush: noop,
});

export function useNotices(): NoticeContextValue {
  return useContext(NoticeContext);
}

function toPushState(r: Awaited<ReturnType<typeof setupPushDevice>>): PushState {
  if (r.ok) return { status: "on", deviceScope: r.deviceScope };
  return { status: r.reason === "denied" ? "off" : r.reason };
}

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function NoticeProvider({ children }: { children: ReactNode }) {
  // ベルの中身はその端末の保存領域が正(他のタブの追加もそのまま映る)。
  const notices = useSyncExternalStore(subscribeNotices, readNoticeSnapshot, serverNoticeSnapshot);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // ⚠今の一覧は toastsRef から読む(setState の更新関数の中で副作用を起こすと、開発時に2回走る)。
  const toastsRef = useRef<ToastItem[]>([]);
  // 小窓が閉じたときに呼ぶ(M36)。「元に戻す」を押したときは呼ばない。
  const toastClosesRef = useRef(new Map<string, (reason: ToastCloseReason) => void>());
  const finishToastClose = useCallback((id: string, reason: ToastCloseReason) => {
    const fn = toastClosesRef.current.get(id);
    if (!fn) return;
    toastClosesRef.current.delete(id);
    fn(reason);
  }, []);
  /** このタブで別の人がログインした: 待っている「閉じたら消す」は送らない(abandoned)。ref だけを触る。 */
  const abandonToastCloses = useCallback(() => {
    const fns = [...toastClosesRef.current.values()];
    toastClosesRef.current.clear();
    for (const fn of fns) fn("abandoned");
  }, []);
  // 許可の状態はパネルを開いたときにしか描かない(サーバーとの描画差は出ない)。
  const [permission, setPermission] = useState<NotificationSupport>(() =>
    typeof window === "undefined" ? "unsupported" : notificationSupport(),
  );
  const genRef = useRef<number | null>(null);
  const [push, setPush] = useState<PushState>({ status: "off" });
  // 登録の結果は「最後に始めた操作」のものだけを画面に映す(自動の付け替えが、あとから押した
  // 「自分専用」の結果を上書きしないため)。
  const pushSeqRef = useRef(0);
  const switchedRef = useRef(false);
  /** このタブを開いた時点の後片付けの合図。書き込む直前に読み直して比べる。 */
  const switchMarkRef = useRef<string | null>(null);

  useEffect(() => {
    switchMarkRef.current = readSwitchMark();
    let cancelled = false;
    const onSwMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string } | null;
      // 共用 PC で別の人がログインした=このタブは前の人のもの。以後このタブからは
      // ベル・OS の通知・右下のポップアップのどれも出さない(書き戻さない)。
      if (data?.type === "pm-switched") markSwitched();
    };
    const markSwitched = () => {
      switchedRef.current = true;
      abandonToastCloses();
      toastsRef.current = [];
      setToasts([]);
    };
    // ほかのタブの後片付け(Service Worker の返事が無いときの直接の後片付けを含む)の合図。
    const onStorage = (e: StorageEvent) => {
      if (e.key === NOTICE_SWITCH_KEY) markSwitched();
    };
    window.addEventListener("storage", onStorage);
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("message", onSwMessage);
      void registerNotificationWorker().then(async () => {
        const gen = await fetchSwGeneration();
        if (!cancelled && gen !== null && genRef.current === null) genRef.current = gen;
        // 段階4a: 許可済みの端末は、ログインのたびに今の利用者へ付け替える(前の人の
        // 「自分専用」を引き継がない=範囲は渡さない・設計書 §7.5 の 2)。
        if (!cancelled && genRef.current !== null && notificationSupport() === "granted" && !switchedRef.current) {
          const seq = ++pushSeqRef.current;
          const r = await setupPushDevice({
            gen: genRef.current,
            subscribeIfMissing: true,
            isCancelled: () => cancelled || switchedRef.current || readSwitchMark() !== switchMarkRef.current,
          });
          if (!cancelled && seq === pushSeqRef.current) setPush(toPushState(r));
        }
      });
    }
    return () => {
      cancelled = true;
      window.removeEventListener("storage", onStorage);
      if ("serviceWorker" in navigator) navigator.serviceWorker.removeEventListener("message", onSwMessage);
    };
  }, [abandonToastCloses]);

  // 画面の動きの改善 P1a(M02): 自動で消すトーストのタイマー(id ごと)。
  const toastTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // 止めている理由(マウス・選択)をトーストごとに。両方が離れたときだけ数え直す(@codex #861 P2)。
  const toastHoldsRef = useRef(new Map<string, Set<ToastHoldReason>>());
  const commitToasts = useCallback((next: ToastItem[]) => {
    toastsRef.current = next;
    setToasts(next);
  }, []);
  const clearToastTimer = useCallback((id: string) => {
    const t = toastTimersRef.current.get(id);
    if (t !== undefined) {
      clearTimeout(t);
      toastTimersRef.current.delete(id);
    }
  }, []);
  const removeToast = useCallback((id: string) => {
    toastHoldsRef.current.delete(id);
    commitToasts(toastsRef.current.filter((t) => t.id !== id));
  }, [commitToasts]);
  /** 消える動きを見せてから外す(視差効果を減らす人にはすぐ外す)。 */
  const dismissToast = useCallback((id: string) => {
    clearToastTimer(id);
    finishToastClose(id, "closed");
    if (prefersReducedMotion()) {
      removeToast(id);
      return;
    }
    commitToasts(toastsRef.current.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => removeToast(id), MOTION_MS.toastOut);
  }, [clearToastTimer, commitToasts, finishToastClose, removeToast]);
  const startToastTimer = useCallback((item: Pick<ToastItem, "id" | "tone" | "undo" | "action">) => {
    const life = toastLifeMs(item);
    if (life === null) return;
    clearToastTimer(item.id);
    toastTimersRef.current.set(item.id, setTimeout(() => {
      toastTimersRef.current.delete(item.id);
      dismissToast(item.id);
    }, life));
  }, [clearToastTimer, dismissToast]);
  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      // 仕組みごと外れる(ログアウトなど)=待っている「閉じたら消す」は送らない(M36)。
      abandonToastCloses();
    };
  }, [abandonToastCloses]);

  const toast = useCallback((input: ToastInput) => {
    if (switchedRef.current) return false;
    const { onClose, ...rest } = input;
    const item: ToastItem = { id: newId(), ...rest };
    if (onClose) toastClosesRef.current.set(item.id, onClose);
    const prev = toastsRef.current;
    // 4つまで。押し出したもののタイマーも止める(閉じたときの知らせも出す=消したものは消す)。
    const next = [...prev.filter((t) => !t.leaving).slice(-3), item];
    for (const t of prev) {
      if (!next.includes(t)) {
        clearToastTimer(t.id);
        finishToastClose(t.id, "closed");
      }
    }
    commitToasts(next);
    startToastTimer(item);
    return true;
  }, [clearToastTimer, commitToasts, finishToastClose, startToastTimer]);

  /** マウスを乗せている・中を選んでいる間は消さない。両方が離れたら、また最初から数える。 */
  const holdToast = useCallback((id: string, reason: ToastHoldReason, hold: boolean) => {
    const holds = toastHoldsRef.current.get(id) ?? new Set<ToastHoldReason>();
    toastHoldsRef.current.set(id, holds);
    if (updateToastHold(holds, reason, hold)) {
      clearToastTimer(id);
      return;
    }
    const item = toastsRef.current.find((t) => t.id === id && !t.leaving);
    if (item) startToastTimer(item);
  }, [clearToastTimer, startToastTimer]);

  const undoToast = useCallback((id: string) => {
    const item = toastsRef.current.find((t) => t.id === id && !t.leaving);
    if (!item?.undo) return;
    const { onUndo } = item.undo;
    // 戻したので、閉じたときの知らせ(=消す)は出さない。
    toastClosesRef.current.delete(id);
    // 押したら1回だけ戻す(閉じる前に二度押ししても2回は呼ばない)。
    commitToasts(toastsRef.current.map((t) => (t.id === id ? { ...t, undo: undefined } : t)));
    dismissToast(id);
    onUndo();
  }, [commitToasts, dismissToast]);

  const notify = useCallback((input: NotifyInput) => {
    // 後片付けを知らされたタブ(前の人のまま開いていた)からは何も書かない・出さない。
    if (switchedRef.current) return;
    const now = Date.now();
    // ⚠書き込む直前に後片付けの合図をその場で読み直す。storage イベントはあとから届くため、
    //   ほかのタブの後片付けと重なったときに前の人のお知らせを書き戻さないよう、ここでも止める
    //   (@codex #462 P1)。
    if (readSwitchMark() !== switchMarkRef.current) {
      switchedRef.current = true;
      abandonToastCloses();
      commitToasts([]);
      return;
    }
    if (input.bell !== false) {
      const notice: Notice = {
        id: newId(),
        kind: input.kind,
        tag: input.tag,
        message: input.body,
        context: input.context,
        url: input.url,
        at: now,
        read: false,
        // 書いたときの合図を付ける。読む側は今の合図と違うものを出さないため、この確認と
        // 書き込みの間にほかのタブが後片付けをしても、前の人のお知らせは見えない(@codex #462 P1)。
        ...(switchMarkRef.current !== null ? { mark: switchMarkRef.current } : {}),
      };
      // ほかのタブと順番に読み→足す→書く(同時に足したとき片方が消えない・@codex #462)。
      // 順番を待つ間に後片付けがあれば書かない。
      withNoticeLock(() => {
        if (switchedRef.current || readSwitchMark() !== switchMarkRef.current) return;
        saveNotices(addNotice(loadNotices(Date.now()), notice, Date.now()));
      });
    }
    if (input.osWhenHidden && document.visibilityState === "hidden") {
      const gen = genRef.current;
      if (gen !== null) {
        void showOsNotification({ gen, title: input.title, body: input.body, tag: input.tag, url: input.url });
      }
    }
  }, [abandonToastCloses, commitToasts]);

  const withdraw = useCallback((tag: string) => {
    // 後片付けを知らされたタブ(前の人のまま)からは閉じない。同じ tag の次の人の通知を
    // 閉じないよう、世代も渡して Service Worker 側でも確かめる(@codex #462)。
    if (switchedRef.current || readSwitchMark() !== switchMarkRef.current) return;
    const gen = genRef.current;
    if (gen === null) return;
    void closeOsNotification(tag, gen);
  }, []);

  const markAllRead = useCallback(() => {
    // 後片付けを知らされたタブ(前の人のまま)からは、次の人のお知らせを書き換えない。
    withNoticeLock(() => {
      if (switchedRef.current || readSwitchMark() !== switchMarkRef.current) return;
      saveNotices(markAllNoticesRead(loadNotices(Date.now())));
    });
  }, []);

  // 画面の動きの改善 P7(M44): 押した1件だけを既読にする。守りは「すべて確認済み」と同じ
  // (後片付けを知らされたタブからは書き換えない・ほかのタブと順に書く)。
  const markRead = useCallback((id: string) => {
    withNoticeLock(() => {
      if (switchedRef.current || readSwitchMark() !== switchMarkRef.current) return;
      const list = loadNotices(Date.now());
      const next = markNoticeRead(list, id);
      if (next !== list) saveNotices(next);
    });
  }, []);

  // ⚠後片付け(ログアウト・ログイン画面)が起きていたら登録し直さない(解除のあとに配信を再開させない)。
  //   ref を読む関数は、ref を書き換える処理(上の useEffect・notify)より後ろで作る(react-hooks/immutability)。
  const isCancelled = useCallback(() => switchedRef.current || readSwitchMark() !== switchMarkRef.current, []);
  const runPushSetup = useCallback(
    async (opts: { gen: number; deviceScope?: DeviceScope }) => {
      const seq = ++pushSeqRef.current;
      const r = await setupPushDevice({ ...opts, subscribeIfMissing: true, isCancelled });
      if (seq === pushSeqRef.current) setPush(toPushState(r));
    },
    [isCancelled],
  );

  const requestPermission = useCallback(async () => {
    const result = await requestNotificationPermission();
    setPermission(result);
    if (result === "granted") {
      const gen = await fetchSwGeneration();
      if (gen !== null) genRef.current = gen;
      toast({ tone: "green", icon: "check", title: "通知を許可しました", body: "別の画面を見ているときも、この端末に知らせます" });
      if (gen !== null && !switchedRef.current) {
        setPush({ status: "working" });
        await runPushSetup({ gen });
      }
    }
  }, [toast, runPushSetup]);

  const setDeviceScope = useCallback(async (scope: DeviceScope) => {
    const gen = genRef.current;
    if (gen === null || switchedRef.current) return;
    setPush({ status: "working" });
    await runPushSetup({ gen, deviceScope: scope });
  }, [runPushSetup]);

  const extendPush = useCallback(() => {
    const gen = genRef.current;
    if (gen === null || switchedRef.current) return;
    void extendPushDevice(gen, isCancelled);
  }, [isCancelled]);

  const value = useMemo(
    () => ({ notify, toast, withdraw, notices, markAllRead, markRead, permission, requestPermission, push, setDeviceScope, extendPush }),
    [notify, toast, withdraw, notices, markAllRead, markRead, permission, requestPermission, push, setDeviceScope, extendPush],
  );

  return (
    <NoticeContext.Provider value={value}>
      {children}
      <ToastStack toasts={toasts} onDismiss={dismissToast} onUndo={undoToast} onHold={holdToast} />
    </NoticeContext.Provider>
  );
}
