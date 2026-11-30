"use client";

/**
 * 物件の詳細の「一括査定の会社」(導入ルートの隣・2026-11-30 発注者)。見た目だけの部品。
 * 保存(版番号つきの PATCH)は画面(properties/[id]/page.tsx の BulkAssessmentSiteField)が持つ。
 *
 * ⚠選べるのは導入ルートが「一括査定」で、書ける人のときだけ(サーバーも同じ決まりで断る)。
 *   それ以外は文字だけ出す。導入ルートを一括査定以外に変えると、サーバーが会社を空にする。
 */
import { Loader2 } from "lucide-react";
import { BULK_ASSESSMENT_SITE_LABELS, BULK_ASSESSMENT_SITE_OPTIONS } from "@/lib/property-types";
import { BULK_ASSESSMENT_ROUTE, BULK_ASSESSMENT_SITE_NONE_LABEL } from "@/lib/bulk-assessment-site";

export interface BulkAssessmentSiteFieldProps {
  site: string | null;
  introductionRoute: string | null;
  canWrite: boolean;
  /** 保存中・ほかの人が編集の鍵を持っているとき。 */
  disabled: boolean;
  saving: boolean;
  error: string | null;
  onChange: (value: string | null) => void;
}

export default function BulkAssessmentSiteField({
  site,
  introductionRoute,
  canWrite,
  disabled,
  saving,
  error,
  onChange,
}: BulkAssessmentSiteFieldProps) {
  const isBulk = introductionRoute === BULK_ASSESSMENT_ROUTE;
  const label = site ? (BULK_ASSESSMENT_SITE_LABELS[site] ?? site) : isBulk ? BULK_ASSESSMENT_SITE_NONE_LABEL : "—";

  return (
    <div>
      <dt className="mb-1 text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
        一括査定の会社
      </dt>
      <dd>
        {canWrite && isBulk ? (
          <>
            <select
              aria-label="一括査定の会社"
              value={site ?? ""}
              onChange={(e) => onChange(e.target.value || null)}
              disabled={disabled}
              className="rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none disabled:opacity-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            >
              <option value="">{BULK_ASSESSMENT_SITE_NONE_LABEL}</option>
              {BULK_ASSESSMENT_SITE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            {saving && <Loader2 className="ml-2 inline h-3.5 w-3.5 animate-spin text-gray-400 dark:text-gray-500" />}
            {error && <span className="ml-2 text-xs text-red-600 dark:text-red-400">{error}</span>}
          </>
        ) : (
          <span className="text-sm text-gray-900 dark:text-gray-100">
            {label}
            {canWrite && !isBulk && (
              <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">（導入ルートが一括査定のときに選べます）</span>
            )}
          </span>
        )}
      </dd>
    </div>
  );
}
