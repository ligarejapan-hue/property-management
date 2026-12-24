"use client";

import { useState, useEffect, useCallback, useRef, useLayoutEffect } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import FileDropZone from "@/components/ui/file-drop-zone";
import { Button } from "@/components/ui/button";
import {
  Camera,
  Upload,
  Trash2,
  X,
  GripVertical,
  Image,
  Loader2,
  Star,
  Pencil,
  Check,
  Download,
  Link2,
  RotateCcw,
  RotateCw,
} from "lucide-react";
import {
  fetchPhotos,
  deletePhoto,
  updatePhoto,
  uploadFile,
  photosDownloadUrl,
  rotatePhoto,
} from "@/lib/api-client";
import type { RotateDirection } from "@/lib/photo-rotate";
import PhotoSharePanel from "./photo-share-panel";
import { useNotices } from "@/components/notifications/notice-provider";
import { deferDelete, isPendingDelete, subscribePendingDeletes } from "@/lib/ui/deferred-delete";
import { batchLimitError } from "@/lib/photo-share/constants";
import { pruneSelection, selectAllOf, selectedInOrder, toggleSelection } from "@/lib/photo-share/selection";
import { normalizeFileUrl } from "@/lib/url-normalize";
import { SequentialImage } from "@/components/ui/sequential-image";
import { PhotoTabBuildingHint } from "./photo-tab-building-hint";
import { usableThumbnailUrl } from "@/lib/photo-thumbnail-rules";
import { HEIF_ACCEPT_EXTENSIONS, isPhotoCandidate } from "@/lib/heic-photo";
import { useZoomFrom } from "@/hooks/use-zoom-from";
import { useRowSlide } from "@/hooks/use-row-slide";
import { changedSortOrders, moveToIndex } from "@/lib/ui/reorder";
import { useUploadQueue } from "@/hooks/use-upload-queue";
import { UploadQueue } from "@/components/ui/upload-queue";

interface Photo {
  id: string;
  // 互換目的で url / fileUrl の両方を許容（実APIは fileUrl、旧モックは url）
  url?: string | null;
  fileUrl?: string | null;
  thumbnailUrl?: string | null;
  fileName?: string | null;
  caption: string | null;
  sortOrder: number;
  isPrimary?: boolean;
  fileSize?: number | null;
  createdAt: string;
}

const PLACEHOLDER_COLORS = [
  "bg-blue-200",
  "bg-green-200",
  "bg-yellow-200",
  "bg-pink-200",
  "bg-purple-200",
  "bg-iris-200",
  "bg-teal-200",
  "bg-orange-200",
];

function getPlaceholderColor(index: number) {
  return PLACEHOLDER_COLORS[index % PLACEHOLDER_COLORS.length];
}

