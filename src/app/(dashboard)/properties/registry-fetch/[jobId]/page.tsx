"use client";

/**
 * 謄本 一括取得(PR-B・薄い版)の進捗画面。
 *
 * ⚠**画面駆動の分割実行**: このタブを開いている間、pending 項目を1件ずつ process-next で
 *   処理していく(サーバー常駐の無人実行はしない)。1件終わるたびに進捗を更新する。
 *   画面の動きの改善 M62(2026-12-24): 進める役は全画面の枠(registry-bulk-dock)へ移した=ほかの画面へ
 *   移っても続き、右下の小窓に出る。進め方・止まる条件は前と同じ(lib/registry-fetch/bulk/runner.ts)。
 * ⚠課金済みで失敗した項目が出たらジョブは一時停止する(マイページ確認を促し、再開/中止を選ぶ)。
 * ⚠中止は「節目で止まる」= 実行中の1件は最後まで進み、以降は掴まれない。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSession } from "next-auth/react";
import { PageHeader } from "@/components/ui/page-header";
import { ProgressRing } from "@/components/ui/progress-ring";
import { useDoneTitle } from "@/hooks/use-done-title";
import { Button } from "@/components/ui/button";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  resumeRegistryFetchJob,
  type RegistryFetchJobProgress,
} from "@/lib/api-client";
import { bulkRunner } from "@/lib/registry-fetch/bulk/runner-instance";
import { isRunnableStatus, pausedMessage } from "@/lib/registry-fetch/bulk/runner";
// ⚠理由のラベルはサーバ(作成を断る文言)と共有する=定義元は1つ。
import { BULK_SKIP_REASON_LABEL } from "@/lib/registry-fetch/bulk/skip-reasons";
import {
  useRegistryMonthlyUsage,
  RegistryMonthlyUsageLine,
} from "@/components/properties/registry-monthly-usage";

export default function RegistryBulkFetchProgressPage() {
  const params = useParams<{ jobId: string }>();
  const jobId = params.jobId;
  const router = useRouter();

  const { data: session, status: sessionStatus } = useSession();
  const userId =
    sessionStatus === "authenticated" ? ((session?.user as { id?: string } | undefined)?.id ?? null) : null;
  // 進め役(M62)。このジョブを見ているときだけ、その状態を使う。
  const runnerState = useSyncExternalStore(bulkRunner.subscribe, bulkRunner.getState, () => null);
  const mine = runnerState && runnerState.jobId === jobId && runnerState.userId === userId ? runnerState : null;
  // ほかのジョブを進めている間に、このジョブ(終わったものなど)を見たときの値。
  const [localProgress, setLocalProgress] = useState<RegistryFetchJobProgress | null>(null);
  const progress = mine?.progress ?? (localProgress?.jobId === jobId ? localProgress : null);
  const running = mine?.running ?? false;
  const notice = mine?.notice ?? null;
  const [localError, setLocalError] = useState<string | null>(null);
  const error = localError ?? mine?.error ?? null;
  // 画面の動きの改善 P1b(M45): 取得が終わったらタブの題名を「（完了）…」に(表示だけ・進め方には触らない)
  useDoneTitle(
    progress?.status === "pending" || progress?.status === "processing",
    progress?.status === "completed",
  );
  // 月の上限(2026-10-29)。今月の利用額を出す。1件終わるたびに取り直す(取得中の表示用)。
  const monthlyUsage = useRegistryMonthlyUsage(true, mine?.tick ?? 0);

  // 開いたとき: 進め役がこのジョブを回していなければ、状態を取り直して runnable なら進める。
  //   ⚠この画面を離れても止めない(M62)。止まるのはタブを閉じる・ログアウト・中止・一時停止のとき。
  // 今この画面が見ているジョブ(再開を待つ間に別のジョブへ移ったら始めない・@codex #906 P2)。
  const viewingRef = useRef<string | null>(null);
  useEffect(() => {
    viewingRef.current = jobId;
    return () => {
      viewingRef.current = null;
    };
  }, [jobId]);

  useEffect(() => {
    if (!userId) return;
    let mounted = true;
    (async () => {
      const cur = bulkRunner.getState();
      if (cur && cur.jobId === jobId && cur.userId === userId && cur.running) return;
      try {
        const p = await bulkRunner.refresh(jobId, userId);
        // ⚠もう別の画面へ移っていたら始めない(遅れて届いた古いジョブの値で、今進めているジョブを替えない・@codex #906 P2)。
        if (!mounted) return;
        setLocalProgress(p);
        // runnable なら進める(ほかのジョブを進めていたら、そちらはこのジョブに替わる=前と同じ)。
        if (isRunnableStatus(p.status)) bulkRunner.start(jobId, userId, p);
      } catch (err) {
        if (mounted) setLocalError(err instanceof Error ? err.message : "ジョブの読み込みに失敗しました");
      }
    })();
    return () => {
      mounted = false;
    };
  }, [jobId, userId]);

  const handleCancel = async () => {
    setLocalError(null);
    try {
      await bulkRunner.cancel(jobId);
      // ほかのジョブを進めている間に見ているジョブを止めたときも、この画面の値を取り直す(@codex #906 P2)。
      setLocalProgress(await bulkRunner.refresh(jobId, userId ?? ""));
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "中止に失敗しました");
    }
  };

  const handleResume = async () => {
    if (!userId) return;
    setLocalError(null);
    try {
      await resumeRegistryFetchJob(jobId);
      // 再開したあとの値を取り直してから始める(一時停止の表示のまま進めない・@codex #906 P2)。
      const p = await bulkRunner.refresh(jobId, userId);
      // ⚠待つ間に画面を離れた・別のジョブへ移った → 始めない(今進めている取得を替えない)。
      if (viewingRef.current !== jobId) return;
      setLocalProgress(p);
      bulkRunner.start(jobId, userId, p);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "再開に失敗しました");
    }
  };

  if (!progress) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {error ?? "読み込み中…"}
        </p>
      </div>
    );
  }

  const c = progress.counts;
  const finished = c.done + c.failed + c.skipped + c.chargedButFailed;
  const pct = c.total > 0 ? Math.round((finished / c.total) * 100) : 0;
  const certLabel = progress.certificateType === "all" ? "全部事項" : "所有者事項";

  const statusText: Record<string, string> = {
    pending: "準備中",
    processing: "取得中…",
    paused: "一時停止",
    completed: "完了",
    cancelled: "中止しました",
  };

  return (
    <div className="mx-auto max-w-2xl">
      {/* 第2弾⑧⑩: PageHeader+BackLink(「← 物件一覧へ戻る」)に統一 */}
      <PageHeader
        back={{ href: "/properties", to: "物件一覧" }}
        title={<>謄本の一括取得（{certLabel}）</>}
        description={
          <>
            状態: {statusText[progress.status] ?? progress.status}
            {running && <span className="ml-2 animate-pulse">●</span>}
          </>
        }
      />

      {/* 進み具合(画面の動きの改善 P1b M05: 件数付きの円。表示だけ=1件ずつ進める・止まる条件は上のまま) */}
      <div className="mt-4">
        <ProgressRing
          value={finished}
          max={c.total}
          label="謄本の取得の進み具合"
          caption={`${pct}%・${statusText[progress.status] ?? progress.status}`}
        />
      </div>

      {(progress.status === "processing" || progress.status === "pending") && (
        <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
          このタブを開いている間は、ほかの画面へ移っても取得が続きます（右下に小窓で出ます）。タブを閉じると止まり、この画面を開き直すと続きから進みます。
        </p>
      )}

      {/* 月の上限(2026-10-29)。上限で止まったときは下の一時停止の帯に理由が出る。 */}
      <div className="mt-3">
        <RegistryMonthlyUsageLine
          state={monthlyUsage}
          certificateType={progress.certificateType === "all" ? "all" : "owner"}
        />
      </div>

      {/* 集計タイル */}
      <div className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
        <Tile label="取得済み" value={c.done} tone="green" />
        <Tile label="残り" value={c.pending + c.processing} tone="gray" />
        <Tile label="対象外" value={c.skipped} tone="amber" />
        <Tile label="失敗" value={c.failed} tone="red" />
        <Tile label="要確認" value={c.chargedButFailed} tone="red" />
      </div>

      {/* ⚠外れた物件を黙って減らさない（設計 §3.1.0）。理由によって利用者の
          やることが違うので、すべてを「地番が未入力」と書かない。
          ⚠住所や地番そのものは出さない（秘匿）。件数と理由だけ。 */}
      <ExcludedReasons items={progress.items} />

      {progress.status === "paused" && (
        <div className="mt-4 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300">
          {pausedMessage(progress.pausedReason)}
          <div className="mt-2 flex gap-2">
            {/* data-ui=raw: 琥珀の一時停止の帯に合わせた琥珀の塗り(合う variant が無い) */}
            <button
              type="button"
              data-ui="raw"
              onClick={handleResume}
              className="rounded bg-amber-600 px-3 py-1.5 text-white hover:bg-amber-700"
            >
              残りの取得を再開する
            </button>
            {/* 一時停止中も中止できる(バックエンドは paused の中止を許可)。 */}
            {/* data-ui=raw: 琥珀の一時停止の帯に合わせた琥珀の枠(合う variant が無い) */}
            <button
              type="button"
              data-ui="raw"
              onClick={handleCancel}
              className="rounded border border-amber-400 px-3 py-1.5 text-amber-800 hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-900"
            >
              このジョブを中止する
            </button>
          </div>
        </div>
      )}

      {notice && (
        <p className="mt-4 text-sm text-gray-700 dark:text-gray-300">{notice}</p>
      )}
      {error && (
        <p className="mt-4 text-sm text-red-600 dark:text-red-400">{error}</p>
      )}

      {(progress.status === "processing" || progress.status === "pending") && (
        <div className="mt-5">
          <Button variant="secondary" onClick={handleCancel}>
            中止する
          </Button>
        </div>
      )}
    </div>
  );
}

