"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getBulkAssessmentLeads, type BulkAssessmentLead } from "@/lib/api-client";

function formatJst(iso: string): string {
  return new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/**
 * 一括査定サイトから物件として入った反響(読むだけ・2026-12-24 発注者承認・案A)。
 * 申込の表には写さない=対応・追客メールは今までどおり物件の画面で行う。行を押すと物件の画面を開く。
 */
export function BulkAssessmentLeads() {
  const [leads, setLeads] = useState<BulkAssessmentLead[] | null>(null);
  const [limit, setLimit] = useState(50);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getBulkAssessmentLeads()
      .then((res) => {
        if (!alive) return;
        setLeads(res.leads);
        setLimit(res.limit);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "読み込めませんでした");
      });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <section className="mt-6" data-bulk-assessment-leads>
      <h3 className="mb-1 text-xs font-semibold text-gray-700 dark:text-gray-200">一括査定サイトからの反響（物件として登録済み）</h3>
      <p className="mb-2 text-xs text-gray-500">
        対応と追客メールは物件の画面で行います。新しい順に{limit}件まで表示します（それより前は
        <Link href="/properties" className="mx-0.5 text-indigo-700 underline underline-offset-2 dark:text-indigo-400">物件一覧</Link>
        の「一括査定サイト」で絞り込めます）。
      </p>
      {error ? (
        <p className="text-xs text-red-600" role="alert">{error}</p>
      ) : leads === null ? (
        <p className="text-xs text-gray-400">読み込み中…</p>
      ) : leads.length === 0 ? (
        <p className="text-xs text-gray-500">一括査定サイトからの反響はまだありません</p>
      ) : (
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {leads.map((l) => (
            <li key={l.propertyId} className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
              <span className="text-gray-500">{formatJst(l.createdAt)}</span>
              <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                {l.siteLabel}
              </span>
              <span className="text-gray-600 dark:text-gray-300">
                {l.location ?? "所在の記入なし"}
                {l.propertyTypeLabel ? `（${l.propertyTypeLabel}）` : ""}
              </span>
              <Link href={`/properties/${l.propertyId}`} className="ml-auto text-indigo-700 underline underline-offset-2 hover:text-indigo-900 dark:text-indigo-400">
                物件の画面を開く
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
