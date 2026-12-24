"use client";

import { useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { X } from "lucide-react";
import { ProgressRing } from "@/components/ui/progress-ring";
import { bulkRunner } from "@/lib/registry-fetch/bulk/runner-instance";
import { isRunnableStatus } from "@/lib/registry-fetch/bulk/runner";

const serverSnapshot = () => null;

/** 小窓に出す状態の一言(件数・状態だけ)。 */
export function dockStatusText(status: string | undefined, running: boolean, error: string | null = null): string {
  if (status === "paused") return "一時停止（マイページを確認してください）";
  if (status === "completed") return "取得が終わりました";
  if (status === "cancelled") return "中止しました";
  // ⚠通信の失敗などで進め役が止まった(サーバーは pending/processing のまま)=「取得中」と出さない(@codex #906 P2)。
  if (!running && error) return "止まりました（画面を開くと続きから進みます）";
  if (running || isRunnableStatus(status)) return "取得中…";
  return "準備中";
}

/**
 * 謄本の一括取得を、ほかの画面へ移っても進め、右下に小窓で出す(画面の動きの改善 M62・2026-12-24)。
 * - 進み具合の画面を開いているときは小窓を出さない(画面のほうに出ている)。
 * - ⚠一時停止したら、小窓からは再開しない(「画面を開く」へ案内するだけ)。
 * - 出すのは件数と状態だけ(物件名・所有者名・住所は出さない)。
 */
export function RegistryBulkDock() {
  const { data: session, status } = useSession();
  const userId = status === "authenticated" ? ((session?.user as { id?: string } | undefined)?.id ?? null) : null;
  const state = useSyncExternalStore(bulkRunner.subscribe, bulkRunner.getState, serverSnapshot);
  const pathname = usePathname();

  // 別の人になった・ログアウトした → 止めて数も消す。同じ人で読み直した → 控えてあったジョブを続きから。
  useEffect(() => {
    if (status === "loading") return;
    bulkRunner.stopIfNotUser(userId);
    if (userId) void bulkRunner.restore(userId);
  }, [status, userId]);

  if (!state || !userId || state.userId !== userId) return null;
  const pageHref = `/properties/registry-fetch/${state.jobId}`;
  if (pathname === pageHref) return null;

  const p = state.progress;
  const c = p?.counts;
  const finished = c ? c.done + c.failed + c.skipped + c.chargedButFailed : 0;
  const total = c?.total ?? 0;
  const st = p?.status;
  const canCancel = state.running || isRunnableStatus(st) || st === "paused";
  const settled = !state.running && ((!isRunnableStatus(st) && st !== undefined) || state.error !== null);

  return (
    <div
      data-registry-bulk-dock
      role="status"
      aria-label="謄本の一括取得の進み具合"
      className="fixed inset-x-3 bottom-3 z-40 rounded-lg border border-gray-200 bg-white p-3 shadow-lg sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-[320px] dark:border-gray-700 dark:bg-gray-900"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="text-sm font-medium text-gray-900 dark:text-gray-100">謄本の一括取得</div>
        {settled && (
          // data-ui=raw: 小窓の右上の × だけの小さな面(トーストの × と同じ形)
          <button
            data-ui="raw"
            type="button"
            aria-label="閉じる"
            onClick={() => bulkRunner.dismiss()}
            className="-mt-1 -mr-1 rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="mt-2">
        <ProgressRing value={finished} max={total} label="謄本の取得の進み具合" caption={dockStatusText(st, state.running, state.error)} />
      </div>
      <div className="mt-2 flex items-center gap-3 text-xs">
        <Link href={pageHref} className="font-medium text-indigo-600 hover:underline dark:text-indigo-400">
          画面を開く
        </Link>
        {canCancel && (
          // data-ui=raw: 「画面を開く」の文字のリンクと並べる文字だけのボタン
          <button
            data-ui="raw"
            type="button"
            onClick={() => void bulkRunner.cancel(state.jobId).catch(() => undefined)}
            className="text-gray-600 hover:text-red-600 hover:underline dark:text-gray-300"
          >
            止める
          </button>
        )}
      </div>
    </div>
  );
}
