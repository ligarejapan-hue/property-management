/**
 * 部屋の動画を消す(?upload=1 = 送っている途中のものだけ取り消す)。中身は src/lib/rooms/chunked.ts。
 */
import { NextRequest } from "next/server";
import { deleteChunkedFile } from "@/lib/rooms/chunked";

type Ctx = { params: Promise<{ id: string; roomId: string; fileId: string }> };

export async function DELETE(request: NextRequest, { params }: Ctx) {
  return deleteChunkedFile("video", request, await params, "DELETE /api/properties/[id]/rooms/[roomId]/videos/[fileId]");
}
