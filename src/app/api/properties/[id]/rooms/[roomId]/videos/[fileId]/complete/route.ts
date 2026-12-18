/**
 * 部屋の動画を送り終えた → 全部届いたかを確かめ、撮った場所を消し、できあがりにする。中身は src/lib/rooms/chunked.ts。
 */
import { NextRequest } from "next/server";
import { completeChunkedUpload } from "@/lib/rooms/chunked";

type Ctx = { params: Promise<{ id: string; roomId: string; fileId: string }> };

export async function POST(_request: NextRequest, { params }: Ctx) {
  return completeChunkedUpload("video", await params);
}
