"use client";

/**
 * 物件の「間取り・3D」タブ(2026-12-18 発注者)。
 * 第1弾=部屋と間取り図(PanoRoom の PDF)。部屋名は手入力・面積は PDF から読み取る(読めなければ手入力)・
 * 帖数=面積÷1.62 を小数第1位で切り捨て・物件ごとの合計・注記。
 * 第2弾=3D(Polycam・Scaniverse など・GLB/USDZ/PLY/SPZ)。部屋の編集の中で入れる・回して見る・ダウンロード・削除。
 * 写真と動画・公開リンクは続きで足す。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Box,
  Download,
  Eye,
  FileText,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import FileDropZone from "@/components/ui/file-drop-zone";
import { ModalShell } from "@/components/ui/modal-shell";
import { roomsMissingPages } from "@/lib/rooms/auto-pages";
import { centsFromAreaString, centsFromTotalAreaString, displayArea, parseAreaInput, tatamiFromCents } from "@/lib/rooms/area";
import {
  MAX_FLOORPLAN_PDF_BYTES,
  MAX_ROOM_MODEL_BYTES,
  ROOM_AREA_CAUTION,
  ROOM_AREA_SOURCE,
  ROOM_MODEL_ACCEPT,
  ROOM_MODEL_FORMATS,
  ROOM_MODEL_FORMATS_LABEL,
  ROOM_NAME_MAX,
  ROOM_PHOTO_ACCEPT,
  ROOM_VIDEO_ACCEPT,
  ROOM_VIDEO_FORMATS_LABEL,
  MAX_ROOM_PHOTO_BYTES,
  MAX_ROOM_VIDEO_BYTES,
  MAX_MEDIA_PER_ROOM,
  formatBytes,
  roomFileUrl,
} from "@/lib/rooms/constants";
import RoomModelViewer from "@/components/properties/room-model-viewer";
import RoomSharePanel from "@/components/properties/room-share-panel";
import {
  createRoom,
  deleteFloorplan,
  deleteModel,
  deleteRoom,
  deleteRoomMedia,
  mediaKindOf,
  ensureFloorplanPages,
  fetchRooms,
  floorplanFileError,
  modelFileError,
  moveModel,
  reorderRoomMedia,
  reorderRooms,
  updateRoom,
  uploadFloorplan,
  uploadModel,
  uploadRoomPhoto,
  uploadRoomVideo,
  type RoomDto,
  type RoomMediaDto,
  type RoomModelDto,
  type RoomPageDto,
  type RoomsResponse,
} from "@/lib/rooms/client";

const PDF_ACCEPT = "application/pdf,.pdf";
const MODEL_HINT = `${ROOM_MODEL_FORMATS_LABEL} / 1つ ${MAX_ROOM_MODEL_BYTES / 1024 / 1024}MB まで(PLY・SPZ はスプラット表示・USDZ は iPhone/iPad の AR で開く)`;

/** iPhone・iPad(AR Quick Look が使える)か。iPad は「Mac」と名乗ることがあるので、指で触れるかも見る。 */
function isAppleTouchDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function mediaCount(room: RoomDto, kind: "photo" | "video"): number {
  return room.media.filter((m) => m.kind === kind).length;
}

/** 部屋の一覧に出す 3D の札(🧊=形のある 3D・🌐=スプラット)。 */
/** 部屋名の出し方(名前が入っていない部屋)。 */
function roomLabel(name: string): string {
  return name.trim() === "" ? "名前なしの部屋" : name;
}

const MOVE_SELECT_CLASS =
  "min-w-0 max-w-full rounded-md border border-gray-300 bg-white px-2 py-1 text-xs text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100";

function modelChip(m: RoomModelDto): string {
  return `${m.format === "ply" || m.format === "spz" ? "🌐" : "🧊"} 3D(${ROOM_MODEL_FORMATS[m.format].label})`;
}

/**
 * 部屋の「3D」の欄。ファイルを落とした時点で送る(保存ボタンを待たない=大きいため)。
 * readOnly=見るだけ(物件の閲覧だけの人にも出す・@codex #853): 表示・AR・ダウンロードだけで、入れる・消すは出さない。
 */
