/**
 * 部屋の3Dを消す(?upload=1 = 送っている途中のものだけ取り消す)。中身は src/lib/rooms/chunked.ts。
 * PATCH { roomId } = 同じ物件の別の部屋へ移す(2026-12-25)。
 */
import { NextRequest } from "next/server";
import { deleteChunkedFile, moveModelToRoom } from "@/lib/rooms/chunked";

type Ctx = { params: Promise<{ id: string; roomId: string; fileId: string }> };

export async function PATCH(request: NextRequest, { params }: Ctx) {
  return moveModelToRoom(request, await params);
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  return deleteChunkedFile("model", request, await params, "DELETE /api/properties/[id]/rooms/[roomId]/models/[fileId]");
}