function Tile({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "green" | "gray" | "amber" | "red";
}) {
  const toneClass: Record<string, string> = {
    green: "text-green-700 dark:text-green-400",
    gray: "text-gray-700 dark:text-gray-300",
    amber: "text-amber-700 dark:text-amber-400",
    red: "text-red-700 dark:text-red-400",
  };
  return (
    <div className="rounded border border-gray-200 bg-white p-2 text-center dark:border-gray-800 dark:bg-gray-900">
      <div className={`text-lg font-semibold ${toneClass[tone]}`}>{value}</div>
      <div className="text-xs text-gray-500 dark:text-gray-400">{label}</div>
    </div>
  );
}

/** 対象外になった物件を、理由ごとの件数で出す。⚠住所・地番は出さない（秘匿）。 */
function ExcludedReasons({
  items,
}: {
  items: RegistryFetchJobProgress["items"];
}) {
  // ⚠件数だけでは「どれを直せばよいか」が分からない(@codex #373 R2 P2)。
  //   一覧へ戻ると選択も消えるので、物件へ行ける導線を理由ごとに残す。
  //   ⚠出すのは物件IDだけ(住所・地番は出さない=秘匿)。
  const byReason = new Map<string, string[]>();
  for (const it of items ?? []) {
    if (it.status !== "skipped" || !it.errorCode) continue;
    const list = byReason.get(it.errorCode) ?? [];
    if (it.propertyId) list.push(it.propertyId);
    byReason.set(it.errorCode, list);
  }
  if (byReason.size === 0) return null;
  return (
    <div className="mt-4 rounded border border-amber-200 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-950/40">
      <div className="font-medium text-amber-900 dark:text-amber-300">
        対象外になった物件の内訳
      </div>
      <ul className="mt-1 space-y-1 text-xs text-amber-800 dark:text-amber-300">
        {[...byReason.entries()].map(([code, ids]) => (
          <li key={code}>
            <span>
              {BULK_SKIP_REASON_LABEL[code] ?? code}: {ids.length}件
            </span>
            {ids.length > 0 && (
              <span className="ml-1 inline-flex flex-wrap gap-x-2">
                {ids.map((id, i) => (
                  <Link
                    key={id}
                    href={`/properties/${id}`}
                    className="font-mono text-[11px] text-indigo-700 underline hover:text-indigo-900 dark:text-indigo-300 dark:hover:text-indigo-200"
                  >
                    {/* ⚠物件IDの先頭だけ。住所・地番は出さない(秘匿)。 */}
                    {i + 1}件目({id.slice(0, 8)})
                  </Link>
                ))}
              </span>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-400">
        物件ページから1件ずつ対応してください。地番は物件ページのポップアップから
        地図で確認して入れられます。
      </p>
    </div>
  );
}
