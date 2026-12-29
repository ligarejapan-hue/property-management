"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Download, Loader2, Plus } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Pagination } from "@/components/ui/pagination";
import { Field, SelectBox, inputCls, optionsOf } from "@/components/deals/form-parts";
import { dealsApi, downloadDealListXlsx, errorText } from "@/lib/deals/client";
import type { DealListItem } from "@/lib/deals/view";
import { DEAL_BUSINESS_TYPE_LABELS, DEAL_STATUS_LABELS } from "@/lib/deals/constants";
import { formatJstDateTime } from "@/lib/deals/datetime";
import { useReturnSpot } from "@/hooks/use-return-spot";

/** 取引の一覧(設計 §5)。新しい順・50件ずつ。 */
export default function DealsPage() {
  const router = useRouter();
  const [rows, setRows] = useState<DealListItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [businessType, setBusinessType] = useState("");
  const [mine, setMine] = useState(false);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // 「Excel で保存」は、出力の権限がある人にだけ出す(サーバーの返事で決める)。
  const [canExport, setCanExport] = useState(false);

  useEffect(() => {
    // 条件を続けて変えたとき、古い条件の返事が後から来て上書きしないようにする。
    let cancelled = false;
    dealsApi
      .list({ status, businessType, q, page: String(page), ...(mine ? { assignee: "me" } : {}) })
      .then((res) => {
        if (cancelled) return;
        setRows(res.deals);
        setTotal(res.total);
        setCanExport(res.canExport === true);
        setError(null);
      })
      .catch((e) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [status, businessType, q, page, mine]);

  // 今の絞り込みに合う取引を、ページをまたいで全部 Excel で保存する(2026-12-28)。
  const saveXlsx = async () => {
    setSaving(true);
    try {
      await downloadDealListXlsx({ status, businessType, q, ...(mine ? { assignee: "me" } : {}) });
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const lastPage = Math.max(1, Math.ceil(total / 50));
  // 画面の動きの改善 P3-4(M43): 取引を開くときに行の ID と縦の位置だけを覚え、戻ったら位置を戻して光らせる。
  //   絞り込み・ページはこの画面に残らないので、戻った一覧にその取引が無ければ何もしない。
  const rememberRow = useReturnSpot("deals", {
    ready: rows !== null && rows.length > 0,
    rowIds: (rows ?? []).map((r) => r.id),
    requireLink: true,
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="取引"
        description="仲介・買取再販の取引です。取引ごとに資金計画表・事業計画書・業務書類を出せるようになります。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canExport && (
              <Button variant="secondary" onClick={saveXlsx} loading={saving} loadingLabel="作っています…" disabled={rows === null || total === 0} title="今の絞り込みに合う取引を、全部 Excel で保存します">
                <Download className="h-4 w-4" />
                Excel で保存
              </Button>
            )}
            <Button onClick={() => router.push("/deals/new")}>
              <Plus className="h-4 w-4" />
              新しい取引
            </Button>
          </div>
        }
      />

      <div className="grid gap-3 sm:grid-cols-4">
        <Field label="状態">
          <SelectBox label="状態" value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={optionsOf(DEAL_STATUS_LABELS)} allowEmpty />
        </Field>
        <Field label="事業区分">
          <SelectBox label="事業区分" value={businessType} onChange={(v) => { setBusinessType(v); setPage(1); }} options={optionsOf(DEAL_BUSINESS_TYPE_LABELS)} allowEmpty />
        </Field>
        <Field label="物件名・住所・取引番号で探す">
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} maxLength={100} aria-label="物件名・住所・取引番号で探す" className={inputCls} />
        </Field>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <input type="checkbox" checked={mine} onChange={(e) => { setMine(e.target.checked); setPage(1); }} />
          自分の担当だけ
        </label>
      </div>

      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}

      {rows === null ? (
        <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> 読み込み中…</div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">取引はまだありません。「新しい取引」から作れます。</p>
      ) : (
        <div onClickCapture={rememberRow} className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-800">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs text-gray-500 dark:bg-gray-900 dark:text-gray-400">
              <tr>
                <th className="px-3 py-2">取引番号</th>
                <th className="px-3 py-2">物件</th>
                <th className="px-3 py-2">事業区分</th>
                <th className="px-3 py-2">状態</th>
                <th className="px-3 py-2">契約</th>
                <th className="px-3 py-2">決済</th>
                <th className="px-3 py-2">担当</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-pm-row={r.id} className="border-t border-gray-100 dark:border-gray-800">
                  <td className="px-3 py-2 tabular-nums">{r.dealNo}</td>
                  <td className="px-3 py-2">
                    <Link href={`/deals/${r.id}`} className="text-indigo-700 hover:underline dark:text-indigo-400">{r.title}</Link>
                  </td>
                  <td className="px-3 py-2">{DEAL_BUSINESS_TYPE_LABELS[r.businessType as keyof typeof DEAL_BUSINESS_TYPE_LABELS] ?? r.businessType}</td>
                  <td className="px-3 py-2">{DEAL_STATUS_LABELS[r.status as keyof typeof DEAL_STATUS_LABELS] ?? r.status}</td>
                  <td className="px-3 py-2 tabular-nums">{formatJstDateTime(r.contractAt)}</td>
                  <td className="px-3 py-2 tabular-nums">{formatJstDateTime(r.settlementAt)}</td>
                  <td className="px-3 py-2">{r.assigneeName ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {lastPage > 1 && (
        <Pagination
          page={page} totalPages={lastPage} total={total} pageSize={50}
          onPrev={() => setPage((p) => Math.max(1, p - 1))} onNext={() => setPage((p) => Math.min(lastPage, p + 1))}
        />
      )}
    </div>
  );
}
