"use client";

import { useState, useEffect, useCallback } from "react";
import { FilterPanel } from "@/components/ui/filter-panel";
import { SearchField } from "@/components/ui/search-field";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import Link from "next/link";
import { Loader2, Search, RotateCcw, Trash2 } from "lucide-react";
import { formatJaDateTime } from "@/lib/format-datetime";
import {
  isAutoFetchedRegistryFile,
  registryDisplayName,
} from "@/lib/attachments/registry-display-name";
import { attachmentTargetHref } from "@/lib/attachments/target-link";

/**
 * 添付横断検索（管理者限定）。
 *
 * GET /api/attachments/search を直接叩き（api-client 非経由）、メタデータのみを
 * 一覧表示する。ファイル本体 URL は API が返さないため、この画面でもダウンロード
 * 導線は提供しない（所在把握用。実体の閲覧は物件詳細など本来の権限導線で）。
 */

interface AttachmentHit {
  id: string;
  fileName: string;
  type: string;
  /** 謄本の請求種別（owner|all）。記録がある＝自動取得で入った分・非PII。 */
  registryCertificateType?: string | null;
  /** 謄本の名前の「同じ分の何番目か」(サーバーが削除済みも含めて数えた値)。 */
  registryNameSeq?: number | null;
  createdAt: string;
  targetType: string;
  targetId: string;
}

/**
 * 一覧に出す名前。
 *
 * **自動取得で入った謄本だけ**、他の画面と同じ決まりごとの名前に揃える
 * （以前は `registry-auto-<受付番号>.pdf` という機械の名前がそのまま出ていた）。
 * ⚠**手作業で取り込んだ分は元のファイル名のまま**にする（発注者決定 2026-08-25）。
 *   この画面はファイル名で探すための画面で、元の名前が手掛かりになるため。
 */
function hitDisplayName(hit: AttachmentHit): string {
  // ⚠種別があるだけでは自動取得と決めない(手で入れた謄本にも本文から種別を入れるため・2026-12-12)。
  if (hit.type === "registry" && isAutoFetchedRegistryFile(hit.registryCertificateType, hit.fileName)) {
    return registryDisplayName(hit.registryCertificateType, hit.createdAt, hit.registryNameSeq);
  }
  return hit.fileName;
}

interface Filters {
  type: string;
  fileName: string;
  targetType: string;
  targetId: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: Filters = {
  type: "",
  fileName: "",
  targetType: "",
  targetId: "",
  from: "",
  to: "",
};

const TYPE_LABELS: Record<string, string> = {
  general: "一般",
  registry: "謄本",
  referral: "反響資料",
  report: "査定報告書",
};

const TARGET_TYPE_LABELS: Record<string, string> = {
  property: "物件",
  owner: "所有者",
  comment: "コメント",
};

export default function AttachmentSearchPage() {
  const [results, setResults] = useState<AttachmentHit[]>([]);
  const [count, setCount] = useState(0);
  const [limit, setLimit] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 入力中の値（即時反映）と、実際に検索へ適用する値（「検索」押下で確定）を分離し、
  // キーストロークごとの再取得を避ける。
  const [type, setType] = useState("");
  const [fileName, setFileName] = useState("");
  const [targetType, setTargetType] = useState("");
  const [targetId, setTargetId] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);

  const fetchResults = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (applied.type) params.set("type", applied.type);
        if (applied.fileName.trim()) params.set("fileName", applied.fileName.trim());
        if (applied.targetType) params.set("targetType", applied.targetType);
        if (applied.targetId.trim()) params.set("targetId", applied.targetId.trim());
        if (applied.from) params.set("from", applied.from);
        if (applied.to) params.set("to", applied.to);

