"use client";

/**
 * 物件の「間取り・3D」タブ(2026-12-18 発注者)。
 * 第1弾=部屋と間取り図(PanoRoom の PDF)。部屋名は手入力・面積は PDF から読み取る(読めなければ手入力)・
 * 帖数=面積÷1.62 を小数第1位で切り捨て・物件ごとの合計・注記。3D・写真と動画・公開リンクは続きで足す。
 */
import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Download, FileText, Loader2, Pencil, Plus, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import FileDropZone from "@/components/ui/file-drop-zone";
import { ModalShell } from "@/components/ui/modal-shell";
import { centsFromAreaString, centsFromTotalAreaString, displayArea, parseAreaInput, tatamiFromCents } from "@/lib/rooms/area";
import {
  MAX_FLOORPLAN_PDF_BYTES,
  ROOM_AREA_CAUTION,
  ROOM_AREA_SOURCE,
  ROOM_NAME_MAX,
  roomFileUrl,
} from "@/lib/rooms/constants";
import {
  createRoom,
  deleteFloorplan,
  deleteRoom,
  ensureFloorplanPages,
  fetchRooms,
  floorplanFileError,
  reorderRooms,
  updateRoom,
  uploadFloorplan,
  type RoomDto,
  type RoomPageDto,
  type RoomsResponse,
} from "@/lib/rooms/client";

const PDF_ACCEPT = "application/pdf,.pdf";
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

function RoomEditDialog({
  propertyId,
  target,
  onClose,
  onChanged,
  onOpenPage,
}: {
  propertyId: string;
  target: EditTarget;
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

          {busy && <p className="text-xs text-gray-600 dark:text-gray-400" role="status">{busy}</p>}
          {notice && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">{notice}</p>}
          {error && <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950 dark:text-red-300" role="alert">{error}</p>}
        </div>
      </ModalShell>
      {confirm && room && (
        <ConfirmDialog
          title={confirm === "room" ? `「${room.name || "部屋名が未入力"}」を削除しますか?` : "間取り図を削除しますか?"}
          message={
            confirm === "room"
              ? "部屋と、この部屋の間取り図(PDF とページの画像)を全部消します。この操作は取り消せません。"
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
  const [order, setOrder] = useState<string[] | null>(null);
  const [bulk, setBulk] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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

      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300" role="alert">{error}</p>}
      {notice && <p className="whitespace-pre-line rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-800 dark:bg-gray-900 dark:text-gray-200">{notice}</p>}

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
                  {room.floorplan && (
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      📄 間取り図 {room.floorplan.pageCount}ページ
                      {room.floorplan.pages.length < room.floorplan.pageCount ? `(画像 ${room.floorplan.pages.length}ページ分)` : ""}
                    </p>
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
          onClose={() => setEdit(null)}
          onChanged={load}
          onOpenPage={(room, index) => setViewer({ room, index })}
        />
      )}
      {viewer && <PageViewer propertyId={propertyId} viewer={viewer} onClose={() => setViewer(null)} />}
    </div>
  );
}
