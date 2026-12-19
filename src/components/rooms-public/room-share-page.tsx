"use client";

/**
 * 「間取り・3D」の公開リンクのページ(相手が開く・ログイン不要・スマホ優先・2026-12-19 発注者)。
 * ⚠出すのはサーバーが PublicRoomsView に入れたものだけ(ファイル名・物件ID・番地は来ない)。
 * ⚠ダウンロードのボタンは出さない(元のファイルは渡さない・承認済みの決まり)。ファイルの URL は今のページの道から作る。
 * ⚠3D は「3D で見る」を押したときにだけ部品を読み込む(スマホの通信量を抑える)。
 */
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Phone, Play, X } from "lucide-react";
import { ROOM_AREA_CAUTION } from "@/lib/rooms/constants";
import type { PublicModelFormat, PublicRoomDto, PublicRoomsView } from "@/lib/rooms/share-store";

const RoomModelViewer = dynamic(() => import("@/components/properties/room-model-viewer"), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center text-sm text-gray-500">3D を読み込んでいます…</div>,
});

type Item = { id: string; kind: "image" | "video"; hasThumb: boolean };

/** 使えない・混んでいる・表示できないときの1文だけのページ。 */
export function RoomShareMessage({ text }: { text: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-50 px-4 text-gray-900">
      <p className="max-w-sm rounded-lg border border-gray-200 bg-white px-5 py-6 text-center text-base leading-relaxed">{text}</p>
    </div>
  );
}

function Lightbox({ base, items, index, onClose }: { base: string; items: Item[]; index: number; onClose: () => void }) {
  const [i, setI] = useState(index);
  const item = items[i];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") setI((v) => Math.max(0, v - 1));
      if (e.key === "ArrowRight") setI((v) => Math.min(items.length - 1, v + 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items.length, onClose]);
  if (!item) return null;
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black/90 text-white" role="dialog" aria-modal="true" aria-label="拡大して見る">
      <div className="flex items-center justify-between px-3 py-2 text-sm">
        <span>{i + 1} / {items.length}</span>
        <button type="button" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/10" aria-label="閉じる">
          <X className="h-6 w-6" aria-hidden />
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 pb-4">
        {item.kind === "video" ? (
          <video key={item.id} src={`${base}/f/${item.id}`} controls playsInline preload="metadata" controlsList="nodownload" className="max-h-full max-w-full" />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- 公開ページのファイルは専用の道から(画像の最適化を通さない)
          <img key={item.id} src={`${base}/f/${item.id}`} alt="" className="max-h-full max-w-full object-contain" />
        )}
        {i > 0 && (
          <button type="button" onClick={() => setI(i - 1)} className="absolute left-1 top-1/2 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-black/40" aria-label="前へ">
            <ChevronLeft className="h-7 w-7" aria-hidden />
          </button>
        )}
        {i < items.length - 1 && (
          <button type="button" onClick={() => setI(i + 1)} className="absolute right-1 top-1/2 flex h-12 w-12 -translate-y-1/2 items-center justify-center rounded-full bg-black/40" aria-label="次へ">
            <ChevronRight className="h-7 w-7" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

function Thumb({ base, item, onOpen, label }: { base: string; item: Item; onOpen: () => void; label: string }) {
  return (
    <button type="button" onClick={onOpen} className="relative block aspect-[4/3] w-full overflow-hidden rounded-md bg-gray-200" aria-label={label}>
      {item.kind === "video" ? (
        <span className="flex h-full w-full items-center justify-center bg-gray-800 text-white">
          <Play className="h-10 w-10" aria-hidden />
        </span>
      ) : (
        // eslint-disable-next-line @next/next/no-img-element -- 公開ページのファイルは専用の道から(画像の最適化を通さない)
        <img src={`${base}/${item.hasThumb ? "t" : "f"}/${item.id}`} alt="" loading="lazy" className="h-full w-full object-cover" />
      )}
    </button>
  );
}

function ModelBox({ base, model }: { base: string; model: { id: string; format: PublicModelFormat } }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="flex min-h-12 w-full items-center justify-center rounded-md border border-blue-600 bg-white px-4 text-base font-bold text-blue-700">
        3D で見る
      </button>
    );
  }
  return (
    <div>
      <div className="h-[60vh] min-h-72 overflow-hidden rounded-md border border-gray-200">
        <RoomModelViewer url={`${base}/f/${model.id}`} format={model.format} canDownload={false} />
      </div>
      <p className="mt-1 text-xs text-gray-600">1本指で回す・2本指で拡大と移動ができます。</p>
    </div>
  );
}

function RoomSection({ base, room, index, onOpen }: {
  base: string; room: PublicRoomDto; index: number; onOpen: (items: Item[], i: number) => void;
}) {
  const pages: Item[] = room.pages.map((p) => ({ id: p.id, kind: "image", hasThumb: p.hasThumb }));
  const media: Item[] = room.media.map((m) => ({ id: m.id, kind: m.kind === "video" ? "video" : "image", hasThumb: m.hasThumb }));
  const name = room.name || `部屋 ${index + 1}`;
  return (
    <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-bold">{name}</h2>
        {room.areaSqm && (
          <span className="text-base">
            <b>{room.areaSqm}㎡</b>
            <span className="text-sm text-gray-700">({room.tatami}帖)</span>
          </span>
        )}
      </div>
      {pages.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {pages.map((p, i) => (
            <Thumb key={p.id} base={base} item={p} onOpen={() => onOpen(pages, i)} label={`${name}の間取り図 ${i + 1}ページ目を拡大`} />
          ))}
        </div>
      )}
      {room.models.map((m) => (
        <ModelBox key={m.id} base={base} model={m} />
      ))}
      {media.length > 0 && (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {media.map((m, i) => (
            <Thumb key={m.id} base={base} item={m} onOpen={() => onOpen(media, i)} label={`${name}の${m.kind === "video" ? "動画" : "写真"} ${i + 1}を開く`} />
          ))}
        </div>
      )}
    </section>
  );
}

