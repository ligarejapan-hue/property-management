/**
 * 謄本の一括取得を「このタブを開いている間は、ほかの画面へ移っても」進める役(画面の動きの改善 M62・2026-12-24)。
 *
 * 前は進み具合の画面(properties/registry-fetch/[jobId])の中で1件ずつ進めていて、画面を離れると止まった。
 * 進め方はそのまま、役だけを全画面の枠(registry-bulk-dock)へ移した。
 *
 * ⚠課金の決まりは全部サーバー側(process-next)にあり、ここでは変えない:
 *   - 1つのジョブで同時に処理するのは1件だけ(CAS のロック)。2つのタブで進めても busy で待つだけ=二重に取らない
 *   - 課金済みで失敗したら一時停止(paused)。⚠ここからは再開しない(再開は進み具合の画面の「残りの取得を再開する」だけ)
 *   - 中止は節目で止まる(実行中の1件は最後まで進む)
 * ⚠止まる場面: タブを閉じる(今までと同じ)・ログアウト/このタブで別の人がログイン(後片付けの合図が変わる)・
 *   別の人のセッションになった(stopIfNotUser)。
 * ⚠持つのは件数と状態だけ(物件名・所有者名・住所は持たない)。
 * ⚠React に依存しない(テストで窓口を差し替える)。
 */
import type { RegistryFetchJobProgress } from "@/lib/api-client";

export interface ProcessNextLike {
  outcome: "processed" | "skipped" | "rate_limited" | "drained" | "busy" | "paused" | "cancelled";
  errorCode?: string | null;
  retryAfterMs?: number;
}

export interface BulkRunnerDeps {
  processNext: (jobId: string) => Promise<ProcessNextLike>;
  fetchJob: (jobId: string) => Promise<RegistryFetchJobProgress>;
  cancel: (jobId: string) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
  /** 後片付けの合図(ログアウト・ログインで書き換わる)。 */
  readMark: () => string | null;
  /** 同じタブで読み直したときに続きから進めるための控え(sessionStorage)。 */
  storage?: { get: () => string | null; set: (v: string) => void; clear: () => void };
}

export interface BulkRunnerState {
  jobId: string;
  userId: string;
  progress: RegistryFetchJobProgress | null;
  running: boolean;
  /** 画面に出す一言(件数・状態だけ)。 */
  notice: string | null;
  error: string | null;
  /** 1件終わるたびに増える(月の利用額を取り直す合図)。 */
  tick: number;
}

// rate_limited(順番待ち)の**フォールバック**待ち。通常はサーバーが返す retryAfterMs を使う。
export const RATE_LIMIT_WAIT_MS = 61_000;
// busy(他タブ等が実行中)で待つ間隔。
export const BUSY_WAIT_MS = 4_000;

export const RUNNER_STORAGE_KEY = "pm-registry-bulk-runner";

export function isRunnableStatus(status: string | undefined): boolean {
  return status === "pending" || status === "processing";
}

/** 一時停止の理由に応じた案内文(進み具合の画面と小窓で同じ文)。 */
export function pausedMessage(reason: string | null): string {
  switch (reason) {
    case "auth_failed":
      return "ログイン情報が受け付けられませんでした。謄本取得の設定を確認してから再開してください。";
    case "service_hours":
    case "service_unavailable":
      return "登記情報サービスの利用時間外か、一時的に利用できません。時間をおいてから再開してください。";
    // 月の上限(2026-10-29 発注者決定=5万円/月)。取れた分はそのまま・残りは pending のまま。
    case "monthly_cap_reached":
      return "月の上限（5万円）に達したため、残りは取得せずに一時停止しました（課金していません）。取れた分はそのまま残っています。来月1日以降に「残りの取得を再開する」で続けられます。";
    case "monthly_cap_unavailable":
      return "今月の有料取得額を確認できなかったため、一時停止しました（課金していません）。時間をおいてから再開してください。";
    case "provider_unavailable":
      return "謄本の有料取得が現在利用できません（設定が無効化された可能性があります）。管理者に確認してから再開してください。";
    case "charged_but_failed":
    case "already_charged_unverified":
    case "finalize_failed":
      return "課金済み（または課金された可能性がある）で確認が必要な項目があるため一時停止しています。法務局のマイページで取得状況を確認のうえ、再開してください。";
    default:
      return "処理を一時停止しました。状況を確認してから再開してください。";
  }
}

