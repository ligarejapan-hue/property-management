"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { makePhotoThumbnail } from "@/lib/photo-thumbnail";
import { PHOTO_THUMBNAIL_FIELD } from "@/lib/photo-thumbnail-rules";
import {
  THUMBNAIL_BACKFILL_KINDS,
  THUMBNAIL_BACKFILL_KIND_LABELS,
  runThumbnailBackfill,
  type BackfillItem,
  type BackfillProgress,
  type ThumbnailBackfillKind,
} from "@/lib/photo-thumbnail-backfill";

type Counts = Record<ThumbnailBackfillKind, number>;

async function fetchCounts(): Promise<Counts> {
  const res = await fetch("/api/admin/photo-thumbnails", { cache: "no-store" });
  if (!res.ok) throw new Error("残りの数を読み込めませんでした");
  return ((await res.json()) as { data: { counts: Counts } }).data.counts;
}

/**
 * すでにある写真の一覧用の小さな写真(サムネイル)を作る(2026-12-03 発注者 案A・管理者だけ)。
 * この画面を開いて「作り始める」を押すと、サムネイルの無い写真を1枚ずつ取ってきて、このブラウザで縮めて保存する。
 * 途中で止めても・閉じても、次は続き(まだ無い写真)から。すでにあるサムネイルは上書きしない。
 */
export default function AdminPhotoThumbnailsPage() {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Partial<Record<ThumbnailBackfillKind, BackfillProgress>>>({});
  const [finished, setFinished] = useState(false);
  const stopRef = useRef(false);

  useEffect(() => {
    fetchCounts().then(setCounts, (e: unknown) => setError(e instanceof Error ? e.message : "読み込みに失敗しました"));
  }, []);

  const start = async () => {
    if (running) return;
    stopRef.current = false;
    setRunning(true);
    setFinished(false);
    setError(null);
    setProgress({});
    try {
      await runThumbnailBackfill({
        listBatch: async (kind, after) => {
          const q = new URLSearchParams({ kind });
          if (after) q.set("after", after);
          const res = await fetch(`/api/admin/photo-thumbnails?${q}`, { cache: "no-store" });
          if (!res.ok) throw new Error("list failed");
          return ((await res.json()) as { data: { items: BackfillItem[] } }).data.items;
        },
        loadOriginal: async (fileUrl) => {
          // サーバーが確かめた保存名から組み立てた /uploads/<key> だけを取りに行く(DB の生の URL は使わない)。
          if (!/^\/uploads\/[A-Za-z0-9/_.-]+$/.test(fileUrl) || fileUrl.includes("..")) return null;
          const res = await fetch(fileUrl, { cache: "no-store" });
          return res.ok ? await res.blob() : null;
        },
        makeThumbnail: makePhotoThumbnail,
        save: async (kind, id, thumbnail) => {
          const fd = new FormData();
          fd.append("kind", kind);
          fd.append("id", id);
          fd.append(PHOTO_THUMBNAIL_FIELD, thumbnail, "thumbnail.jpg");
          const res = await fetch("/api/admin/photo-thumbnails", { method: "POST", body: fd });
          if (!res.ok) throw new Error("save failed");
          return ((await res.json()) as { data: { status: "saved" | "skipped" } }).data.status;
        },
        onProgress: (p) => setProgress((prev) => ({ ...prev, [p.kind]: p })),
        shouldStop: () => stopRef.current,
      });
      setFinished(!stopRef.current);
    } catch (e) {
      setError(e instanceof Error ? e.message : "途中で止まりました");
    } finally {
      setRunning(false);
      fetchCounts().then(setCounts, () => {});
    }
  };

  return (
    <div>
      <PageHeader
        title="写真のサムネイルを作る"
        description="すでにある写真に、一覧で使う小さな写真(サムネイル)を作ります。このブラウザで1枚ずつ作って保存するので、終わるまでこの画面を開いたままにしてください。途中で止めても、次は続きから進みます。作ったあとに上げた写真は、上げたときに自動で作られます。"
      />
      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      <table className="mb-4 w-full max-w-xl text-sm">
        <thead>
          <tr className="border-b border-gray-200 text-left text-gray-500 dark:border-gray-700 dark:text-gray-400">
            <th className="py-1.5 font-normal">種類</th>
            <th className="py-1.5 text-right font-normal">まだ無い</th>
            <th className="py-1.5 text-right font-normal">作った</th>
            <th className="py-1.5 text-right font-normal">作れなかった</th>
          </tr>
        </thead>
        <tbody>
          {THUMBNAIL_BACKFILL_KINDS.map((k) => (
            <tr key={k} className="border-b border-gray-100 dark:border-gray-800">
              <td className="py-1.5">{THUMBNAIL_BACKFILL_KIND_LABELS[k]}</td>
              <td className="py-1.5 text-right tabular-nums">{counts ? counts[k].toLocaleString() : "…"}</td>
              <td className="py-1.5 text-right tabular-nums">{(progress[k]?.saved ?? 0).toLocaleString()}</td>
              <td className="py-1.5 text-right tabular-nums">{(progress[k]?.failed ?? 0).toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center gap-3">
        {running ? (
          <>
            <Button variant="secondary" onClick={() => { stopRef.current = true; }}>止める</Button>
            <span className="text-sm text-gray-600 dark:text-gray-300"><Loader2 className="inline h-4 w-4 animate-spin" /> 作っています(この画面を開いたままにしてください)</span>
          </>
        ) : (
          <Button onClick={() => void start()} disabled={counts === null}>作り始める</Button>
        )}
      </div>
      {finished && (
        <p className="mt-3 text-sm text-gray-700 dark:text-gray-200" role="status">
          最後まで進みました。「作れなかった」写真は、このブラウザで読めない形式(HEIC など)か、元の写真が見つからないものです。一覧では元の写真のまま表示されます。
        </p>
      )}
    </div>
  );
}