export default function RoomSharePage({ view }: { view: PublicRoomsView }) {
  const base = (usePathname() ?? "").replace(/\/+$/, "");
  const [box, setBox] = useState<{ items: Item[]; index: number } | null>(null);
  const logo = view.logo && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(view.logo) ? view.logo : null;
  const hasArea = view.rooms.some((r) => r.areaSqm);
  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="flex items-center gap-3 border-b border-gray-200 bg-white px-4 py-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- ロゴは data: で埋め込み */}
        {logo && <img src={logo} alt="" className="h-9 w-auto" />}
        <span className="font-bold">{view.companyName}</span>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-5">
        <div>
          <h1 className="text-xl font-bold">お部屋のご案内</h1>
          {view.location && <p className="mt-1 text-sm text-gray-700">{view.location}</p>}
        </div>
        {hasArea && (
          <div className="space-y-2">
            <p className="text-base">
              お部屋の面積の合計 <b className="text-lg">{view.totalAreaSqm}㎡</b>({view.totalTatami}帖)
              {view.roomsWithoutArea > 0 && <span className="text-sm text-gray-600">・面積の無いお部屋は合計に入っていません</span>}
            </p>
            <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">{ROOM_AREA_CAUTION}</p>
          </div>
        )}
        {view.rooms.length === 0 ? (
          <p className="rounded-lg border border-gray-200 bg-white px-4 py-6 text-center text-base">ただいま、お見せできるお部屋がありません。</p>
        ) : (
          view.rooms.map((room, i) => (
            <RoomSection key={i} base={base} room={room} index={i} onOpen={(items, index) => setBox({ items, index })} />
          ))
        )}
      </main>
      <footer className="border-t border-gray-200 bg-white px-4 py-5 text-center text-sm text-gray-700">
        <p className="font-bold">{view.companyName}</p>
        {view.companyTel && (
          <a href={`tel:${view.companyTel.replace(/[^0-9+]/g, "")}`} className="mt-2 inline-flex min-h-11 items-center gap-1 text-base text-blue-700">
            <Phone className="h-4 w-4" aria-hidden />{view.companyTel}
          </a>
        )}
      </footer>
      {box && <Lightbox base={base} items={box.items} index={box.index} onClose={() => setBox(null)} />}
    </div>
  );
}