        const res = await fetch(`/api/attachments/search?${params}`, { signal });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error?.message ?? `取得に失敗しました (${res.status})`);
        }
        const json = await res.json();
        setResults(json.data ?? []);
        setCount(json.count ?? json.data?.length ?? 0);
        setLimit(json.limit ?? 0);
        setLoading(false);
      } catch (err) {
        // 後発リクエストに置き換えられた古い fetch（abort 済み）は state を触らない。
        // loading も解除しない（最新リクエストが進行中のため）。
        if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
        setError(err instanceof Error ? err.message : "検索に失敗しました");
        setResults([]);
        setLoading(false);
      }
    },
    [applied],
  );

  // 初回 + applied 確定時のみ取得（入力中は再取得しない）。filter 変更で前リクエストを
  // abort し、遅延した古いレスポンスが新しい結果を上書きしないようにする。
  useEffect(() => {
    const controller = new AbortController();
    void fetchResults(controller.signal);
    return () => controller.abort();
  }, [fetchResults]);

  function handleSearch() {
    setApplied({ type, fileName, targetType, targetId, from: dateFrom, to: dateTo });
  }

  function handleReset() {
    setType("");
    setFileName("");
    setTargetType("");
    setTargetId("");
    setDateFrom("");
    setDateTo("");
    setApplied(EMPTY_FILTERS);
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <nav className="mb-4 text-sm text-gray-500 dark:text-gray-400">
        <Link href="/admin" className="hover:text-gray-700 dark:hover:text-gray-300">
          管理
        </Link>
        <span className="mx-2">/</span>
        <span className="text-gray-900 dark:text-gray-100">添付ファイル検索</span>
      </nav>

      <PageHeader
        title="添付ファイル検索"
        description="添付のメタデータ（ファイル名・種別・対象・登録日時）のみを横断検索します。ファイル本体のダウンロードはこの画面では提供しません。"
        // ゴミ箱への入口(画面すっきり化 第1回・2026-10-15)。それまではどこからも行けなかった。
        actions={
          <Link
            href="/admin/attachments/trash"
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            <Trash2 className="h-4 w-4" />
            ゴミ箱（削除した添付）
          </Link>
        }
      />

      {error && (
        <div className="mb-4 rounded-md border border-red-200 dark:border-red-500/20 bg-red-50 dark:bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* Filter bar(第2弾⑦: 共通 FilterPanel=よく使う+詳細条件▾。検索/リセットの適用の仕組みは従来どおり) */}
      <FilterPanel
        primary={
          <>
            <SearchField
              aria-label="ファイル名（部分一致・一覧に出ている名前でも探せます）"
              placeholder="ファイル名で検索（謄本・所有者事項・2026-08-25 など）..."
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSearch();
              }}
            />
            <select
              id="type-filter"
              aria-label="種別"
              value={type}
              onChange={(e) => setType(e.target.value)}
              className="rounded-md border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            >
              <option value="">種別: すべて</option>
              <option value="general">一般</option>
              <option value="registry">謄本</option>
              <option value="referral">反響資料</option>
              <option value="report">査定報告書</option>
            </select>
            <Button onClick={handleSearch}>
              <Search className="h-4 w-4" />
              検索
            </Button>
            <Button variant="secondary" onClick={handleReset}>
              <RotateCcw className="h-4 w-4" />
              リセット
            </Button>
          </>
        }
        advancedCount={
          [applied.targetType, applied.targetId, applied.from, applied.to].filter(
            Boolean,
          ).length
        }
        advanced={
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label htmlFor="target-type-filter" className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1">
                対象種別
              </label>
              <select
                id="target-type-filter"
                value={targetType}
                onChange={(e) => setTargetType(e.target.value)}
                className="block w-full rounded-md border border-gray-300 dark:border-gray-700 px-3 py-2 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500 dark:bg-gray-900 dark:text-gray-100"
              >
                <option value="">すべて</option>
                <option value="property">物件</option>
                <option value="owner">所有者</option>
                <option value="comment">コメント</option>
              </select>
            </div>
            <div>
              <label htmlFor="target-id" className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1">
                対象 ID（任意）
              </label>
              <input
                id="target-id"
                type="text"
                placeholder="対象の ID（UUID）"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSearch();
                }}
                className="block w-full rounded-md border border-gray-300 dark:border-gray-700 px-3 py-2 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500 dark:bg-gray-900 dark:text-gray-100 dark:placeholder:text-gray-500"
              />
            </div>
            <div>
              <label htmlFor="date-from" className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1">
                登録日（開始）
              </label>
              <input
                id="date-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="block w-full rounded-md border border-gray-300 dark:border-gray-700 px-3 py-2 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500 dark:bg-gray-900 dark:text-gray-100"
              />
            </div>
            <div>
              <label htmlFor="date-to" className="block text-xs font-medium text-gray-700 dark:text-gray-200 mb-1">
                登録日（終了）
              </label>
              <input
                id="date-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="block w-full rounded-md border border-gray-300 dark:border-gray-700 px-3 py-2 text-sm shadow-sm focus:border-indigo-500 focus:ring-indigo-500 dark:bg-gray-900 dark:text-gray-100"
              />
            </div>
          </div>
        }
      />

      {/* Table */}
      <div className="overflow-hidden rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 shadow-sm">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-6 w-6 animate-spin text-gray-400 dark:text-gray-500" />
          </div>
        ) : (
          <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
            <thead className="bg-gray-50 dark:bg-gray-800/50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                  登録日時
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                  ファイル名
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                  種別
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                  対象
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-800 bg-white dark:bg-gray-900">
              {results.map((hit) => (
                <tr key={hit.id} className="hover:bg-gray-50 dark:hover:bg-gray-800">
                  <td className="whitespace-nowrap px-4 py-3 text-sm text-gray-500 dark:text-gray-400 font-mono">
                    {formatJaDateTime(hit.createdAt)}
                  </td>
                  <td className="px-4 py-3 text-sm font-medium text-gray-900 dark:text-gray-100 max-w-md truncate">
                    <AttachmentNameCell hit={hit} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-sm">
                    <span className="inline-flex rounded-full bg-gray-100 dark:bg-gray-800 px-2.5 py-0.5 text-xs font-medium text-gray-800 dark:text-gray-200">
                      {TYPE_LABELS[hit.type] ?? hit.type}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-sm text-gray-500 dark:text-gray-400">
                    {TARGET_TYPE_LABELS[hit.targetType] ?? hit.targetType}
                    <span className="text-gray-400 dark:text-gray-500 ml-1">#{hit.targetId.slice(0, 8)}</span>
                  </td>
                </tr>
              ))}
              {results.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-6 py-8 text-center text-sm text-gray-400 dark:text-gray-500">
                    該当する添付が見つかりません。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          </div>
        )}
      </div>

      <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">
        {count} 件
        {limit > 0 && count >= limit && (
          <span className="text-amber-600 dark:text-amber-400">
            （上限 {limit} 件まで表示。条件を絞ってください）
          </span>
        )}
      </p>
    </div>
  );
}