function formatDate(dateStr: string): string {
  const d = new Date(dateStr);
  return d.toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

/**
 * 表示用に画像URLを取り出す。
 * - 実API は fileUrl（Prisma `PropertyPhoto.fileUrl` フィールド）
 * - 旧モックは url
 * - DB に絶対URL (http://133.117.72.225:3000/uploads/...) が残っているケースは
 *   normalizeFileUrl で同一オリジン相対 (/uploads/...) に変換する
 * - 値が無い場合は空文字を返す（呼び出し側で truthy 判定する）
 */
function getPhotoUrl(photo: Photo): string {
  const raw = photo.fileUrl ?? photo.url ?? "";
  return raw ? normalizeFileUrl(raw) : "";
}

// PCブラウザがファイル選択ダイアログで対応MIMEを正しくフィルタするため、
// 拡張子ではなくMIMEタイプで指定する（棟写真側と同じ書式に揃える）。
const ACCEPTED_PHOTO_TYPES =
  `image/jpeg,image/png,image/webp,image/heic,image/heif,${HEIF_ACCEPT_EXTENSIONS}`;
const MAX_PHOTO_SIZE_MB = 8;

export default function PhotoTab({
  propertyId,
  propertyType,
  building,
  onEditProperty,
}: {
  propertyId: string;
  /** 案内文の出し分け(区分マンションだけ棟の案内) */
  propertyType: string;
  /** 物件編集を開く(編集できないときは渡さない) */
  onEditProperty?: () => void;
  /** 物件が属する棟。案内文から棟写真へ飛ぶリンクに使う（棟が無ければ null） */
  building?: { id: string; name: string } | null;
}) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  // 画面の動きの改善 M36: 消したあと5秒は取り消せる。消すのを待っている写真は画面の外の印で持つ
  //   (タブを移って戻っても出さない・@codex #902 P2)。この画面の印=自分が押したものかの見分け。
  const originRef = useRef({});
  const { toast } = useNotices();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  // 画面の動きの改善 P4-2(M21): まとめて送るとき、1枚ごとに「待ち・送っています・済み・失敗・取りやめ」を出す。
  //   送り方は今のまま(1枚ずつ順に・送れなかったらそこで止める=残りは「取りやめ」)。名前は出さない。
  const { queue: uploadQueue, start: startQueue, mark: markQueue, finish: finishQueue } = useUploadQueue();
  const [reorderMode, setReorderMode] = useState(false);
  // 画面の動きの改善 P4-3(M20): 並び替えモードでは、写真をつかんでほかの写真の上に落とすとその位置へ動かす。
  //   ▲▼ のボタン(キーボード・スマホ)は今のまま残す。並べたあとは新しい位置へ滑らせる(視差効果を減らす人には動かさない)。
  //   保存は今ある1枚ずつの保存で、順番が変わった写真だけ。失敗したら読み直す(▲▼と同じ)。
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const { capture: captureSlide, play: playSlide } = useRowSlide({ grid: true });
  useLayoutEffect(() => {
    playSlide(gridRef.current);
  }, [photos, playSlide]);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<Photo | null>(null);
  // 画面の動きの改善 P4-1(M28): 押した写真の位置から大きくし、閉じると元の位置へ戻してから閉じる(Esc でも閉じる)。
  //   閉じたら押した写真へフォーカスを戻す。視差効果を減らす人には動かさない。
  const { open: openZoom, attachPanel: attachZoomPanel, close: closeZoom } = useZoomFrom(lightboxPhoto !== null, () => setLightboxPhoto(null));
  const [editingCaptionId, setEditingCaptionId] = useState<string | null>(null);
  const [captionDraft, setCaptionDraft] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 選んだ写真(まとめてダウンロード・共有リンク・2026-12-09)。
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [shareOpen, setShareOpen] = useState(false);
  // 画面の動きの改善 M61: 向きを直している写真(1枚ずつ)。押したらその場で90度回し(0.2秒)、保存できたら新しい写真に替える。
  const [rotating, setRotating] = useState<{ id: string; direction: RotateDirection } | null>(null);

  const fetchPhotosData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const json = await fetchPhotos(propertyId);
      const data = (json.data as Photo[])
        .filter((p) => !isPendingDelete(`photo:${p.id}`))
        .sort((a, b) => a.sortOrder - b.sortOrder);
      setPhotos(data);
      // 消えた写真は選択からも外す。
      setSelectedIds((prev) => pruneSelection(prev, data));
    } catch (err) {
      setError(err instanceof Error ? err.message : "取得に失敗しました");
    } finally {
      setLoading(false);
    }
  }, [propertyId]);

  useEffect(() => {
    fetchPhotosData();
  }, [fetchPhotosData]);

  // 前の画面(タブを移る前)で消した写真を戻した・消せなかった → この画面に出すため読み直す。
  useEffect(
    () =>
      subscribePendingDeletes((key, outcome, origin) => {
        if (origin === originRef.current || !key.startsWith("photo:") || outcome === "done") return;
        void fetchPhotosData();
      }),
    [fetchPhotosData],
  );

  // ボタンクリック → 隠しファイル入力を開く
  const handleUploadClick = () => {
    setError(null);
    fileInputRef.current?.click();
  };

  const uploadFiles = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((f) => isPhotoCandidate(f));
      if (imageFiles.length === 0) return;
      setUploading(true);
      setError(null);
      startQueue(imageFiles.length);
      let current = -1;
      try {
        for (const [i, file] of imageFiles.entries()) {
          current = i;
          if (file.size <= 0) {
            setError("空ファイルはアップロードできません");
            markQueue(i, "failed");
            continue;
          }
          if (file.size > MAX_PHOTO_SIZE_MB * 1024 * 1024) {
            setError(
              `${file.name}: ファイルサイズが上限 (${MAX_PHOTO_SIZE_MB}MB) を超えています`,
            );
            markQueue(i, "failed");
            continue;
          }
          markQueue(i, "sending");
          await uploadFile(propertyId, file, "photo");
          markQueue(i, "done");
        }
        current = -1;
        await fetchPhotosData();
      } catch (err) {
        if (current >= 0) markQueue(current, "failed");
        setError(err instanceof Error ? err.message : "アップロードに失敗しました");
      } finally {
        setUploading(false);
        finishQueue();
      }
    },
    [propertyId, fetchPhotosData, startQueue, markQueue, finishQueue],
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    await uploadFiles(files);
  };

  // 画面の動きの改善 M36: 押したら画面から隠し、「元に戻す」の小窓が閉じたら(5秒)本当に消す。
  //   戻したら元の位置へ。消せなかったら戻して知らせる。タブを閉じるときはその場で消す(deferDelete)。
  const handleDelete = (id: string) => {
    setDeleteTargetId(null);
    const index = photos.findIndex((p) => p.id === id);
    const photo = photos[index];
    if (!photo) return;
    setPhotos((prev) => prev.filter((p) => p.id !== id));
    setSelectedIds((prev) => pruneSelection(prev, photos.filter((p) => p.id !== id)));
    const putBack = () => {
      setPhotos((prev) => {
        if (prev.some((p) => p.id === id)) return prev;
        const next = [...prev];
        next.splice(Math.min(index, next.length), 0, photo);
        return next;
      });
    };
    deferDelete({
      key: `photo:${id}`,
      origin: originRef.current,
      run: ({ keepalive }) => deletePhoto(propertyId, id, { keepalive }),
      show: ({ onUndo, onClose }) =>
        toast({ tone: "green", icon: "check", title: "写真を消しました", undo: { label: "元に戻す", onUndo }, onClose }),
      onUndo: putBack,
      // 消えたあとも印は残す(消す前に始まった読み直しが、古い一覧で戻さないように)。
      onFailed: (err) => {
        putBack();
        setError(err instanceof Error ? err.message : "削除に失敗しました");
      },
    });
  };

  const handleMove = async (index: number, direction: "up" | "down") => {
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= photos.length) return;
    const next = [...photos];
    [next[index], next[swapIndex]] = [next[swapIndex], next[index]];
    const reordered = next.map((p, i) => ({ ...p, sortOrder: i }));
    captureSlide(gridRef.current);
    setPhotos(reordered);
    try {
      await Promise.all([
        updatePhoto(propertyId, reordered[index].id, {
          sortOrder: reordered[index].sortOrder,
        }),
        updatePhoto(propertyId, reordered[swapIndex].id, {
          sortOrder: reordered[swapIndex].sortOrder,
        }),
      ]);
    } catch {
      fetchPhotosData();
    }
  };

  /** つかんだ写真を、落とした写真の位置へ動かす。順番が変わった写真だけ保存し直す。 */
  const handleDropOn = async (targetId: string) => {
    const from = photos.findIndex((p) => p.id === dragId);
    const to = photos.findIndex((p) => p.id === targetId);
    setDragId(null);
    setDropId(null);
    if (from < 0 || to < 0 || from === to) return;
    const moved = moveToIndex(photos, from, to);
    const changes = changedSortOrders(moved);
    const reordered = moved.map((p, i) => ({ ...p, sortOrder: i }));
    captureSlide(gridRef.current);
    setPhotos(reordered);
    try {
      await Promise.all(changes.map((c) => updatePhoto(propertyId, c.id, { sortOrder: c.sortOrder })));
    } catch {
      fetchPhotosData();
    }
  };

  const startCaptionEdit = (photo: Photo) => {
    setEditingCaptionId(photo.id);
    setCaptionDraft(photo.caption ?? "");
  };

  const saveCaptionEdit = async (photoId: string) => {
    const trimmed = captionDraft.trim();
    try {
      await updatePhoto(propertyId, photoId, {
        caption: trimmed || null,
      });
      setPhotos((prev) =>
        prev.map((p) =>
          p.id === photoId ? { ...p, caption: trimmed || null } : p,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存に失敗しました");
    } finally {
      setEditingCaptionId(null);
    }
  };

  const handleTogglePrimary = async (photo: Photo) => {
    const newVal = !photo.isPrimary;
    try {
      await updatePhoto(propertyId, photo.id, { isPrimary: newVal });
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

  /** 写真を90度回して保存し直す。失敗したら元の向きへ戻して知らせる(ほかで変わっていたら読み直す)。 */
  const handleRotate = async (photo: Photo, direction: RotateDirection) => {
    if (rotating) return;
    const url = getPhotoUrl(photo);
    if (!url || url.startsWith("/mock/")) return;
    setError(null);
    setRotating({ id: photo.id, direction });
    try {
      const res = await rotatePhoto(propertyId, photo.id, { fileUrl: url, direction });
      const d = res.data;
      if (d) {
        setPhotos((prev) =>
          prev.map((p) =>
            p.id === photo.id ? { ...p, fileUrl: d.fileUrl, url: d.fileUrl, thumbnailUrl: d.thumbnailUrl, fileSize: d.fileSize } : p,
          ),
        );
      } else {
        await fetchPhotosData();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "写真の向きを直せませんでした");
      if ((err as { status?: unknown })?.status === 409 || (err as { code?: unknown })?.code === "CONFLICT") void fetchPhotosData();
    } finally {
      setRotating(null);
    }
  };

  const toggleSelected = (id: string) => setSelectedIds((prev) => toggleSelection(prev, id));
  // 選んだ写真(写真タブの並び順)。
  const selectedPhotos = selectedInOrder(photos, selectedIds);

  /** 選んだ写真をダウンロード。1枚なら写真そのもの、2枚以上は ZIP 1つ(元の大きさ)。 */
  const handleDownload = () => {
    const limit = batchLimitError(selectedPhotos.length, selectedPhotos.reduce((sum, p) => sum + Math.max(0, p.fileSize ?? 0), 0));
    if (limit) {
      setError(limit);
      return;
    }
    setError(null);
    const a = document.createElement("a");
    a.href = photosDownloadUrl(propertyId, selectedPhotos.map((p) => p.id));
    a.download = "";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  // --- Loading state ---
  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-gray-400 dark:text-gray-500" />
        <span className="ml-2 text-sm text-gray-500 dark:text-gray-400">読み込み中...</span>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Inline error (アップロード失敗等) — 全画面置換しないことで再試行可能 */}
      {error && (
        <div className="flex items-start justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
          <span>{error}</span>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={fetchPhotosData}
              className="text-red-700 underline hover:no-underline dark:text-red-300"
            >
              再読み込み
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setError(null)}
              className="text-red-500 hover:text-red-700 dark:text-red-400"
              title="閉じる"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-gray-100">
            <Image className="h-5 w-5" />
            物件写真
            {photos.length > 0 && (
              <span className="text-sm font-normal text-gray-500 dark:text-gray-400">
                ({photos.length})
              </span>
            )}
          </h3>
          <PhotoTabBuildingHint
            propertyType={propertyType}
            building={building ?? null}
            onEditProperty={onEditProperty}
          />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {photos.length > 0 && !reorderMode && (
            <>
              <Button variant="secondary" size="sm" onClick={() => setSelectedIds(selectAllOf(photos))} data-testid="photo-select-all">
                すべて選ぶ
              </Button>
              {selectedIds.size > 0 && (
                <Button variant="secondary" size="sm" onClick={() => setSelectedIds(new Set())} data-testid="photo-select-clear">
                  選択を解除
                </Button>
              )}
            </>
          )}
          {photos.length > 1 && (
            // data-ui=raw: 押すと薄い青に変わる切替(並び替えモード)。合う variant が無い
            <button
              data-ui="raw"
              onClick={() => setReorderMode((prev) => !prev)}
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
          <input
            ref={fileInputRef}
            type="file"
            accept={ACCEPTED_PHOTO_TYPES}
            multiple
            className="hidden"
            onChange={handleFileChange}
          />
          <Button
            variant="primary"
            onClick={handleUploadClick}
            disabled={uploading}
            loading={uploading}
            loadingLabel="アップロード"
          >
            <Upload className="h-4 w-4" />
            アップロード
          </Button>
        </div>
      </div>

      {/* Drop zone */}
      {/* 写真が無いときは大きい枠・あるときは一覧の上の細い帯 */}
      <FileDropZone
        size={photos.length === 0 ? "lg" : "sm"}
        icon={photos.length === 0 ? Camera : Upload}
        accept={ACCEPTED_PHOTO_TYPES}
        multiple
        disabled={uploading}
        title="写真をここにドラッグ＆ドロップ"
        hint={`JPEG / PNG / WebP / HEIC（最大 ${MAX_PHOTO_SIZE_MB}MB）`}
        onFiles={(files) => {
          setError(null);
          void uploadFiles(files);
        }}
      />
      <UploadQueue queue={uploadQueue} unit="枚" />
      <span role="status" className="sr-only">
        {rotating ? "写真の向きを直しています" : ""}
      </span>

      {reorderMode && (
        <p className="text-xs text-gray-500 dark:text-gray-400" data-pm-reorder-hint>
          写真をつかんで、入れたい場所の写真の上で離すと動きます。キーボード・スマホでは各写真の ▲▼ で動かせます。
        </p>
      )}

      {/* Photo grid */}
      {photos.length > 0 && (
        <div ref={gridRef} className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-4">
          {photos.map((photo, index) => {
            const url = getPhotoUrl(photo);
            // /mock/ で始まるレガシーモックURLだけプレースホルダ扱いにし、
            // 実URL (/uploads/... または http(s)://) は normalize 済みの値で <img> を出す。
            // 棟写真と異なり物件写真は過去にモックURLが混ざっているため、
            // /mock/ のみ除外する（=完全に既存写真も表示する）。
            const isPlaceholder = !url || url.startsWith("/mock/");
            return (
              <div
                key={photo.id}
                data-pm-row={photo.id}
                draggable={reorderMode}
                onDragStart={reorderMode ? (e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", photo.id);
                  setDragId(photo.id);
                } : undefined}
                onDragOver={reorderMode && dragId !== null ? (e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dropId !== photo.id) setDropId(photo.id);
                } : undefined}
                onDrop={reorderMode && dragId !== null ? (e) => {
                  e.preventDefault();
                  void handleDropOn(photo.id);
                } : undefined}
                onDragEnd={reorderMode ? () => {
                  setDragId(null);
                  setDropId(null);
                } : undefined}
                className={`group relative overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm transition-shadow hover:shadow-md dark:border-gray-800 dark:bg-gray-900 ${
                  reorderMode ? "cursor-grab active:cursor-grabbing" : ""
                } ${dragId === photo.id ? "opacity-50" : ""} ${
                  dropId === photo.id && dragId !== photo.id ? "ring-2 ring-blue-500 ring-offset-2 dark:ring-offset-gray-950" : ""
                }`}
              >
                {/* Thumbnail */}
                {/* data-ui=raw: 写真の縮小表示(画像そのものが押せる面) */}
                <button
                  data-ui="raw"
                  type="button"
                onClick={(e) => {
                  if (!reorderMode) {
                    openZoom(e.currentTarget);
                    setLightboxPhoto(photo);
                  }
                }}
                  className={`block aspect-square w-full overflow-hidden ${isPlaceholder ? getPlaceholderColor(index) : "bg-gray-100 dark:bg-gray-800"} cursor-pointer`}
                >
                  {!isPlaceholder ? (
                    // 1枚ずつ順番に・画面に近づいてから読む(2026-12-03)。一覧は小さな写真(あれば)、拡大は元の写真。
                    // 向きを直している間は、その向きへ回して見せる(globals.css の .pm-photo-rotate)。
                    //   保存できたら写真の道が替わる=key が替わって回していない新しい写真になる(戻る動きは出ない)。
                    <div
                      key={usableThumbnailUrl(photo.thumbnailUrl) ?? url}
                      className="pm-photo-rotate h-full w-full"
                      data-pm-rotate={rotating?.id === photo.id ? rotating.direction : undefined}
                    >
                      <SequentialImage
                        src={usableThumbnailUrl(photo.thumbnailUrl) ?? url}
                        alt={photo.caption ?? photo.fileName ?? "写真"}
                        wrapperClassName="h-full w-full"
                        className="h-full w-full object-cover transition-transform group-hover:scale-105"
                      />
                    </div>
                  ) : (
                    <div className="flex h-full w-full items-center justify-center">
                      <Camera className="h-10 w-10 text-gray-500/40" />
                    </div>
                  )}
                </button>

                {/* 選ぶ(まとめてダウンロード・共有リンク) */}
                {!reorderMode && (
                  <label className="absolute left-1.5 top-1.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded bg-white/85 shadow backdrop-blur dark:bg-gray-800/85" title="この写真を選ぶ">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(photo.id)}
                      onChange={() => toggleSelected(photo.id)}
                      aria-label={`この写真を選ぶ(${photo.caption ?? "無題"})`}
                      data-testid="photo-select"
                      className="h-4 w-4 cursor-pointer accent-blue-600"
                    />
                  </label>
                )}
                {selectedIds.has(photo.id) && !reorderMode && (
                  <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-lg ring-[3px] ring-inset ring-blue-600" />
                )}

                {/* Primary badge */}
                {photo.isPrimary && (
                  <span className="absolute left-10 top-1.5 flex items-center gap-0.5 rounded-full bg-yellow-400 px-1.5 py-0.5 text-xs font-bold text-yellow-900">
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
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => saveCaptionEdit(photo.id)}
                        title="保存"
                      >
                        <Check className="h-3 w-3" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-start justify-between gap-1">
                      <p
                        className="truncate text-sm font-medium text-gray-800 dark:text-gray-100"
                        title={photo.caption ?? "無題"}
                      >
                        {photo.caption ?? (
                          <span className="text-gray-400 dark:text-gray-500">無題</span>
                        )}
                      </p>
                      {!reorderMode && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => startCaptionEdit(photo)}
                          className="shrink-0 text-gray-300 hover:text-gray-600 dark:text-gray-600 dark:hover:text-gray-300"
                          title="キャプション編集"
                        >
                          <Pencil className="h-3 w-3" />
                        </Button>
                      )}
                    </div>
                  )}
                  <p className="mt-0.5 text-xs text-gray-400 dark:text-gray-500">
                    {formatDate(photo.createdAt)}
                  </p>
                </div>

                {/* Reorder controls */}
                {reorderMode && (
                  <div className="absolute left-1 top-1 flex flex-col gap-1">
                    {/* data-ui=raw: 写真の上に重ねる半透明の小さなつまみ(▲)。合う variant が無い */}
                    <button
                      data-ui="raw"
                      onClick={() => handleMove(index, "up")}
                      disabled={index === 0}
                      className="rounded bg-white/80 p-1 text-xs font-bold text-gray-600 shadow backdrop-blur hover:bg-white disabled:opacity-30 dark:bg-gray-800/80 dark:text-gray-300 dark:hover:bg-gray-700"
                      title="上へ"
                    >
                      ▲
                    </button>
                    {/* data-ui=raw: 写真の上に重ねる半透明の小さなつまみ(▼)。合う variant が無い */}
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
                    {/* data-ui=raw: 写真の上に重ねる丸いつまみ。代表のとき黄の塗りに変わる切替で、合う variant が無い */}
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
                    {!isPlaceholder && (["left", "right"] as const).map((dir) => (
                      // data-ui=raw: 写真の上に重ねる半透明の丸いつまみ(隣の★とそろえる)。合う variant が無い
                      <button
                        key={dir}
                        data-ui="raw"
                        type="button"
                        data-pm-rotate-button={dir}
                        onClick={() => void handleRotate(photo, dir)}
                        disabled={rotating !== null}
                        className="rounded-full bg-white/80 p-1 text-gray-400 shadow backdrop-blur hover:bg-white hover:text-blue-600 disabled:opacity-40 dark:bg-gray-800/80 dark:text-gray-500 dark:hover:bg-gray-700"
                        title={dir === "left" ? "左へ回す" : "右へ回す"}
                        aria-label={dir === "left" ? "左へ回す" : "右へ回す"}
                      >
                        {dir === "left" ? <RotateCcw className="h-3.5 w-3.5" /> : <RotateCw className="h-3.5 w-3.5" />}
                      </button>
                    ))}
                    {/* data-ui=raw: 写真の上に重ねる半透明の丸いつまみ(隣の★とそろえる)。合う variant が無い */}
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
            );
          })}
        </div>
      )}

      {/* 選んだ写真の操作(まとめてダウンロード・共有リンクを作る) */}
      {selectedIds.size > 0 && !reorderMode && (
        <div className="sticky bottom-2 z-10 flex flex-wrap items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 shadow-sm dark:border-blue-500/30 dark:bg-blue-950/60" data-testid="photo-selection-bar">
          <span className="flex-1 text-sm font-bold text-blue-900 dark:text-blue-100">{selectedIds.size}枚を選んでいます</span>
          <Button variant="secondary" onClick={handleDownload} data-testid="photo-download">
            <Download className="h-4 w-4" />
            {selectedIds.size === 1 ? "ダウンロード" : "ダウンロード(ZIP)"}
          </Button>
          <Button variant="primary" onClick={() => setShareOpen(true)} data-testid="photo-share-open">
            <Link2 className="h-4 w-4" />
            共有リンクを作る
          </Button>
          <p className="basis-full text-xs text-gray-600 dark:text-gray-400">1枚だけなら写真そのもの、2枚以上は ZIP 1つで保存します(元の大きさ・1回100枚・合計300MBまで)。</p>
        </div>
      )}

      <PhotoSharePanel
        propertyId={propertyId}
        createOpen={shareOpen}
        onCloseCreate={() => setShareOpen(false)}
        onCreated={() => setSelectedIds(new Set())}
        selected={selectedPhotos.map((p) => {
          const url = getPhotoUrl(p);
          return { id: p.id, src: url && !url.startsWith("/mock/") ? usableThumbnailUrl(p.thumbnailUrl) ?? url : null };
        })}
      />

      {/* Delete confirmation dialog(第3弾⑪: 共通 ConfirmDialog) */}
      {deleteTargetId && (
        <ConfirmDialog
          title="写真を削除しますか？"
          onCancel={() => setDeleteTargetId(null)}
          onConfirm={() => handleDelete(deleteTargetId)}
        />
      )}

      {/* Lightbox modal */}
      {lightboxPhoto && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 animate-pm-backdrop-in motion-reduce:animate-none"
          onClick={closeZoom}
        >
          <div
            ref={attachZoomPanel}
            className="relative mx-4 w-full max-w-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* data-ui=raw: 拡大表示の角に重ねる丸い閉じるつまみ(rounded-full・影付き)。合う variant が無い */}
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
            <div className="overflow-hidden rounded-lg bg-white shadow-2xl dark:bg-gray-900">
              {(() => {
                const url = getPhotoUrl(lightboxPhoto);
                const isReal = !!url && !url.startsWith("/mock/");
                return isReal ? (
                  // 拡大表示は順番待ちを飛ばしてすぐ読む。
                  <SequentialImage
                    priority
                    src={url}
                    alt={lightboxPhoto.caption ?? lightboxPhoto.fileName ?? "写真"}
                    wrapperClassName="w-full"
                    pendingClassName="min-h-[40vh]"
                    className="max-h-[80vh] w-full object-contain"
                  />
                ) : (
                  <div
                    className={`flex aspect-video w-full items-center justify-center ${getPlaceholderColor(
                      photos.findIndex((p) => p.id === lightboxPhoto.id),
                    )}`}
                  >
                    <Camera className="h-20 w-20 text-gray-500/30" />
                  </div>
                );
              })()}
              <div className="p-4">
                <p className="text-base font-medium text-gray-900 dark:text-gray-100">
                  {lightboxPhoto.caption ?? "無題"}
                </p>
                <p className="mt-1 text-sm text-gray-400 dark:text-gray-500">
                  {formatDate(lightboxPhoto.createdAt)}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
