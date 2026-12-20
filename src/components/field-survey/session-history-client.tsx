"use client";

/**
 * Phase 1-J: 巡回セッション一覧 (client)。
 *
 * - GET /api/field-survey/sessions?scope=&status=&page= を呼ぶ。
 * - scope=all は read_all/manage を持つ場合のみ選択肢を出す (server で canSeeAll 判定)。
 * - 各行から /field-survey/map?sessionId={id} へ遷移して過去ルートを閲覧する。
 * - 座標 / memo / 写真情報 / storageKey / PII は表示しない (API も返さない)。
 * - localStorage / sessionStorage / IndexedDB は使わない。
 * - console に session 情報 / PII を出さない。エラーは汎用文言のみ。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { SheetSelect } from "@/components/ui/sheet-select";

type Scope = "mine" | "all";
type StatusFilter = "ended" | "active" | "cancelled" | "all";

/** 絞り込みの選択肢(広い画面の select とスマホの下から出す小窓で同じ並び)。 */
const SCOPE_OPTIONS: { value: Scope; label: string }[] = [
  { value: "mine", label: "自分" },
  { value: "all", label: "全員" },
];
const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "ended", label: "終了" },
  { value: "active", label: "記録中" },
  { value: "cancelled", label: "中止" },
  { value: "all", label: "すべて" },
];

interface SessionRow {
  id: string;
  staffUserId: string;
  staffName: string | null;
  startedAt: string;
  endedAt: string | null;
  status: string;
  pointCount: number;
  pinCount: number;
}

const STATUS_LABEL: Record<string, string> = {
  active: "記録中",
  ended: "終了",
  cancelled: "中止",
};

const PAGE_LIMIT = 20;

export default function SessionHistoryClient({
  canSeeAll,
}: {
  canSeeAll: boolean;
}) {
  const [scope, setScope] = useState<Scope>("mine");
  const [status, setStatus] = useState<StatusFilter>("ended");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<SessionRow[]>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (abortRef.current) abortRef.current.abort();
    };
  }, []);

  const load = useCallback(async () => {
    if (abortRef.current) abortRef.current.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    if (mountedRef.current) {
      setLoading(true);
      setError(null);
    }
    try {
      const qs = new URLSearchParams({
        scope,
        page: String(page),
        limit: String(PAGE_LIMIT),
      });
      if (status !== "all") qs.set("status", status);
      const res = await fetch(`/api/field-survey/sessions?${qs.toString()}`, {
        credentials: "same-origin",
        signal: ac.signal,
      });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setRows([]);
        setError(
          res.status === 403
            ? "閲覧権限がありません。"
            : "巡回履歴の取得に失敗しました。",
        );
        return;
      }
      const body = (await res.json().catch(() => null)) as
        | { data?: SessionRow[]; pagination?: { totalPages?: number } }
        | null;
      if (!mountedRef.current) return;
      setRows(Array.isArray(body?.data) ? body!.data! : []);
      setTotalPages(body?.pagination?.totalPages ?? 1);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      if (!mountedRef.current) return;
      setRows([]);
      setError("巡回履歴の取得に失敗しました。");
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [scope, status, page]);

  useEffect(() => {
    void load();
  }, [load]);

  // フィルタ変更時は 1 ページ目へ戻す。
  const onScopeChange = (v: Scope) => {
    setScope(v);
    setPage(1);
  };
  const onStatusChange = (v: StatusFilter) => {
    setStatus(v);
    setPage(1);
  };

  return (
    // 余白は dashboard-layout の <main> が持つ(ここで p-4 を足すと題名と左端がずれる)。
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3 text-xs">
        {canSeeAll && (
          <label className="flex items-center gap-1">
            <span className="text-gray-600 dark:text-gray-300">範囲</span>
            {/* 画面の動きの改善 P2-4(M09): スマホでは選択肢を下から大きく出す(広い画面は今の select)。 */}
            <SheetSelect
              label="範囲"
              value={scope}
              onChange={(v) => onScopeChange(v as Scope)}
              options={SCOPE_OPTIONS}
              select={
                <select
                  data-testid="session-history-scope"
                  value={scope}
                  onChange={(e) => onScopeChange(e.target.value as Scope)}
                  className="rounded border border-gray-300 px-2 py-1 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                >
                  {SCOPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              }
            />
          </label>
        )}
        <label className="flex items-center gap-1">
          <span className="text-gray-600 dark:text-gray-300">状態</span>
          <SheetSelect
            label="状態"
            value={status}
            onChange={(v) => onStatusChange(v as StatusFilter)}
            options={STATUS_OPTIONS}
            select={
              <select
                data-testid="session-history-status"
                value={status}
                onChange={(e) => onStatusChange(e.target.value as StatusFilter)}
                className="rounded border border-gray-300 px-2 py-1 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
              >
                {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            }
          />
        </label>
      </div>

      {error && (
        <p
          role="status"
          className="mb-2 rounded border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300"
        >
          {error}
        </p>
      )}

      <div className="overflow-x-auto rounded border border-gray-200 dark:border-gray-800">
        <table className="min-w-full divide-y divide-gray-200 text-xs dark:divide-gray-800">
          <thead className="bg-gray-50 text-gray-600 dark:bg-gray-800 dark:text-gray-300">
            <tr>
              <th className="px-2 py-2 text-left">開始</th>
              <th className="px-2 py-2 text-left">終了</th>
              <th className="px-2 py-2 text-left">所要時間</th>
              <th className="px-2 py-2 text-left">状態</th>
              <th className="px-2 py-2 text-left">スタッフ</th>
              <th className="px-2 py-2 text-right">記録点</th>
              <th className="px-2 py-2 text-right">ピン</th>
              <th className="px-2 py-2 text-left"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 bg-white dark:divide-gray-800 dark:bg-gray-900">
            {rows.map((r) => (
              <tr key={r.id} data-testid="session-history-row">
                <td className="px-2 py-2">{formatDateTime(r.startedAt)}</td>
                <td className="px-2 py-2">{formatDateTime(r.endedAt)}</td>
                <td className="px-2 py-2">
                  {formatDuration(r.startedAt, r.endedAt)}
                </td>
                <td className="px-2 py-2">
                  {STATUS_LABEL[r.status] ?? r.status}
                </td>
                <td className="px-2 py-2">{r.staffName ?? "—"}</td>
                <td className="px-2 py-2 text-right">{r.pointCount}</td>
                <td className="px-2 py-2 text-right">{r.pinCount}</td>
                <td className="px-2 py-2">
                  <Link
                    href={`/field-survey/map?sessionId=${encodeURIComponent(r.id)}`}
                    data-testid="session-history-view-map"
                    className="text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    地図で見る
                  </Link>
                </td>
              </tr>
            ))}
            {!loading && rows.length === 0 && (
              <tr>
                <td colSpan={8} className="px-2 py-6 text-center text-gray-500 dark:text-gray-400">
                  巡回履歴がありません。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex items-center justify-between text-xs">
        <span className="text-gray-500 dark:text-gray-400">
          {loading ? "読み込み中…" : `ページ ${page} / ${totalPages}`}
        </span>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={loading || page <= 1}
          >
            前へ
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={loading || page >= totalPages}
          >
            次へ
          </Button>
        </div>
      </div>
    </div>
  );
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  const t = d.getTime();
  if (!Number.isFinite(t)) return "—";
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDuration(start: string, end: string | null): string {
  if (!end) return "—";
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return "—";
  const sec = Math.floor((e - s) / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}時間${m}分`;
  return `${m}分`;
}