export function createBulkRunner(deps: BulkRunnerDeps) {
  let state: BulkRunnerState | null = null;
  let loopActive = false;
  let stopFlag = false;
  // ループごとの番号(止めてすぐ別のジョブを始めたとき、古いループの書き込みを捨てる)。
  let generation = 0;
  // 今ログインしている人(stopIfNotUser で受け取る)。restore の途中で替わったら続けない。
  let currentUser: string | null = null;
  // restore の途中で人が替わったかを見る番号。
  let restoreToken = 0;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const l of [...listeners]) l();
  };
  const patch = (gen: number, p: Partial<BulkRunnerState>) => {
    if (gen !== generation || !state) return;
    state = { ...state, ...p };
    emit();
  };

  const reload = async (gen: number, jobId: string) => {
    const progress = await deps.fetchJob(jobId);
    patch(gen, { progress });
    return progress;
  };

  /** pending を1件ずつ処理する。runnable な間だけ回る(進み具合の画面の前の作りと同じ判断)。 */
  const runLoop = async (gen: number, jobId: string, mark: string | null) => {
    loopActive = true;
    patch(gen, { running: true, error: null });
    try {
      while (!stopFlag && gen === generation) {
        // ⚠別の人に替わっていたら、次の1件を頼まない(前の人のジョブを次の人のログインで進めない)。
        if (deps.readMark() !== mark) {
          stopFlag = true;
          break;
        }
        let res: ProcessNextLike;
        try {
          res = await deps.processNext(jobId);
        } catch (err) {
          patch(gen, { error: err instanceof Error ? err.message : "処理に失敗しました" });
          break;
        }
        // ⚠進捗表示の更新失敗は致命的にしない(@codex #361 P2)。
        try {
          await reload(gen, jobId);
        } catch {
          /* 表示の更新だけの失敗=続ける */
        }
        patch(gen, { tick: (state?.tick ?? 0) + 1 });

        if (res.outcome === "drained") {
          patch(gen, { notice: "すべての項目の処理が終わりました。" });
          break;
        }
        if (res.outcome === "paused") {
          // ⚠ここからは再開しない。
          patch(gen, { notice: pausedMessage(res.errorCode ?? null) });
          break;
        }
        if (res.outcome === "cancelled") break;
        if (res.outcome === "rate_limited") {
          patch(gen, { notice: "取得の間隔調整のため待機しています…" });
          await deps.sleep(res.retryAfterMs ?? RATE_LIMIT_WAIT_MS);
          continue;
        }
        if (res.outcome === "busy") {
          await deps.sleep(BUSY_WAIT_MS);
          continue;
        }
        // processed / skipped: 次へ。⚠morePending を見て抜けない(最後にもう一度呼んで drained で completed にする)。
      }
    } finally {
      if (gen === generation) {
        loopActive = false;
        patch(gen, { running: false });
        try {
          await reload(gen, jobId);
        } catch {
          /* 表示は据え置き */
        }
        // 終わった・止まったジョブは、読み直しで再開しない(runnable のまま止めた=タブを閉じる扱いのときだけ残す)。
        const st = state?.progress?.status;
        if (gen === generation && !isRunnableStatus(st)) deps.storage?.clear();
      }
    }
  };

  /** initial=始める前に取った進み具合(最初の1件を待つ間も、小窓に件数と「止める」を出す・@codex #906 P2)。 */
  const start = (jobId: string, userId: string, initial?: RegistryFetchJobProgress): void => {
    if (state && state.jobId === jobId && state.userId === userId && loopActive) return;
    // ほかのジョブを始めた=待っている読み直しの続きは古い(@codex #906 P2)。
    restoreToken += 1;
    generation += 1;
    const gen = generation;
    stopFlag = false;
    loopActive = false;
    const sameJob = state?.jobId === jobId && state.userId === userId;
    state = {
      jobId,
      userId,
      progress: initial?.jobId === jobId ? initial : sameJob ? (state?.progress ?? null) : null,
      running: false,
      notice: null,
      error: null,
      tick: sameJob ? (state?.tick ?? 0) : 0,
    };
    deps.storage?.set(JSON.stringify({ jobId, userId }));
    emit();
    void runLoop(gen, jobId, deps.readMark());
  };

  return {
    getState: (): BulkRunnerState | null => state,
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    /** このジョブを進める(同じジョブで回っていれば何もしない)。 */
    start,
    /**
     * 表示を取り直す(進めない)。⚠進め役の状態は作らない・替えない(@codex #906 P2):
     * 見ているだけのジョブ(終わった・一時停止)で状態を埋めると、ほかで進めているジョブを止めたり、
     * 読み直しで続きから進める restore を塞いだりする。同じジョブの状態があるときだけ表示を更新する。
     */
    async refresh(jobId: string, userId: string): Promise<RegistryFetchJobProgress> {
      const gen = generation;
      const p = await deps.fetchJob(jobId);
      if (gen === generation && state && state.jobId === jobId && state.userId === userId) patch(gen, { progress: p });
      return p;
    },
    /** 中止(今の中止の窓口)。ループは節目で止まる。 */
    async cancel(jobId: string): Promise<void> {
      if (state?.jobId === jobId) stopFlag = true;
      const genBefore = generation;
      try {
        await deps.cancel(jobId);
      } catch (err) {
        // ⚠中止できなかったのに、止まったまま「取得中」に見せない(@codex #906 P2)。進め役は止まっている。
        if (genBefore === generation && state?.jobId === jobId) {
          patch(genBefore, { error: err instanceof Error ? err.message : "中止できませんでした" });
        }
        throw err;
      }
      // ⚠待つ前の番号で確かめ直す(待つ間に別のジョブを始めていたら、そちらの表示・控えを触らない・@codex #906 P2)。
      const gen = generation;
      if (state?.jobId !== jobId) return;
      await reload(gen, jobId).catch(() => undefined);
      if (gen !== generation || state?.jobId !== jobId) return;
      patch(gen, { notice: "中止しました（実行中の1件は最後まで進みます）。" });
      deps.storage?.clear();
    },
    /** 別の人になった・ログアウトした: 止めて、持っている数も消す。 */
    stopIfNotUser(userId: string | null): void {
      if (userId !== currentUser) {
        // ⚠まだ何も進めていなくても、読み直しの続き(restore の途中)を無効にする(@codex #906 P2)。
        //   (進めているループの番号 generation は触らない=同じ人で始めたばかりの取得を止めない)
        currentUser = userId;
        restoreToken += 1;
      }
      if (!state || state.userId === userId) return;
      generation += 1;
      stopFlag = true;
      loopActive = false;
      state = null;
      deps.storage?.clear();
      emit();
    },
    /** 終わったジョブの小窓を閉じる。 */
    dismiss(): void {
      if (!state || loopActive) return;
      restoreToken += 1;
      generation += 1;
      state = null;
      deps.storage?.clear();
      emit();
    },
    /** 同じタブで読み直したとき: 控えてあったジョブを続きから(同じ人・まだ runnable のときだけ)。 */
    async restore(userId: string): Promise<void> {
      if (state) return;
      const raw = deps.storage?.get();
      if (!raw) return;
      let saved: { jobId?: unknown; userId?: unknown };
      try {
        saved = JSON.parse(raw) as { jobId?: unknown; userId?: unknown };
      } catch {
        deps.storage?.clear();
        return;
      }
      if (typeof saved.jobId !== "string" || saved.userId !== userId) {
        deps.storage?.clear();
        return;
      }
      const jobId = saved.jobId;
      const token = restoreToken;
      try {
        const p = await deps.fetchJob(jobId);
        // ⚠待っている間に人が替わった・ほかで始めた → 何もしない。
        if (state || token !== restoreToken || currentUser !== userId) return;
        if (isRunnableStatus(p.status)) {
          start(jobId, userId, p);
        } else {
          deps.storage?.clear();
        }
      } catch {
        // ⚠取れなかっただけ(通信など)なら控えは残す=次に読み直したときにまた試す。
        //   待つ間にほかのジョブを始めていたら、その控えを消さない(@codex #906 P2)。
      }
    },
  };
}

export type BulkRunner = ReturnType<typeof createBulkRunner>;
