"use client";

/**
 * 「間取り・3D」タブの公開リンクの枠(第4弾・2026-12-19 発注者)。1物件に1本だけ・期限なし。
 * 作る/作り直す(前のリンクは使えなくなる)・住所の出し方(町名まで/出さない)・止める。どれも物件の編集の権限。
 * ⚠URL はサーバーが扱える人にだけ返す。止める・作り直すは確認してから。
 */
import { useEffect, useState } from "react";
import { Copy, ExternalLink, Link2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ROOM_SHARE_ADDRESS_LABELS, ROOM_SHARE_ADDRESS_MODES, type RoomShareAddressMode } from "@/lib/rooms/constants";
import {
  createRoomShare,
  fetchRoomShare,
  stopRoomShare,
  updateRoomShare,
  type RoomShareResponse,
} from "@/lib/rooms/client";

const SHOWN_NOTE =
  "相手はログインなしで、部屋名・面積・間取り図・3D・写真・動画を見られます(元のファイルのダウンロードは出ません・写真の位置情報は外して出します・USDZ は出ません)。";

function AddressChoice({ value, onChange, disabled }: {
  value: RoomShareAddressMode; onChange: (v: RoomShareAddressMode) => void; disabled?: boolean;
}) {
  return (
    <fieldset className="flex flex-wrap items-center gap-3 text-sm" disabled={disabled}>
      <legend className="sr-only">住所の出し方</legend>
      <span className="text-gray-700 dark:text-gray-300">住所:</span>
      {ROOM_SHARE_ADDRESS_MODES.map((m) => (
        <label key={m} className="inline-flex items-center gap-1">
          <input type="radio" name="room-share-address" value={m} checked={value === m} onChange={() => onChange(m)} />
          {ROOM_SHARE_ADDRESS_LABELS[m]}
        </label>
      ))}
    </fieldset>
  );
}

export default function RoomSharePanel({ propertyId }: { propertyId: string }) {
  const [data, setData] = useState<RoomShareResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<RoomShareAddressMode>("town");
  const [confirm, setConfirm] = useState<"regenerate" | "stop" | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchRoomShare(propertyId).then(
      (d) => {
        if (!alive) return;
        setData(d);
        if (d.share) setMode(d.share.addressMode);
      },
      (e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "公開リンクを読み込めませんでした");
      },
    );
    return () => {
      alive = false;
    };
  }, [propertyId]);

  const run = async (fn: () => Promise<RoomShareResponse>) => {
    setBusy(true);
    setError(null);
    try {
      const d = await fn();
      setData(d);
      if (d.share) setMode(d.share.addressMode);
    } catch (e) {
      setError(e instanceof Error ? e.message : "うまくいきませんでした");
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("コピーできませんでした。リンクを選んでコピーしてください");
    }
  };

  if (!data && !error) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-gray-200 p-3 text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />公開リンクを読み込んでいます…
      </div>
    );
  }

  const share = data?.share ?? null;
  const canManage = data?.canManage ?? false;
  const configured = data?.configured ?? false;
  const active = share?.state === "active";

  return (
    <section className="space-y-2 rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-900" aria-label="公開リンク">
      <div className="flex flex-wrap items-center gap-2">
        <Link2 className="h-4 w-4 text-gray-500" aria-hidden />
        <b className="text-sm">公開リンク</b>
        <span className={`rounded px-1.5 py-0.5 text-xs ${active ? "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200" : "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300"}`}>
          {active && !share?.archived ? "公開中" : active ? "アーカイブ中" : share ? "止めています" : "まだありません"}
        </span>
        {share && <span className="text-xs text-gray-500 dark:text-gray-400">開かれた回数 {share.viewCount}</span>}
      </div>
      <p className="text-xs text-gray-600 dark:text-gray-400">{SHOWN_NOTE}</p>

      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300" role="alert">{error}</p>}

      {share?.archived && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          物件をアーカイブしているため、相手はこのリンクを開けません(アーカイブを外すと、止めていなければまた開けます)。
        </p>
      )}

      {canManage && !configured && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          公開リンクの設定が済んでいないため、作れません。管理者に連絡してください。
        </p>
      )}

      {active && share?.url && (
        <div className="flex flex-wrap items-center gap-2">
          <input readOnly value={share.url} onFocus={(e) => e.currentTarget.select()} aria-label="公開リンクの URL"
            className="min-w-0 flex-1 rounded-md border border-gray-300 bg-gray-50 px-2 py-1.5 font-mono text-xs dark:border-gray-600 dark:bg-gray-800" />
          <Button variant="secondary" size="sm" onClick={() => void copy(share.url as string)}>
            <Copy className="h-3.5 w-3.5" aria-hidden />{copied ? "コピーしました" : "コピー"}
          </Button>
          <a href={share.url} target="_blank" rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1.5 text-xs dark:border-gray-600">
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />開いて確かめる
          </a>
        </div>
      )}

      {canManage && configured && (
        <div className="flex flex-wrap items-center gap-3">
          <AddressChoice
            value={mode}
            disabled={busy}
            onChange={(v) => {
              setMode(v);
              if (share) void run(() => updateRoomShare(propertyId, v));
            }}
          />
          {active ? (
            <>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirm("regenerate")}>作り直す</Button>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setConfirm("stop")}>公開を止める</Button>
            </>
          ) : (
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void run(() => createRoomShare(propertyId, mode))}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
              {share ? "新しいリンクで公開する" : "公開リンクを作る"}
            </Button>
          )}
        </div>
      )}

      {confirm === "regenerate" && (
        <ConfirmDialog
          title="公開リンクを作り直しますか?"
          message="今のリンクは使えなくなります。渡した相手には新しいリンクを送り直してください。"
          confirmLabel="作り直す"
          confirmVariant="primary"
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void run(() => createRoomShare(propertyId, mode))}
        />
      )}
      {confirm === "stop" && (
        <ConfirmDialog
          title="公開を止めますか?"
          message="リンクを開いても見られなくなります。もう一度公開するときは新しいリンクになります。"
          confirmLabel="公開を止める"
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void run(() => stopRoomShare(propertyId))}
        />
      )}
    </section>
  );
}
