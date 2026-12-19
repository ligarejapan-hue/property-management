/**
 * 「間取り・3D」の公開リンクのページ(第4弾・2026-12-19 発注者)。ログイン不要・スマホ優先。
 * ⚠認証は proxy.ts の PUBLIC_PATHS "/rooms/"=この下に社内の画面を置かない(rooms-public-scan.test.ts が守る)。
 * ⚠トークンの確かめ方・回数の制限・出すものは src/lib/rooms/share-public.ts と share-store.ts。
 */
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import RoomSharePage, { RoomShareMessage } from "@/components/rooms-public/room-share-page";
import {
  ROOM_SHARE_ERROR_MESSAGE,
  ROOM_SHARE_THROTTLED_MESSAGE,
  resolveRoomShare,
  roomPageLimiter,
} from "@/lib/rooms/share-public";
import { countRoomShareView, loadPublicRoomsView, type PublicRoomsView } from "@/lib/rooms/share-store";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: { absolute: "お部屋のご案内" },
  description: "お部屋の間取り図・3D・写真・動画のご案内です。",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

type Props = { params: Promise<{ token: string }> };

export default async function RoomSharePublicPage({ params }: Props) {
  const { token } = await params;
  const r = await resolveRoomShare(await headers(), token, roomPageLimiter, "page");
  if (r.kind === "unavailable") notFound();
  if (r.kind === "throttled") return <RoomShareMessage text={ROOM_SHARE_THROTTLED_MESSAGE} />;
  if (r.kind === "error") return <RoomShareMessage text={ROOM_SHARE_ERROR_MESSAGE} />;
  let view: PublicRoomsView;
  try {
    view = await loadPublicRoomsView(r.share);
  } catch (err) {
    console.error("[room_share] page failed", { name: err instanceof Error ? err.name : "Unknown" });
    return <RoomShareMessage text={ROOM_SHARE_ERROR_MESSAGE} />;
  }
  await countRoomShareView(r.share.id);
  return <RoomSharePage view={view} />;
}
