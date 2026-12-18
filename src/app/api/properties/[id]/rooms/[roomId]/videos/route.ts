/**
 * 部屋の動画(MP4・MOV・1つ 500MB・写真と合わせて1部屋 60個まで・できあがりにする前に撮った場所を消す)を送り始める(「間取り・3D」タブ・2026-12-18 発注者)。
 * POST { fileName, fileSize } → { id, chunkSize, chunkCount }。中身は src/lib/rooms/chunked.ts。
 */
import { NextRequest } from "next/server";
import { startChunkedUpload } from "@/lib/rooms/chunked";

type Ctx = { params: Promise<{ id: string; roomId: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  return startChunkedUpload("video", request, await params, "POST /api/properties/[id]/rooms/[roomId]/videos");
}
