"use client";

import { Button } from "@/components/ui/button";
import { useState, useEffect, useCallback, useRef } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import FileDropZone from "@/components/ui/file-drop-zone";
import {
  Camera,
  Upload,
  Trash2,
  X,
  GripVertical,
  Loader2,
  Star,
  Pencil,
  Check,
} from "lucide-react";
import {
  fetchBuildingPhotos,
  uploadBuildingPhoto,
  deleteBuildingPhoto,
  updateBuildingPhoto,
  type BuildingPhotoData,
} from "@/lib/api-client";
import { normalizeFileUrl } from "@/lib/url-normalize";
import { SequentialImage } from "@/components/ui/sequential-image";
import { usableThumbnailUrl } from "@/lib/photo-thumbnail-rules";
import { HEIF_ACCEPT_EXTENSIONS } from "@/lib/heic-photo";
import { useZoomFrom } from "@/hooks/use-zoom-from";

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

export default function BuildingPhotoTab({
  buildingId,
}: {
  buildingId: string;
}) {
  const [photos, setPhotos] = useState<BuildingPhotoData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [reorderMode, setReorderMode] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<BuildingPhotoData | null>(
    null,
  );
  // 画面の動きの改善 P4-1(M28): 押した写真の位置から大きくし、閉じると元の位置へ戻してから閉じる(Esc でも閉じる)。
  //   閉じたら押した写真へフォーカスを戻す。視差効果を減らす人には動かさない。
  const { open: openZoom, attachPanel: attachZoomPanel, close: closeZoom } = useZoomFrom(lightboxPhoto !== null, () => setLightboxPhoto(null));
  const [editingCaptionId, setEditingCaptionId] = useState<string | null>(null);
  const [captionDraft, setCaptionDraft] = useState("");

  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const json = await fetchBuildingPhotos(buildingId);
      setPhotos(
        (json.data as BuildingPhotoData[]).sort(
          (a, b) => a.sortOrder - b.sortOrder,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "取得に失敗しました");
    } finally {
      setLoading(false);
    }
  }, [buildingId]);

  useEffect(() => {
    load();
  }, [load]);

  // ── Upload ─────────────────────────────────────────────────────────────────

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // Reset so the same file can be selected again
    e.target.value = "";
    await uploadOne(file);
  };

  const uploadOne = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      const json = await uploadBuildingPhoto(buildingId, file);
      setPhotos((prev) =>
        [...prev, json.data as BuildingPhotoData].sort(
          (a, b) => a.sortOrder - b.sortOrder,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "アップロードに失敗しました");
    } finally {
      setUploading(false);
    }
  };

  // ── Delete ─────────────────────────────────────────────────────────────────

  const handleDelete = async (photoId: string) => {
    try {
      await deleteBuildingPhoto(buildingId, photoId);
      setPhotos((prev) => prev.filter((p) => p.id !== photoId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "削除に失敗しました");
    } finally {
      setDeleteTargetId(null);
    }
  };

  // ── Reorder ────────────────────────────────────────────────────────────────

  const handleMove = async (index: number, direction: "up" | "down") => {
    const next = [...photos];
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= next.length) return;
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
    const reordered = next.map((p, i) => ({ ...p, sortOrder: i }));
    setPhotos(reordered);
    // Persist new sort order for the two swapped photos
    try {
      await Promise.all([
        updateBuildingPhoto(buildingId, reordered[index].id, {
          sortOrder: reordered[index].sortOrder,
        }),
        updateBuildingPhoto(buildingId, reordered[swapIndex].id, {
          sortOrder: reordered[swapIndex].sortOrder,
        }),
      ]);
    } catch {
      // Non-critical: reload to sync
      load();
    }
  };

  // ── Caption edit ───────────────────────────────────────────────────────────

  const startCaptionEdit = (photo: BuildingPhotoData) => {
    setEditingCaptionId(photo.id);
    setCaptionDraft(photo.caption ?? "");
  };

  const saveCaptionEdit = async (photoId: string) => {
    try {
      await updateBuildingPhoto(buildingId, photoId, {
        caption: captionDraft.trim() || null,
      });
      setPhotos((prev) =>
        prev.map((p) =>
          p.id === photoId
            ? { ...p, caption: captionDraft.trim() || null }
            : p,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存に失敗しました");
    } finally {
      setEditingCaptionId(null);
    }
  };

  // ── isPrimary ──────────────────────────────────────────────────────────────

  const handleTogglePrimary = async (photo: BuildingPhotoData) => {
    const newVal = !photo.isPrimary;
    try {
      await updateBuildingPhoto(buildingId, photo.id, { isPrimary: newVal });
      setPhotos((prev) =>
        prev.map((p) => ({
          ...p,
          isPrimary: p.id === photo.id ? newVal : newVal ? false : p.isPrimary,
        })),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新に失敗しました");
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-gray-400 dark:text-gray-500" />
        <span className="ml-2 text-sm text-gray-500 dark:text-gray-400">読み込み中...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
        {error}
        {/* data-ui=raw: 注意の枠の中の小さな文字リンク */}
        <button data-ui="raw" onClick={load} className="ml-3 underline hover:no-underline">
          再読み込み
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept={`image/jpeg,image/png,image/webp,image/heic,image/heif,${HEIF_ACCEPT_EXTENSIONS}`}
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Header */}
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-gray-100">
          <Camera className="h-5 w-5 text-gray-500 dark:text-gray-400" />
          棟写真
          {photos.length > 0 && (
            <span className="text-sm font-normal text-gray-500 dark:text-gray-400">
              ({photos.length})
            </span>
          )}
        </h3>
        <div className="flex items-center gap-2">
          {photos.length > 1 && (
            <button
              aria-pressed={reorderMode}
              onClick={() => setReorderMode((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors ${
                reorderMode
                  ? "border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/20 dark:text-blue-300"
                  : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800"
              }`}
            >
              <GripVertical className="h-4 w-4" />
              並び替え
            </button>
          )}
          <Button
            size="sm"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            アップロード
          </Button>
        </div>
      </div>

      {/* 写真が無いときは大きい枠・あるときは一覧の上の細い帯(物件の写真タブと同じ) */}
      <FileDropZone
        size={photos.length === 0 ? "lg" : "sm"}
        icon={photos.length === 0 ? Camera : Upload}
        accept={`image/jpeg,image/png,image/webp,image/heic,image/heif,${HEIF_ACCEPT_EXTENSIONS}`}
        disabled={uploading}
        title={photos.length === 0 ? "棟写真はありません。写真をここにドラッグ＆ドロップ" : "写真をここにドラッグ＆ドロップ"}
        hint="外観・エントランス・館銘板など（JPEG / PNG / WebP / HEIC）"
        onFiles={(files) => void uploadOne(files[0])}
      />

      {/* Photo grid */}
      {photos.length > 0 && (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
          {photos.map((photo, index) => (
            <div
              key={photo.id}
              className="group relative overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm transition-shadow hover:shadow-md dark:border-gray-800 dark:bg-gray-900"
            >
              {/* Thumbnail */}
              {/* data-ui=raw: 写真の縮小表示(画像全体が押せる面) */}
              <button
                data-ui="raw"
                type="button"
                onClick={(e) => {
                  if (!reorderMode) {
                    openZoom(e.currentTarget);
                    setLightboxPhoto(photo);
                  }
                }}
                className="block aspect-square w-full overflow-hidden bg-gray-100 dark:bg-gray-800"
              >
                {/* 1枚ずつ順番に・画面に近づいてから読む(2026-12-03)。一覧は小さな写真(あれば)、拡大は元の写真。 */}
                <SequentialImage
                  src={usableThumbnailUrl(photo.thumbnailUrl) ?? normalizeFileUrl(photo.fileUrl)}
                  alt={photo.caption ?? photo.fileName}
                  wrapperClassName="h-full w-full"
                  className="h-full w-full object-cover transition-transform group-hover:scale-105"
                />
              </button>

              {/* Primary badge */}
              {photo.isPrimary && (
                <span className="absolute left-1.5 top-1.5 flex items-center gap-0.5 rounded-full bg-yellow-400 px-1.5 py-0.5 text-xs font-bold text-yellow-900">
                  <Star className="h-3 w-3 fill-current" />
                  代表
                </span>
              )}

              {/* Caption & date */}
              <div className="p-2">
                {editingCaptionId === photo.id ? (
                  <div className="flex items-center gap-1">
                    <input
                      autoFocus
                      value={captionDraft}
                      onChange={(e) => setCaptionDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") saveCaptionEdit(photo.id);
                        if (e.key === "Escape") setEditingCaptionId(null);
                      }}
                      className="min-w-0 flex-1 rounded border border-blue-400 px-1 py-0.5 text-xs focus:outline-none dark:bg-gray-900 dark:text-gray-100"
                      placeholder="キャプション"
                    />
                    {/* data-ui=raw: アイコンだけの小さな確定ボタン */}
                    <button
                      data-ui="raw"
                      onClick={() => saveCaptionEdit(photo.id)}
                      className="rounded bg-indigo-600 p-0.5 text-white"
                    >
                      <Check className="h-3 w-3" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-1">
                    <p
                      className="truncate text-xs text-gray-700 dark:text-gray-200"
                      title={photo.caption ?? photo.fileName}
                    >
                      {photo.caption || (
                        <span className="text-gray-400 dark:text-gray-500">{photo.fileName}</span>
                      )}
                    </p>
                    {!reorderMode && (
                      // data-ui=raw: アイコンだけの小さな編集ボタン
                      <button
                        data-ui="raw"
                        onClick={() => startCaptionEdit(photo)}
                        className="shrink-0 text-gray-300 hover:text-gray-600 dark:text-gray-600 dark:hover:text-gray-300"
                        title="キャプション編集"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                )}
                <p className="mt-0.5 text-xs text-gray-400 dark:text-gray-500">
                  {formatDate(photo.createdAt)} · {formatSize(photo.fileSize)}
                </p>
              </div>

              {/* Reorder controls */}
              {reorderMode && (
                <div className="absolute left-1 top-1 flex flex-col gap-1">
                  {/* data-ui=raw: 写真の上に重ねた▲▼だけの小さな操作 */}
                  <button
                    data-ui="raw"
                    onClick={() => handleMove(index, "up")}
                    disabled={index === 0}
                    className="rounded bg-white/80 p-1 text-xs font-bold text-gray-600 shadow backdrop-blur hover:bg-white disabled:opacity-30 dark:bg-gray-800/80 dark:text-gray-300 dark:hover:bg-gray-700"
                    title="上へ"
                  >
                    ▲
                  </button>
                  {/* data-ui=raw: 写真の上に重ねた▲▼だけの小さな操作 */}
                  <button
                    data-ui="raw"
                    onClick={() => handleMove(index, "down")}
                    disabled={index === photos.length - 1}
                    className="rounded bg-white/80 p-1 text-xs font-bold text-gray-600 shadow backdrop-blur hover:bg-white disabled:opacity-30 dark:bg-gray-800/80 dark:text-gray-300 dark:hover:bg-gray-700"
                    title="下へ"
                  >
                    ▼
                  </button>
                </div>
              )}

              {/* Action buttons (not in reorder mode) */}
              {!reorderMode && (
                <div className="absolute right-1 top-1 flex flex-col gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                  {/* data-ui=raw: 写真の上に重ねた丸いアイコンだけの操作(星) */}
                  <button
                    data-ui="raw"
                    onClick={() => handleTogglePrimary(photo)}
                    className={`rounded-full p-1 shadow backdrop-blur transition-colors ${
                      photo.isPrimary
                        ? "bg-yellow-400 text-yellow-900"
                        : "bg-white/80 text-gray-400 hover:bg-white hover:text-yellow-500 dark:bg-gray-800/80 dark:text-gray-500 dark:hover:bg-gray-700"
                    }`}
                    title={photo.isPrimary ? "代表解除" : "代表に設定"}
                  >
                    <Star className="h-3.5 w-3.5" />
                  </button>
                  {/* data-ui=raw: 写真の上に重ねた丸いアイコンだけの操作(削除) */}
                  <button
                    data-ui="raw"
                    onClick={() => setDeleteTargetId(photo.id)}
                    className="rounded-full bg-white/80 p-1 text-gray-400 shadow backdrop-blur hover:bg-white hover:text-red-600 dark:bg-gray-800/80 dark:text-gray-500 dark:hover:bg-gray-700"
                    title="削除"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Delete confirmation dialog(第3弾⑪: 共通 ConfirmDialog) */}
      {deleteTargetId && (
        <ConfirmDialog
          title="写真を削除しますか？"
          onCancel={() => setDeleteTargetId(null)}
          onConfirm={() => handleDelete(deleteTargetId)}
        />
      )}

      {/* Lightbox */}
      {lightboxPhoto && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 animate-pm-backdrop-in motion-reduce:animate-none"
          onClick={closeZoom}
        >
          <div
            ref={attachZoomPanel}
            className="relative mx-4 w-full max-w-3xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* data-ui=raw: アイコンだけの閉じる× */}
            <button
              data-ui="raw"
              type="button"
              aria-label="閉じる"
              autoFocus
              onClick={closeZoom}
              className="absolute -right-2 -top-2 z-10 rounded-full bg-white p-1.5 text-gray-600 shadow-lg hover:text-gray-900 dark:bg-gray-800 dark:text-gray-300 dark:hover:text-gray-100"
            >
              <X className="h-5 w-5" />
            </button>
            <div className="overflow-hidden rounded-lg bg-black shadow-2xl">
              {/* 拡大表示は順番待ちを飛ばしてすぐ読む。 */}
              <SequentialImage
                priority
                src={normalizeFileUrl(lightboxPhoto.fileUrl)}
                alt={lightboxPhoto.caption ?? lightboxPhoto.fileName}
                wrapperClassName="w-full"
                pendingClassName="min-h-[40vh]"
                className="max-h-[80vh] w-full object-contain"
              />
            </div>
            <div className="mt-2 px-1">
              <p className="text-sm font-medium text-white">
                {lightboxPhoto.caption || lightboxPhoto.fileName}
              </p>
              <p className="mt-0.5 text-xs text-gray-400 dark:text-gray-500">
                {formatDate(lightboxPhoto.createdAt)} ·{" "}
                {lightboxPhoto.photographer.name} ·{" "}
                {formatSize(lightboxPhoto.fileSize)}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