function RoomModelsSection({
  propertyId,
  room,
  busy,
  onRoom,
  onBusy,
  onError,
  onNotice,
  otherRooms = [],
  readOnly = false,
}: {
  propertyId: string;
  room: RoomDto | null;
  busy: boolean;
  onRoom: (room: RoomDto) => Promise<void>;
  onBusy: (text: string | null) => void;
  onError: (message: string | null) => void;
  /** できたことのお知らせ(「○○へ移しました」)。 */
  onNotice?: (message: string | null) => void;
  /** 3D を移せる先(同じ物件の、この部屋以外の部屋)。 */
  otherRooms?: ReadonlyArray<{ id: string; name: string }>;
  readOnly?: boolean;
}) {
  const models = room?.models ?? [];
  const [moveFileId, setMoveFileId] = useState("");
  const [moveRoomId, setMoveRoomId] = useState("");
  // 選んでいたものが消えた・移ったときは、今あるものの先頭に戻す。
  const moveFile = models.find((m) => m.id === moveFileId) ?? models[0] ?? null;
  const moveTarget = otherRooms.find((r) => r.id === moveRoomId) ?? null;
  const viewable = models.filter((m) => m.format !== "usdz");
  const [shownId, setShownId] = useState<string | null>(viewable[0]?.id ?? null);
  const [progress, setProgress] = useState<{ name: string; sent: number; total: number } | null>(null);
  const [confirmModel, setConfirmModel] = useState<RoomModelDto | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const apple = isAppleTouchDevice();
  const shown = viewable.find((m) => m.id === shownId) ?? null;

  const upload = async (files: File[]) => {
    const file = files[0];
    if (!file || !room) return;
    const err = modelFileError(file);
    onError(err);
    if (err) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setProgress({ name: file.name, sent: 0, total: file.size });
    onBusy("3D を送っています…");
    try {
      const updated = await uploadModel(propertyId, room.id, file, {
        signal: ctrl.signal,
        onProgress: (sent, total) => setProgress({ name: file.name, sent, total }),
      });
      await onRoom(updated);
      const added = updated.models.find((m) => !models.some((old) => old.id === m.id));
      if (added && added.format !== "usdz") setShownId(added.id);
    } catch (e) {
      onError(ctrl.signal.aborted ? "3D を送るのを取り消しました" : e instanceof Error ? e.message : "3D を入れられませんでした");
    } finally {
      abortRef.current = null;
      setProgress(null);
      onBusy(null);
    }
  };

  const remove = async () => {
    if (!room || !confirmModel) return;
    onBusy("3D を削除しています…");
    onError(null);
    try {
      await onRoom(await deleteModel(propertyId, room.id, confirmModel.id));
      if (shownId === confirmModel.id) setShownId(null);
    } catch (e) {
      onError(e instanceof Error ? e.message : "削除できませんでした");
    } finally {
      setConfirmModel(null);
      onBusy(null);
    }
  };

  const move = async () => {
    if (!room || !moveFile || !moveTarget) return;
    onBusy("3D を移しています…");
    onError(null);
    onNotice?.(null);
    try {
      await onRoom(await moveModel(propertyId, room.id, moveFile.id, moveTarget.id));
      if (shownId === moveFile.id) setShownId(null);
      onNotice?.(`「${moveFile.fileName}」を「${roomLabel(moveTarget.name)}」へ移しました`);
      setMoveFileId("");
      setMoveRoomId("");
    } catch (e) {
      onError(e instanceof Error ? e.message : "移せませんでした");
    } finally {
      onBusy(null);
    }
  };

  return (
    <div className={readOnly ? "" : "border-t border-gray-200 pt-3 dark:border-gray-700"}>
      {!readOnly && <span className="mb-2 block text-xs font-bold text-gray-700 dark:text-gray-300">3D(Polycam・Scaniverse など)</span>}
      {!room ? (
        <p className="text-xs text-gray-500 dark:text-gray-400">部屋を一度保存すると、3D を入れられます。</p>
      ) : (
        <div className="space-y-2">
          {shown && <RoomModelViewer key={shown.id} url={roomFileUrl(propertyId, shown.id)} format={shown.format as "glb" | "ply" | "spz"} />}
          {models.length > 0 && (
            <ul className="divide-y divide-gray-100 rounded-md border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
              {models.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                  <Box className="h-4 w-4 shrink-0 text-gray-500" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">
                    {m.fileName}
                    <span className="ml-2 text-gray-500 dark:text-gray-400">
                      {ROOM_MODEL_FORMATS[m.format].label}・{formatBytes(m.fileSize)}
                    </span>
                  </span>
                  {m.format === "usdz" ? (
                    apple ? (
                      <a
                        rel="ar"
                        href={roomFileUrl(propertyId, m.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800"
                      >
                        {/* AR Quick Look は「a rel=ar」の中に画像が1つ要る */}
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="" width={1} height={1} />
                        AR で見る
                      </a>
                    ) : (
                      <span className="text-gray-500 dark:text-gray-400">iPhone・iPad で開くと AR で見られます</span>
                    )
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setShownId(m.id)}
                      disabled={shown?.id === m.id}
                    >
                      <Eye className="h-3.5 w-3.5" aria-hidden />
                      {shown?.id === m.id ? "表示中" : "表示"}
                    </Button>
                  )}
                  <a
                    href={roomFileUrl(propertyId, m.id, { download: true })}
                    className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1 hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />ダウンロード
                  </a>
                  {!readOnly && (
                    <Button variant="secondary" size="sm" className="text-red-700 dark:text-red-300" onClick={() => setConfirmModel(m)} disabled={busy}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />削除
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!readOnly && models.length > 0 && otherRooms.length > 0 && (
            <div className="rounded-md border border-gray-200 px-3 py-2 text-xs dark:border-gray-700">
              <span className="mb-1 block font-bold text-gray-700 dark:text-gray-300">3D を別の部屋へ移す</span>
              <p className="mb-2 text-gray-500 dark:text-gray-400">違う部屋に入れてしまったときに使います(同じ物件の部屋だけ)。</p>
              <div className="flex flex-wrap items-center gap-2">
                {models.length > 1 && (
                  <select
                    aria-label="移す 3D"
                    className={MOVE_SELECT_CLASS}
                    value={moveFile?.id ?? ""}
                    onChange={(e) => setMoveFileId(e.target.value)}
                    disabled={busy}
                  >
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.fileName}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  aria-label="移し先の部屋"
                  className={MOVE_SELECT_CLASS}
                  value={moveTarget?.id ?? ""}
                  onChange={(e) => setMoveRoomId(e.target.value)}
                  disabled={busy}
                >
                  <option value="">移し先の部屋を選ぶ</option>
                  {otherRooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {roomLabel(r.name)}
                    </option>
                  ))}
                </select>
                <Button variant="secondary" size="sm" onClick={() => void move()} disabled={busy || !moveFile || !moveTarget}>
                  移す
                </Button>
              </div>
            </div>
          )}
          {readOnly ? null : progress ? (
            <div className="rounded-md border border-gray-200 px-3 py-2 text-xs dark:border-gray-700" role="status">
              <div className="flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  「{progress.name}」を送っています {formatBytes(progress.sent)} / {formatBytes(progress.total)}(
                  {Math.floor((progress.sent / Math.max(1, progress.total)) * 100)}%)
                </span>
                <Button variant="secondary" size="sm" onClick={() => abortRef.current?.abort()}>
                  <X className="h-3.5 w-3.5" aria-hidden />取り消す
                </Button>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded bg-gray-100 dark:bg-gray-800">
                <div className="h-full bg-teal-600" style={{ width: `${(progress.sent / Math.max(1, progress.total)) * 100}%` }} />
              </div>
            </div>
          ) : (
            <FileDropZone
              size="sm"
              icon={Box}
              accept={ROOM_MODEL_ACCEPT}
              disabled={busy}
              title="3D をここにドラッグ＆ドロップ(入れるとすぐ送ります)"
              hint={MODEL_HINT}
              onFiles={(files) => void upload(files)}
              onNoneAccepted={() => onError(`入れられない形式です。対応している形式: ${ROOM_MODEL_FORMATS_LABEL}`)}
            />
          )}
        </div>
      )}
      {confirmModel && (
        <ConfirmDialog
          title="3D を削除しますか?"
          message={`「${confirmModel.fileName}」を消します。この操作は取り消せません。`}
          busy={busy}
          onCancel={() => setConfirmModel(null)}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}
const PDF_HINT = `PanoRoom で書き出した PDF(複数ページ可・1つ ${MAX_FLOORPLAN_PDF_BYTES / 1024 / 1024}MB まで)`;

function areaLabel(areaSqm: string | null): { area: string; tatami: string } | null {
  const cents = centsFromAreaString(areaSqm);
  return cents === null ? null : { area: `${displayArea(cents)}㎡`, tatami: `${tatamiFromCents(cents)}帖` };
}

function failedPagesMessage(pages: number[]): string | null {
  if (pages.length === 0) return null;
  return `${pages.join("・")}ページ目の表示用の画像を作れませんでした。部屋の「編集」から作り直せます(元の PDF は保存済みです)。`;
}

function SourceTag({ source }: { source: string | null }) {
  if (source === ROOM_AREA_SOURCE.pdf) {
    return <span className="rounded-full border border-teal-600 px-1.5 text-[11px] text-teal-700 dark:border-teal-400 dark:text-teal-300">PDFから読み取り</span>;
  }
  if (source === ROOM_AREA_SOURCE.manual) {
    return <span className="rounded-full border border-amber-600 px-1.5 text-[11px] text-amber-700 dark:border-amber-400 dark:text-amber-300">手で入力</span>;
  }
  return null;
}

function PageThumb({
  propertyId,
  page,
  onOpen,
  className = "",
}: {
  propertyId: string;
  page: RoomPageDto;
  onOpen: () => void;
  className?: string;
}) {
  return (
    // data-ui=raw: 間取り図の縮小表示(画像そのものが押せる面)
    <button
      type="button"
      data-ui="raw"
      onClick={onOpen}
      className={`flex items-center justify-center overflow-hidden rounded-md border border-gray-200 bg-white dark:border-gray-700 ${className}`}
      aria-label={`${page.pageNo}ページ目を大きく見る`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 認可つきの道の画像(next/image の最適化は通さない) */}
      <img
        src={roomFileUrl(propertyId, page.id, { thumb: page.hasThumb })}
        alt={`間取り図 ${page.pageNo}ページ目`}
        width={page.width ?? undefined}
        height={page.height ?? undefined}
        loading="lazy"
        className="h-full w-full object-contain"
      />
    </button>
  );
}

type Viewer = { room: RoomDto; index: number };

function PageViewer({ propertyId, viewer, onClose }: { propertyId: string; viewer: Viewer; onClose: () => void }) {
  const pages = viewer.room.floorplan?.pages ?? [];
  const [index, setIndex] = useState(viewer.index);
  const [zoom, setZoom] = useState(1);
  const page = pages[index];
  if (!page) return null;
  return (
    <ModalShell
      size="xl"
      title={`${viewer.room.name || "部屋名が未入力"} の間取り図(${page.pageNo} / ${pages.length}ページ)`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" size="sm" onClick={() => setZoom((z) => Math.max(1, z / 1.5))} disabled={zoom <= 1}>
            <ZoomOut className="h-4 w-4" aria-hidden />縮小
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setZoom((z) => Math.min(6, z * 1.5))} disabled={zoom >= 6}>
            <ZoomIn className="h-4 w-4" aria-hidden />拡大
          </Button>
          {pages.length > 1 && (
            <>
              <Button variant="secondary" size="sm" onClick={() => { setIndex((i) => Math.max(0, i - 1)); setZoom(1); }} disabled={index === 0}>前のページ</Button>
              <Button variant="secondary" size="sm" onClick={() => { setIndex((i) => Math.min(pages.length - 1, i + 1)); setZoom(1); }} disabled={index === pages.length - 1}>次のページ</Button>
            </>
          )}
          <Button variant="primary" size="sm" onClick={onClose}>閉じる</Button>
        </>
      }
    >
      <div className="max-h-[70vh] overflow-auto rounded-md bg-white" style={{ touchAction: "pan-x pan-y pinch-zoom" }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- 認可つきの道の画像 */}
        <img
          src={roomFileUrl(propertyId, page.id)}
          alt={`間取り図 ${page.pageNo}ページ目`}
          width={page.width ?? undefined}
          height={page.height ?? undefined}
          style={{ width: `${zoom * 100}%`, maxWidth: "none", height: "auto" }}
          className="mx-auto block"
        />
      </div>
    </ModalShell>
  );
}

type EditTarget = { mode: "create" } | { mode: "edit"; room: RoomDto };

const MEDIA_ACCEPT = `${ROOM_PHOTO_ACCEPT},${ROOM_VIDEO_ACCEPT}`;
const MEDIA_HINT = `写真 1枚 ${MAX_ROOM_PHOTO_BYTES / 1024 / 1024}MB・動画(${ROOM_VIDEO_FORMATS_LABEL})1つ ${MAX_ROOM_VIDEO_BYTES / 1024 / 1024}MB まで・合わせて 1部屋 ${MAX_MEDIA_PER_ROOM}個まで(いくつでもまとめて入れられます)`;

/** 写真・動画を大きく見る(前へ・次へ)。 */
function MediaViewer({
  propertyId,
  items,
  index,
  onIndex,
  onClose,
}: {
  propertyId: string;
  items: RoomMediaDto[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
}) {
  const item = items[index];
  if (!item) return null;
  return (
    <ModalShell
      size="lg"
      title={`${item.kind === "photo" ? "写真" : "動画"}(${index + 1}/${items.length})`}
      onClose={onClose}
      footer={
        <>
          <a
            href={roomFileUrl(propertyId, item.id, { download: true })}
            className="mr-auto inline-flex items-center gap-1 rounded-md border border-gray-300 px-3 py-1.5 text-xs hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800"
          >
            <Download className="h-3.5 w-3.5" aria-hidden />ダウンロード
          </a>
          <Button variant="secondary" onClick={() => onIndex(index - 1)} disabled={index === 0} aria-label="前へ">
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </Button>
          <Button variant="secondary" onClick={() => onIndex(index + 1)} disabled={index === items.length - 1} aria-label="次へ">
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Button>
          <Button variant="secondary" onClick={onClose}>閉じる</Button>
        </>
      }
    >
      <div className="flex max-h-[70vh] items-center justify-center bg-gray-100 dark:bg-gray-800">
        {item.kind === "photo" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={roomFileUrl(propertyId, item.id)} alt="" className="max-h-[70vh] max-w-full object-contain" />
        ) : (
          <video key={item.id} src={roomFileUrl(propertyId, item.id)} controls playsInline className="max-h-[70vh] max-w-full" />
        )}
      </div>
      {item.kind === "video" && (
        <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
          再生できないとき(iPhone の高画質 HEVC など、パソコンのブラウザが対応していない動画)は、ダウンロードして見てください。
        </p>
      )}
    </ModalShell>
  );
}

/**
 * 部屋の「写真・動画」の欄(第3弾)。上から順に、公開ページにもこの順で並ぶ。
 * readOnly=見るだけ(物件の閲覧だけの人)。入れる・消す・並べ替えは編集の権限。
 */
function RoomMediaSection({
  propertyId,
  room,
  busy,
  onRoom,
  onBusy,
  onError,
  readOnly = false,
}: {
  propertyId: string;
  room: RoomDto | null;
  busy: boolean;
  onRoom: (room: RoomDto) => Promise<void>;
  onBusy: (text: string | null) => void;
  onError: (message: string | null) => void;
  readOnly?: boolean;
}) {
  const media = room?.media ?? [];
  const [open, setOpen] = useState<number | null>(null);
  const [progress, setProgress] = useState<{ name: string; sent: number; total: number; left: number } | null>(null);
  const [confirmItem, setConfirmItem] = useState<RoomMediaDto | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const upload = async (files: File[]) => {
    if (!room || files.length === 0) return;
    onError(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    onBusy("写真・動画を送っています…");
    const failed: string[] = [];
    let latest: RoomDto | null = null;
    try {
      for (const [i, file] of files.entries()) {
        if (ctrl.signal.aborted) break;
        const left = files.length - i - 1;
        setProgress({ name: file.name, sent: 0, total: file.size, left });
        const kind = mediaKindOf(file);
        try {
          if (kind === "photo") latest = await uploadRoomPhoto(propertyId, room.id, file);
          else if (kind === "video") {
            latest = await uploadRoomVideo(propertyId, room.id, file, {
              signal: ctrl.signal,
              onProgress: (sent, total) => setProgress({ name: file.name, sent, total, left }),
            });
          } else failed.push(`「${file.name}」は写真・動画ではありません`);
        } catch (e) {
          if (ctrl.signal.aborted) break;
          failed.push(`「${file.name}」: ${e instanceof Error ? e.message : "入れられませんでした"}`);
        }
      }
      if (latest) await onRoom(latest);
      if (ctrl.signal.aborted) failed.push("送るのを取り消しました(取り消す前に送り終えたものは入っています)");
      onError(failed.length > 0 ? failed.join("\n") : null);
    } finally {
      abortRef.current = null;
      setProgress(null);
      onBusy(null);
    }
  };

  const move = async (index: number, delta: number) => {
    if (!room) return;
    const next = [...media];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    onBusy("並び順を保存しています…");
    onError(null);
    try {
      await onRoom(await reorderRoomMedia(propertyId, room.id, next.map((m) => m.id)));
    } catch (e) {
      onError(e instanceof Error ? e.message : "並び順を保存できませんでした");
    } finally {
      onBusy(null);
    }
  };

  const remove = async () => {
    if (!room || !confirmItem) return;
    onBusy("削除しています…");
    onError(null);
    try {
      await onRoom(await deleteRoomMedia(propertyId, room.id, confirmItem));
    } catch (e) {
      onError(e instanceof Error ? e.message : "削除できませんでした");
    } finally {
      setConfirmItem(null);
      onBusy(null);
    }
  };

  return (
    <div className={readOnly ? "" : "border-t border-gray-200 pt-3 dark:border-gray-700"}>
      <span className="mb-2 block text-xs font-bold text-gray-700 dark:text-gray-300">写真・動画(上から順に公開ページに並びます)</span>
      {!room ? (
        <p className="text-xs text-gray-500 dark:text-gray-400">部屋を一度保存すると、写真・動画を入れられます。</p>
      ) : (
        <div className="space-y-2">
          {media.length === 0 && readOnly && <p className="text-xs text-gray-500 dark:text-gray-400">写真・動画はありません。</p>}
          {media.length > 0 && (
            <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {media.map((m, i) => (
                <li key={m.id} className="space-y-1">
                  {/* data-ui=raw: 写真・動画の縮小表示(画像そのものが押せる面) */}
                  <button
                    type="button"
                    data-ui="raw"
                    onClick={() => setOpen(i)}
                    className="relative block aspect-square w-full overflow-hidden rounded-md border border-gray-200 bg-gray-100 dark:border-gray-700 dark:bg-gray-800"
                    aria-label={`${i + 1}番目の${m.kind === "photo" ? "写真" : "動画"}を大きく見る`}
                  >
                    {m.kind === "photo" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={roomFileUrl(propertyId, m.id, { thumb: m.hasThumb })} alt="" loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <>
                        <video src={`${roomFileUrl(propertyId, m.id)}#t=0.1`} preload="metadata" muted playsInline className="h-full w-full object-cover" />
                        <span className="absolute inset-0 flex items-center justify-center">
                          <Play className="h-8 w-8 rounded-full bg-black/50 p-1.5 text-white" aria-hidden />
                        </span>
                      </>
                    )}
                    <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[11px] text-white">{i + 1}</span>
                  </button>
                  {!readOnly && (
                    <div className="flex justify-center gap-1">
                      <Button variant="secondary" size="sm" onClick={() => void move(i, -1)} disabled={busy || i === 0} aria-label="前へ">
                        <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => void move(i, 1)} disabled={busy || i === media.length - 1} aria-label="後ろへ">
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                      <Button variant="secondary" size="sm" className="text-red-700 dark:text-red-300" onClick={() => setConfirmItem(m)} disabled={busy} aria-label="削除">
                        <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!readOnly &&
            (progress ? (
              <div className="rounded-md border border-gray-200 px-3 py-2 text-xs dark:border-gray-700" role="status">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">
                    「{progress.name}」を送っています {formatBytes(progress.sent)} / {formatBytes(progress.total)}
                    {progress.left > 0 ? `(あと ${progress.left}つ)` : ""}
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => abortRef.current?.abort()}>
                    <X className="h-3.5 w-3.5" aria-hidden />取り消す
                  </Button>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded bg-gray-100 dark:bg-gray-800">
                  <div className="h-full bg-teal-600" style={{ width: `${(progress.sent / Math.max(1, progress.total)) * 100}%` }} />
                </div>
              </div>
            ) : (
              <FileDropZone
                size="sm"
                icon={ImageIcon}
                accept={MEDIA_ACCEPT}
                multiple
                disabled={busy}
                title="写真・動画をここにドラッグ＆ドロップ(入れるとすぐ送ります)"
                hint={MEDIA_HINT}
                onFiles={(files) => void upload(files)}
                onNoneAccepted={() => onError(`写真(JPEG・PNG・WebP・HEIC)か動画(${ROOM_VIDEO_FORMATS_LABEL})を選んでください`)}
              />
            ))}
        </div>
      )}
      {open !== null && (
        <MediaViewer propertyId={propertyId} items={media} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />
      )}
      {confirmItem && (
        <ConfirmDialog
          title={`${confirmItem.kind === "photo" ? "写真" : "動画"}を削除しますか?`}
          message={`「${confirmItem.fileName}」を消します。この操作は取り消せません。`}
          busy={busy}
          onCancel={() => setConfirmItem(null)}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}

/** 部屋の 3D・写真・動画を見るだけの小窓(編集の権限が無い人も開ける)。 */
function RoomViewDialog({ propertyId, room, onClose }: { propertyId: string; room: RoomDto; onClose: () => void }) {
  return (
    <ModalShell
      size="lg"
      title={`${room.name || "部屋名が未入力"}の 3D・写真・動画`}
      onClose={onClose}
      footer={<Button variant="secondary" onClick={onClose}>閉じる</Button>}
    >
      <div className="space-y-4">
        {room.models.length > 0 && (
          <RoomModelsSection
            propertyId={propertyId}
            room={room}
            busy={false}
            readOnly
            onRoom={async () => {}}
            onBusy={() => {}}
            onError={() => {}}
          />
        )}
        {room.media.length > 0 && (
          <RoomMediaSection
            propertyId={propertyId}
            room={room}
            busy={false}
            readOnly
            onRoom={async () => {}}
            onBusy={() => {}}
            onError={() => {}}
          />
        )}
      </div>
    </ModalShell>
  );
}

function RoomEditDialog({
  propertyId,
  target,
  onClose,
  onChanged,
  onOpenPage,
  rooms,
}: {
  propertyId: string;
  target: EditTarget;
  /** この物件の部屋(3D の移し先を選ぶ)。 */
  rooms: ReadonlyArray<RoomDto>;
  onClose: () => void;
  onChanged: () => Promise<void>;
  onOpenPage: (room: RoomDto, index: number) => void;
}) {
  const initial = target.mode === "edit" ? target.room : null;
  const [room, setRoom] = useState<RoomDto | null>(initial);
  const [name, setName] = useState(initial?.name ?? "");
  const [area, setArea] = useState(initial?.areaSqm ? displayArea(centsFromAreaString(initial.areaSqm) ?? 0) : "");
  const [newPdf, setNewPdf] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"room" | "floorplan" | null>(null);

  const parsed = parseAreaInput(area);
  const preview = parsed.ok && parsed.cents !== null ? `${tatamiFromCents(parsed.cents)}帖` : null;
  const savedCents = centsFromAreaString(room?.areaSqm ?? null);
  const areaChanged = parsed.ok && parsed.cents !== savedCents;
  const candidates = room?.floorplan?.areaCandidates ?? [];
  const missingPages = room?.floorplan ? room.floorplan.pageCount - room.floorplan.pages.length : 0;

  const applyRoom = (r: RoomDto) => {
    setRoom(r);
    setArea(r.areaSqm ? displayArea(centsFromAreaString(r.areaSqm) ?? 0) : "");
  };

  const pickPdf = (files: File[]) => {
    const f = files[0];
    if (!f) return;
    const err = floorplanFileError(f);
    setError(err);
    setNewPdf(err ? null : f);
  };

  const save = async () => {
    setError(null);
    setNotice(null);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if ([...name.trim()].length > ROOM_NAME_MAX) {
      setError(`部屋名は${ROOM_NAME_MAX}文字までです`);
      return;
    }
    setBusy("保存しています…");
    try {
      let current = room;
      if (!current) {
        current = await createRoom(propertyId, {
          name: name.trim(),
          ...(parsed.cents !== null ? { areaSqm: displayArea(parsed.cents) } : {}),
        });
      } else if (name.trim() !== current.name || areaChanged) {
        current = await updateRoom(propertyId, current.id, {
          ...(name.trim() !== current.name ? { name: name.trim() } : {}),
          ...(areaChanged ? { areaSqm: parsed.cents === null ? null : displayArea(parsed.cents) } : {}),
        });
      }
      // 部屋の保存はここで済んだ。PDF の段で失敗しても、もう一度押したときに部屋を二重に作らない・古い値と比べない。
      applyRoom(current);
      let failed: number[] = [];
      if (newPdf) {
        setBusy("間取り図の PDF を読み取っています…");
        const result = await uploadFloorplan(propertyId, current.id, newPdf);
        current = result.room;
        failed = result.failedPages;
      }
      await onChanged();
      const msg = failedPagesMessage(failed);
      if (msg) {
        applyRoom(current);
        setNewPdf(null);
        setNotice(msg);
      } else {
        onClose();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存できませんでした");
      await onChanged();
    } finally {
      setBusy(null);
    }
  };

  const pickCandidate = async (value: string) => {
    if (!room) return;
    setBusy("面積を直しています…");
    setError(null);
    try {
      applyRoom(await updateRoom(propertyId, room.id, { areaFromPdf: value }));
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "直せませんでした");
    } finally {
      setBusy(null);
    }
  };

  const rebuildPages = async () => {
    if (!room) return;
    setBusy("ページの画像を作っています…");
    setError(null);
    try {
      const failed = await ensureFloorplanPages(propertyId, room);
      await onChanged();
      const fresh = (await fetchRooms(propertyId)).rooms.find((r) => r.id === room.id);
      if (fresh) applyRoom(fresh);
      setNotice(failedPagesMessage(failed));
    } catch (e) {
      setError(e instanceof Error ? e.message : "作れませんでした");
    } finally {
      setBusy(null);
    }
  };

  const doDelete = async () => {
    if (!room || !confirm) return;
    setBusy("削除しています…");
    setError(null);
    try {
      if (confirm === "room") {
        await deleteRoom(propertyId, room.id);
        await onChanged();
        onClose();
        return;
      }
      applyRoom(await deleteFloorplan(propertyId, room.id));
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "削除できませんでした");
    } finally {
      setConfirm(null);
      setBusy(null);
    }
  };

  const fp = room?.floorplan ?? null;
  return (
    <>
      <ModalShell
        size="lg"
        title={room ? "部屋を編集" : "部屋を足す"}
        onClose={busy ? undefined : onClose}
        footer={
          <>
            {room && (
              <Button variant="secondary" className="mr-auto text-red-700 dark:text-red-300" onClick={() => setConfirm("room")} disabled={!!busy}>
                <Trash2 className="h-4 w-4" aria-hidden />この部屋を削除
              </Button>
            )}
            <Button variant="secondary" onClick={onClose} disabled={!!busy}>やめる</Button>
            <Button variant="primary" onClick={() => void save()} disabled={!!busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}保存
            </Button>
          </>
        }
      >
        <div className="space-y-4 text-sm">
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-gray-700 dark:text-gray-300">部屋名(例: LDK・洋室1)</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={ROOM_NAME_MAX * 2}
              className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-900"
              placeholder="LDK"
            />
          </label>

          <div>
            <span className="mb-1 block text-xs font-bold text-gray-700 dark:text-gray-300">面積</span>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={area}
                onChange={(e) => setArea(e.target.value)}
                inputMode="decimal"
                className="w-28 rounded-md border border-gray-300 bg-white px-3 py-2 dark:border-gray-700 dark:bg-gray-900"
                placeholder="22.95"
                aria-label="面積(㎡)"
              />
              <span>㎡</span>
              {preview && <span className="font-bold">→ {preview}</span>}
              <span className="text-xs text-gray-500 dark:text-gray-400">(1.62㎡=1帖・小数第1位で切り捨て)</span>
            </div>
            {!parsed.ok && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{parsed.error}</p>}
            {room && (
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {room.areaSource === ROOM_AREA_SOURCE.pdf && "PDF から読み取った値です。直すと「手で入力」に変わります。"}
                {room.areaSource === ROOM_AREA_SOURCE.manual && "手で入れた値です。"}
                {!room.areaSource && fp && candidates.length === 0 && "PDF から面積を読み取れませんでした。手で入れてください。"}
              </p>
            )}
            {candidates.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1 text-xs">
                <span className="text-gray-600 dark:text-gray-400">PDF から読み取った値:</span>
                {candidates.map((c) => {
                  const active = room?.areaSource === ROOM_AREA_SOURCE.pdf && room.areaSqm === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={active}
                      disabled={!!busy || active}
                      onClick={() => void pickCandidate(c)}
                      className={`rounded-full border px-2 py-0.5 ${active ? "border-teal-600 bg-teal-50 font-bold text-teal-800 dark:bg-teal-950 dark:text-teal-200" : "border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-800"}`}
                    >
                      {displayArea(centsFromAreaString(c) ?? 0)}㎡{active ? "(使用中)" : "を使う"}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="border-t border-gray-200 pt-3 dark:border-gray-700">
            <span className="mb-2 block text-xs font-bold text-gray-700 dark:text-gray-300">間取り図(PanoRoom の PDF)</span>
            {fp && (
              <div className="mb-2 space-y-2">
                {fp.pages.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {fp.pages.map((p, i) => (
                      <PageThumb key={p.id} propertyId={propertyId} page={p} onOpen={() => room && onOpenPage(room, i)} className="h-24 w-32" />
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <a
                    href={roomFileUrl(propertyId, fp.id, { download: true })}
                    className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-3 py-1.5 text-xs hover:bg-gray-50 dark:border-gray-700 dark:hover:bg-gray-800"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />元の PDF をダウンロード({fp.pageCount}ページ)
                  </a>
                  {missingPages > 0 && (
                    <Button variant="secondary" size="sm" onClick={() => void rebuildPages()} disabled={!!busy}>
                      ページの画像を作り直す(残り {missingPages}ページ)
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" className="text-red-700 dark:text-red-300" onClick={() => setConfirm("floorplan")} disabled={!!busy}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />間取り図を削除
                  </Button>
                </div>
              </div>
            )}
            <FileDropZone
              size="sm"
              icon={FileText}
              accept={PDF_ACCEPT}
              disabled={!!busy}
              title={newPdf ? `選んだ PDF: 保存すると${fp ? "差し替えます" : "入ります"}` : fp ? "PDF を差し替える(ここにドラッグ＆ドロップ)" : "PDF をここにドラッグ＆ドロップ"}
              hint={PDF_HINT}
              onFiles={pickPdf}
              onNoneAccepted={() => {
                setNewPdf(null);
                setError("PDF ではありません。PanoRoom で書き出した PDF を選んでください");
              }}
            />
            {newPdf && fp && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">保存すると、今の間取り図(PDF とページの画像)は消えて、選んだ PDF に入れ替わります。</p>}
          </div>

          <RoomModelsSection
            propertyId={propertyId}
            room={room}
            busy={!!busy}
            onRoom={async (r) => {
              setRoom(r);
              await onChanged();
            }}
            onBusy={setBusy}
            onError={setError}
            onNotice={setNotice}
            otherRooms={rooms.filter((r) => r.id !== room?.id)}
          />

          <RoomMediaSection
            propertyId={propertyId}
            room={room}
            busy={!!busy}
            onRoom={async (r) => {
              setRoom(r);
              await onChanged();
            }}
            onBusy={setBusy}
            onError={setError}
          />

          {busy && <p className="text-xs text-gray-600 dark:text-gray-400" role="status">{busy}</p>}
          {notice && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">{notice}</p>}
          {error && <p className="whitespace-pre-line rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950 dark:text-red-300" role="alert">{error}</p>}
        </div>
      </ModalShell>
      {confirm && room && (
        <ConfirmDialog
          title={confirm === "room" ? `「${room.name || "部屋名が未入力"}」を削除しますか?` : "間取り図を削除しますか?"}
          message={
            confirm === "room"
              ? "部屋と、この部屋の間取り図(PDF とページの画像)・3D・写真・動画を全部消します。この操作は取り消せません。"
              : `PDF とページの画像を消します。${room.areaSource === ROOM_AREA_SOURCE.pdf ? "PDF から読み取った面積も消えます。" : ""}この操作は取り消せません。`
          }
          busy={!!busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void doDelete()}
        />
      )}
    </>
  );
}

export default function RoomsTab({ propertyId, canWrite }: { propertyId: string; canWrite: boolean }) {
  const [data, setData] = useState<RoomsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<EditTarget | null>(null);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [viewRoom, setViewRoom] = useState<RoomDto | null>(null);
  const [order, setOrder] = useState<string[] | null>(null);
  const [bulk, setBulk] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** ページの画像を自動で作っている間の表示(iPhone のショートカットから送った間取り図など)。 */
  const [autoPages, setAutoPages] = useState<string | null>(null);
  /** この画面で一度試した間取り図(失敗しても、開いている間は作り直しを繰り返さない)。 */
  const autoPagesTried = useRef(new Set<string>());
  const autoPagesRunning = useRef(false);

  const load = useCallback(async () => {
    try {
      setData(await fetchRooms(propertyId));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "読み込めませんでした");
    }
  }, [propertyId]);

  useEffect(() => {
    let alive = true;
    fetchRooms(propertyId).then(
      (d) => {
        if (!alive) return;
        setData(d);
        setError(null);
      },
      (e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "読み込めませんでした");
      },
    );
    return () => {
      alive = false;
    };
  }, [propertyId]);

  // ページの画像が足りない間取り図があれば、画面で作って送る(2026-12-25・iPhone のショートカットから送ったもの)。
  // ⚠編集できる人だけ(閲覧だけの人は送れない=403)。同じ間取り図は1回だけ試す。1部屋ずつ順に作る(スマホで一度に作らない)。
  useEffect(() => {
    if (!canWrite || !data || autoPagesRunning.current) return;
    const todo = roomsMissingPages(data.rooms, autoPagesTried.current);
    if (todo.length === 0) return;
    autoPagesRunning.current = true;
    for (const r of todo) if (r.floorplan) autoPagesTried.current.add(r.floorplan.id);
    void (async () => {
      const failedRooms: string[] = [];
      for (const [i, room] of todo.entries()) {
        setAutoPages(`間取り図のページの画像を作っています(${i + 1} / ${todo.length}部屋)…`);
        try {
          const failed = await ensureFloorplanPages(propertyId, room);
          if (failed.length > 0) failedRooms.push(room.name || "(名前なし)");
        } catch {
          failedRooms.push(room.name || "(名前なし)");
        }
      }
      setAutoPages(null);
      autoPagesRunning.current = false;
      await load();
      if (failedRooms.length > 0) {
        setNotice(`${failedRooms.join("・")} の間取り図のページの画像を作れませんでした。その部屋の「編集」→「ページの画像を作り直す」を押してください。`);
      }
    })();
  }, [canWrite, data, propertyId, load]);

  /** PDF をまとめて入れる=1ファイルにつき1部屋(部屋名はあとで入れる)。 */
  const bulkAdd = async (files: File[]) => {
    setNotice(null);
    setError(null);
    const problems: string[] = [];
    let added = 0;
    for (const [i, file] of files.entries()) {
      const err = floorplanFileError(file);
      if (err) {
        problems.push(`${i + 1}つ目: ${err}`);
        continue;
      }
      setBulk(`PDF を入れています(${i + 1} / ${files.length})…`);
      let createdId: string | null = null;
      try {
        createdId = (await createRoom(propertyId, {})).id;
        const result = await uploadFloorplan(propertyId, createdId, file);
        added += 1;
        const msg = failedPagesMessage(result.failedPages);
        if (msg) problems.push(`${i + 1}つ目: ${msg}`);
      } catch (e) {
        // PDF を入れられなかったら、いま作った空の部屋は消す(残すと空の部屋が増えるだけ)。
        if (createdId) await deleteRoom(propertyId, createdId).catch(() => undefined);
        problems.push(`${i + 1}つ目: ${e instanceof Error ? e.message : "入れられませんでした"}`);
      }
    }
    setBulk(null);
    await load();
    setNotice(
      [added > 0 ? `${added}部屋を足しました。部屋名は「編集」から入れてください。` : null, ...problems].filter(Boolean).join("\n"),
    );
  };

  const move = (index: number, delta: number) => {
    setOrder((o) => {
      if (!o) return o;
      const next = [...o];
      const j = index + delta;
      if (j < 0 || j >= next.length) return o;
      [next[index], next[j]] = [next[j], next[index]];
      return next;
    });
  };

  const saveOrder = async () => {
    if (!order) return;
    try {
      setData(await reorderRooms(propertyId, order));
      setOrder(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "並び順を保存できませんでした");
      await load();
      setOrder(null);
    }
  };

  if (!data && !error) {
    return (
      <div className="flex items-center gap-2 p-6 text-sm text-gray-500">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />読み込んでいます…
      </div>
    );
  }

  const rooms = data?.rooms ?? [];
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const shown = order ? order.map((id) => byId.get(id)).filter((r): r is RoomDto => !!r) : rooms;
  const total = data ? centsFromTotalAreaString(data.totalAreaSqm) ?? 0 : 0;

  return (
    <div className="space-y-4">
      {canWrite && (
        <div className="flex flex-wrap items-center gap-2">
          {order ? (
            <>
              <Button variant="primary" size="sm" onClick={() => void saveOrder()}>並び順を保存</Button>
              <Button variant="secondary" size="sm" onClick={() => setOrder(null)}>やめる</Button>
              <span className="text-xs text-gray-500 dark:text-gray-400">↑↓ で並べ替えてから保存してください。</span>
            </>
          ) : (
            <>
              <Button variant="primary" size="sm" onClick={() => setEdit({ mode: "create" })} disabled={!!bulk}>
                <Plus className="h-4 w-4" aria-hidden />部屋を足す
              </Button>
              {rooms.length > 1 && (
                <Button variant="secondary" size="sm" onClick={() => setOrder(rooms.map((r) => r.id))} disabled={!!bulk}>
                  並び替え
                </Button>
              )}
            </>
          )}
        </div>
      )}

      {canWrite && !order && (
        <FileDropZone
          size={rooms.length === 0 ? "md" : "sm"}
          icon={FileText}
          accept={PDF_ACCEPT}
          multiple
          busy={bulk ?? undefined}
          title="PanoRoom の PDF をまとめて入れる(1ファイル=1部屋)"
          hint={PDF_HINT}
          onFiles={(files) => void bulkAdd(files)}
          onNoneAccepted={() => setNotice("PDF ではありません。PanoRoom で書き出した PDF を選んでください")}
        />
      )}

      <div className="text-sm">
        部屋の面積の合計 <b className="text-base">{displayArea(total)}㎡</b>({data?.totalTatami ?? "0.0"}帖)
        <span className="text-xs text-gray-500 dark:text-gray-400">
          {" "}・{rooms.length}部屋{data && data.roomsWithoutArea > 0 ? `・面積の入っていない部屋 ${data.roomsWithoutArea}(合計に入っていません)` : ""}
        </span>
      </div>
      <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">⚠ {ROOM_AREA_CAUTION}</p>

      <RoomSharePanel propertyId={propertyId} />

      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300" role="alert">{error}</p>}
      {notice && <p className="whitespace-pre-line rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-800 dark:bg-gray-900 dark:text-gray-200">{notice}</p>}
      {autoPages && <p role="status" className="rounded-md bg-blue-50 px-3 py-2 text-sm text-blue-800 dark:bg-blue-950 dark:text-blue-200">{autoPages}</p>}

      {rooms.length === 0 ? (
        <p className="py-6 text-center text-sm text-gray-500 dark:text-gray-400">まだ部屋がありません。</p>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((room, index) => {
            const a = areaLabel(room.areaSqm);
            const first = room.floorplan?.pages[0];
            return (
              <li key={room.id} className={`flex gap-3 rounded-lg border p-3 ${a ? "border-gray-200 dark:border-gray-700" : "border-amber-300 dark:border-amber-700"} bg-white dark:bg-gray-900`}>
                {first ? (
                  <PageThumb propertyId={propertyId} page={first} onOpen={() => setViewer({ room, index: 0 })} className="h-24 w-24 shrink-0" />
                ) : (
                  <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-md bg-gray-100 text-center text-[11px] text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                    {room.floorplan ? "画像なし" : "間取り図なし"}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <b className={`truncate ${room.name ? "" : "text-gray-400"}`}>{room.name || "部屋名が未入力"}</b>
                    {canWrite && (order ? (
                      <span className="flex shrink-0 gap-1">
                        <Button variant="secondary" size="sm" onClick={() => move(index, -1)} disabled={index === 0} aria-label="上へ"><ArrowUp className="h-3.5 w-3.5" aria-hidden /></Button>
                        <Button variant="secondary" size="sm" onClick={() => move(index, 1)} disabled={index === shown.length - 1} aria-label="下へ"><ArrowDown className="h-3.5 w-3.5" aria-hidden /></Button>
                      </span>
                    ) : (
                      <Button variant="secondary" size="sm" onClick={() => setEdit({ mode: "edit", room })}>
                        <Pencil className="h-3.5 w-3.5" aria-hidden />編集
                      </Button>
                    ))}
                  </div>
                  {a ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="text-base font-bold">{a.area}</span>
                      <span className="text-xs text-gray-700 dark:text-gray-300">{a.tatami}</span>
                      <SourceTag source={room.areaSource} />
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">面積が入っていません{room.floorplan ? "(PDF から読み取れませんでした)" : ""}</p>
                  )}
                  {(room.floorplan || room.models.length > 0 || room.media.length > 0) && (
                    <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-gray-500 dark:text-gray-400">
                      {room.floorplan && (
                        <span>
                          📄 間取り図 {room.floorplan.pageCount}ページ
                          {room.floorplan.pages.length < room.floorplan.pageCount ? `(画像 ${room.floorplan.pages.length}ページ分)` : ""}
                        </span>
                      )}
                      {room.models.map((m) => (
                        <span key={m.id}>{modelChip(m)}</span>
                      ))}
                      {mediaCount(room, "photo") > 0 && <span>📷 写真 {mediaCount(room, "photo")}</span>}
                      {mediaCount(room, "video") > 0 && <span>🎬 動画 {mediaCount(room, "video")}</span>}
                    </p>
                  )}
                  {(room.models.length > 0 || room.media.length > 0) && !order && (
                    <Button variant="secondary" size="sm" className="mt-2" onClick={() => setViewRoom(room)}>
                      <Eye className="h-3.5 w-3.5" aria-hidden />
                      {[room.models.length > 0 ? "3D" : null, room.media.length > 0 ? "写真・動画" : null].filter(Boolean).join("・")}を見る
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {edit && (
        <RoomEditDialog
          propertyId={propertyId}
          target={edit}
          rooms={rooms}
          onClose={() => setEdit(null)}
          onChanged={load}
          onOpenPage={(room, index) => setViewer({ room, index })}
        />
      )}
      {viewer && <PageViewer propertyId={propertyId} viewer={viewer} onClose={() => setViewer(null)} />}
      {viewRoom && <RoomViewDialog propertyId={propertyId} room={viewRoom} onClose={() => setViewRoom(null)} />}
    </div>
  );
}
