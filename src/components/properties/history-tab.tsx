"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { Loader2, History, ChevronDown, Search } from "lucide-react";
import { fetchChangeLogs as apiFetchChangeLogs, fetchSaleDmScenarioOptionsAll, type SaleDmScenarioOptionAll } from "@/lib/api-client";
import { formatJaDateTime } from "@/lib/format-datetime";
import {
  BUILDING_CHANGE_FIELD_LABELS, CHANGE_FIELD_LABELS, buildingHistoryLabel, changeFieldLabel, historyBooleanLabel, propertyHistoryValue,
  userHistoryLabel,
} from "@/lib/property-change-labels";
import { dmScenarioHistoryLabel } from "./dm-scenario-field-model";
import { caseStatusHistoryLabel, historyChangerLabel } from "./history-tab-model";
import { Button } from "@/components/ui/button";
import { ExpandableText } from "@/components/ui/expandable-text";

interface ChangeLogData {
  id: string;
  targetTable: string;
  targetId: string;
  fieldName: string;
  oldValue: string | null;
  newValue: string | null;
  source: string;
  changedAt: string;
  changer: { id: string; name: string };
}

interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

// 絞り込みの選択肢は項目名だけで選ぶ(どの表の行かは持たない)。このタブに出るのは物件・所有者とのつながり・棟の行で、
// 「name」を書くのは棟だけなので、棟の言葉(マンション名)を優先する(2026-11-15)。
const FIELD_LABELS: Record<string, string> = { ...CHANGE_FIELD_LABELS, ...BUILDING_CHANGE_FIELD_LABELS };

const SOURCE_LABELS: Record<string, string> = {
  manual: "手動",
  api: "API",
  csv_import: "CSV取込",
  pdf_import: "PDF取込",
  auto: "自動",
};