/**
 * ファイル名のセル。行き先がある添付は、名前を押すとその先へ**別タブ**で移動する。
 *
 * ⚠別タブにするのは、せっかくの検索結果を失わせないため（この画面は条件を組み立てて
 *   探す画面で、戻ってきたときに結果が消えていると探し直しになる）。
 * ⚠行き先の無い種別は今までどおり押せない文字のまま（押せそうなのに 404 を作らない）。
 * ⚠この画面はメタデータしか受け取っていない（物件名・住所は API が返さない）ので、
 *   リンクの文字はあくまでファイル名。ここに物件名を足すには API の返却を増やす必要があり、
 *   それは個人情報の出口を増やすことになるので**やらない**。
 */
export function AttachmentNameCell({ hit }: { hit: AttachmentHit }) {
  const name = hitDisplayName(hit);
  const href = attachmentTargetHref(hit.targetType, hit.targetId);
  if (!href) {
    return <span title={name}>{name}</span>;
  }
  const targetLabel = TARGET_TYPE_LABELS[hit.targetType] ?? hit.targetType;
  return (
    <Link
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-indigo-600 dark:text-indigo-400 hover:underline"
      title={`${name}（押すと${targetLabel}のページを別タブで開きます）`}
    >
      {name}
    </Link>
  );
}
