"use client";

/**
 * 画面の動きの改善 P4-2(M21): まとめて送るときの、ファイルごとの進み具合の行。決まりは src/lib/ui/upload-queue.ts。
 * ⚠ファイル名は出さない(何件目と状態だけ)。済んだ行は短く光らせる(視差効果を減らす人には光らせない)。
 */
import { Check, Clock, Loader2, Minus, X } from "lucide-react";
import { UPLOAD_STATUS_LABEL, uploadQueueSummary, type UploadItemStatus } from "@/lib/ui/upload-queue";

const ICON: Record<UploadItemStatus, React.ReactNode> = {
  waiting: <Clock className="h-3.5 w-3.5 text-gray-400" aria-hidden />,
  sending: <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-500 motion-reduce:animate-none" aria-hidden />,
  done: <Check className="h-3.5 w-3.5 text-emerald-600 animate-pm-pop motion-reduce:animate-none" aria-hidden />,
  failed: <X className="h-3.5 w-3.5 text-red-600" aria-hidden />,
  skipped: <Minus className="h-3.5 w-3.5 text-gray-400" aria-hidden />,
};

const TEXT: Record<UploadItemStatus, string> = {
  waiting: "text-gray-500 dark:text-gray-400",
  sending: "text-blue-700 dark:text-blue-300",
  done: "text-emerald-700 dark:text-emerald-300",
  failed: "text-red-700 dark:text-red-300",
  skipped: "text-gray-500 dark:text-gray-400",
};

export function UploadQueue({ queue, unit = "件", className = "" }: {
  queue: readonly UploadItemStatus[] | null;
  /** 「何件目」の数え方(写真は「枚」)。 */
  unit?: "件" | "枚";
  className?: string;
}) {
  if (queue === null || queue.length === 0) return null;
  return (
    <div data-pm-upload-queue className={`rounded-lg border border-gray-200 bg-white p-2 text-xs dark:border-gray-800 dark:bg-gray-900 ${className}`}>
      <p role="status" aria-live="polite" className="mb-1 font-medium text-gray-700 dark:text-gray-200">
        {uploadQueueSummary(queue).replaceAll("件", unit)}
      </p>
      <ol aria-label="ファイルごとの進み具合" className="flex flex-wrap gap-1.5">
        {queue.map((status, i) => (
          <li
            key={i}
            data-status={status}
            className={`inline-flex items-center gap-1 rounded-md border border-gray-200 px-2 py-0.5 dark:border-gray-700 ${TEXT[status]}`}
          >
            {ICON[status]}
            <span>
              {i + 1}
              {unit}目 {UPLOAD_STATUS_LABEL[status]}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
