/**
 * 部屋の3D(GLB・USDZ・PLY・SPZ・1つ 300MB・1部屋 10個まで)を送り始める(「間取り・3D」タブ・2026-12-18 発注者)。
 * POST { fileName, fileSize } → { id, chunkSize, chunkCount }。中身は src/lib/rooms/chunked.ts。
 */
import { NextRequest } from "next/server";
import { startChunkedUpload } from "@/lib/rooms/chunked";

type Ctx = { params: Promise<{ id: string; roomId: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  return startChunkedUpload("model", request, await params, "POST /api/properties/[id]/rooms/[roomId]/models");
}