export default function HistoryTab({
  propertyId,
}: {
  propertyId: string;
}) {
  const [logs, setLogs] = useState<ChangeLogData[]>([]);
  const [pagination, setPagination] = useState<Pagination>({
    page: 1,
    limit: 50,
    total: 0,
    totalPages: 0,
  });
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 画面の動きの改善 P3-4(M58): ページの番号をやめ、「もっと見る」で続きを下に足す(読み方は今のページ分けの API のまま)。
  //   2ページ目からは今の表を残したまま読み、失敗はボタンのそばに出す(表は消さない)。
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  // 絞り込みを変えたら、前の条件の続きが後から届いても足さない。
  const fetchSeqRef = useRef(0);

  // Filters
  const [fieldNameFilter, setFieldNameFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [fieldNames, setFieldNames] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  // 「棟」「担当者」の値(ID)の名前。履歴と一緒に届く(見るときに引いた今の名前・2026-11-15)。
  const [buildingNames, setBuildingNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [userNames, setUserNames] = useState<ReadonlyMap<string, string>>(new Map());

  // target = 読むページ。1 は条件を変えたとき(表を入れ替える)、2 から先は「もっと見る」(下に足す)。
  //   page は「ここまで読んだページ」で、読めたときだけ進める。
  const fetchLogs = useCallback(async (target: number) => {
    const seq = ++fetchSeqRef.current;
    const more = target > 1;
    if (more) {
      setLoadingMore(true);
      setMoreError(null);
    } else {
      setLoading(true);
      setError(null);
      setMoreError(null);
    }
    try {
      const json = await apiFetchChangeLogs(propertyId, target, {
        fieldName: fieldNameFilter || undefined,
        source: sourceFilter || undefined,
        from: dateFrom || undefined,
        to: dateTo || undefined,
      });
      if (seq !== fetchSeqRef.current) return;
      const rows = json.data as ChangeLogData[];
      if (more) {
        // 続きは下に足す。読む間に新しい履歴が増えて同じ行が2回来たら、2回目は足さない。
        // 名前の表は今までの表に足す(前に出した行の名前も残す)。
        setLogs((prev) => {
          const seen = new Set(prev.map((l) => l.id));
          return [...prev, ...rows.filter((l) => !seen.has(l.id))];
        });
        setBuildingNames((prev) => new Map([...prev, ...Object.entries(json.buildingNames ?? {})]));
        setUserNames((prev) => new Map([...prev, ...Object.entries(json.userNames ?? {})]));
      } else {
        // 名前の表は行と同じ応答のものに入れ替える(前の条件の表を残さない)。
        setBuildingNames(new Map(Object.entries(json.buildingNames ?? {})));
        setUserNames(new Map(Object.entries(json.userNames ?? {})));
        setLogs(rows);
      }
      setPage(target);
      setPagination(json.pagination as Pagination);
      if (json.fieldNames) setFieldNames(json.fieldNames);
      if (json.sources) setSources(json.sources);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      const message = err instanceof Error ? err.message : "変更履歴の取得に失敗しました";
      if (more) {
        // 表は残す。もう一度押せば同じ続きを読む(page は進めていない)。
        setMoreError(message);
      } else {
        setError(message);
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [propertyId, fieldNameFilter, sourceFilter, dateFrom, dateTo]);

  useEffect(() => {
    fetchLogs(1);
  }, [fetchLogs]);

  // 「DMの種類」の値は台帳の id なので、名前に直して出す(設計 §3.4)。使わない・削除済みも
  // 名前が要るので includeInactive の一覧を、その行があるときだけ1回読む。
  const hasDmScenarioRow = logs.some((l) => l.fieldName === "dmScenarioId");
  const [scenarioAll, setScenarioAll] = useState<SaleDmScenarioOptionAll[] | "failed" | null>(null);
  useEffect(() => {
    if (!hasDmScenarioRow || scenarioAll !== null) return;
    let alive = true;
    fetchSaleDmScenarioOptionsAll()
      .then((all) => { if (alive) setScenarioAll(all); })
      .catch(() => { if (alive) setScenarioAll("failed"); });
    return () => { alive = false; };
  }, [hasDmScenarioRow, scenarioAll]);

  const displayValue = (targetTable: string, fieldName: string, value: string | null): string | null => {
    if (fieldName === "caseStatus") return caseStatusHistoryLabel(value);
    // 物件の「棟」「担当者」は ID ではなく名前で出す(見つからない棟は「(削除・統合された棟)」・2026-11-15)。
    if (targetTable === "properties" && fieldName === "buildingId") return buildingHistoryLabel(value, buildingNames);
    if (targetTable === "properties" && fieldName === "assignedTo") return userHistoryLabel(value, userNames);
    // 主所有者などの true / false は「はい」「いいえ」(経緯タブと同じ)。
    const shown = propertyHistoryValue(fieldName, value) ?? historyBooleanLabel(fieldName, value);
    if (shown !== null) return shown;
    if (fieldName !== "dmScenarioId") return value;
    if (scenarioAll === "failed") return value ? "(名前を読み込めませんでした)" : "自動";
    return dmScenarioHistoryLabel(value, scenarioAll);
  };

  if (error) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
        {error}
      </div>
    );
  }

  return (
    <div data-pii-protected data-pii-surface="history">
      {/* Filter bar */}
      <div className="mb-4 rounded-lg border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-gray-800/50">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5 dark:text-gray-400">
              フィールド
            </label>
            <select
              value={fieldNameFilter}
              onChange={(e) => { setFieldNameFilter(e.target.value); setPage(1); }}
              className="block w-full rounded border border-gray-300 px-2 py-1.5 text-xs focus:border-indigo-500 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            >
              <option value="">すべて</option>
              {fieldNames.map((f) => (
                <option key={f} value={f}>{FIELD_LABELS[f] ?? f}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5 dark:text-gray-400">
              変更元
            </label>
            <select
              value={sourceFilter}
              onChange={(e) => { setSourceFilter(e.target.value); setPage(1); }}
              className="block w-full rounded border border-gray-300 px-2 py-1.5 text-xs focus:border-indigo-500 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            >
              <option value="">すべて</option>
              {sources.map((s) => (
                <option key={s} value={s}>{SOURCE_LABELS[s] ?? s}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5 dark:text-gray-400">
              日付（開始）
            </label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => { setDateFrom(e.target.value); setPage(1); }}
              className="block w-full rounded border border-gray-300 px-2 py-1.5 text-xs focus:border-indigo-500 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-gray-500 mb-0.5 dark:text-gray-400">
              日付（終了）
            </label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => { setDateTo(e.target.value); setPage(1); }}
              className="block w-full rounded border border-gray-300 px-2 py-1.5 text-xs focus:border-indigo-500 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            />
          </div>
          <div className="flex items-end">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setFieldNameFilter("");
                setSourceFilter("");
                setDateFrom("");
                setDateTo("");
                setPage(1);
              }}
            >
              リセット
            </Button>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
          <span className="ml-2 text-sm text-gray-500 dark:text-gray-400">読み込み中...</span>
        </div>
      ) : logs.length === 0 ? (
        <div className="flex flex-col items-center py-12 text-gray-400 dark:text-gray-500">
          <History className="h-8 w-8 mb-2" />
          <p className="text-sm">
            {fieldNameFilter || sourceFilter || dateFrom || dateTo
              ? "条件に一致する変更履歴はありません"
              : "変更履歴はまだありません"}
          </p>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-800/50">
                <tr>
                  <th className="whitespace-nowrap px-3 py-2 font-medium text-gray-600 dark:text-gray-300">
                    日時
                  </th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium text-gray-600 dark:text-gray-300">
                    変更者
                  </th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium text-gray-600 dark:text-gray-300">
                    変更元
                  </th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium text-gray-600 dark:text-gray-300">
                    フィールド
                  </th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium text-gray-600 dark:text-gray-300">
                    変更前
                  </th>
                  <th className="whitespace-nowrap px-3 py-2 font-medium text-gray-600 dark:text-gray-300">
                    変更後
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {logs.map((raw) => {
                  const log = { ...raw, oldValue: displayValue(raw.targetTable, raw.fieldName, raw.oldValue), newValue: displayValue(raw.targetTable, raw.fieldName, raw.newValue) };
                  return (
                  <tr key={log.id} className="hover:bg-gray-50 dark:hover:bg-gray-800">
                    <td className="whitespace-nowrap px-3 py-2 text-gray-500 text-xs dark:text-gray-400">
                      {formatJaDateTime(log.changedAt)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {historyChangerLabel(log)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs">
                      <span className="inline-flex rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600 dark:bg-gray-800 dark:text-gray-300">
                        {SOURCE_LABELS[log.source] ?? log.source}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">
                      {changeFieldLabel(log.targetTable, log.fieldName)}
                    </td>
                    <td className="px-3 py-2 max-w-[200px]">
                      {log.oldValue != null ? (
                        <ExpandableText className="break-words"><span className="rounded bg-red-50 px-1.5 py-0.5 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-400">
                          {log.oldValue}
                        </span></ExpandableText>
                      ) : (
                        <span className="text-gray-300 dark:text-gray-600">-</span>
                      )}
                    </td>
                    <td className="px-3 py-2 max-w-[200px]">
                      {log.newValue != null ? (
                        <ExpandableText className="break-words"><span className="rounded bg-green-50 px-1.5 py-0.5 text-xs text-green-700 dark:bg-green-500/10 dark:text-green-400">
                          {log.newValue}
                        </span></ExpandableText>
                      ) : (
                        <span className="text-gray-300 dark:text-gray-600">-</span>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* 画面の動きの改善 P3-4(M58): 続きは「もっと見る」で下に足す(ページの番号はやめた)。 */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-gray-500 dark:text-gray-400" aria-live="polite">
              全 {pagination.total} 件中 {logs.length} 件を表示
            </p>
            {page < pagination.totalPages && (
              <Button
                variant="secondary"
                size="sm"
                loading={loadingMore}
                loadingLabel="読み込み中…"
                onClick={() => void fetchLogs(page + 1)}
              >
                <ChevronDown className="h-3 w-3" />
                もっと見る
              </Button>
            )}
          </div>
          {moreError && (
            <p role="alert" className="mt-2 text-right text-xs text-red-600 dark:text-red-400">
              続きを読み込めませんでした({moreError})。もう一度「もっと見る」を押してください。
            </p>
          )}
        </>
      )}
    </div>
  );
}
