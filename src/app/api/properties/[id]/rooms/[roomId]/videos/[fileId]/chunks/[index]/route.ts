/**
 * 部屋の動画の中身を 8MB ずつ受け取る。PUT 本文=そのままのバイト列(index は 0 から)。
 * ⚠8MB=proxy(10MB)と nginx(12MB)の内側=proxy の外に出さない。中身は src/lib/rooms/chunked.ts。
 */
import { NextRequest } from "next/server";
import { putChunk } from "@/lib/rooms/chunked";

type Ctx = { params: Promise<{ id: string; roomId: string; fileId: string; index: string }> };

export async function PUT(request: NextRequest, { params }: Ctx) {
  return putChunk("video", request, await params, "PUT /api/properties/[id]/rooms/[roomId]/videos/[fileId]/chunks/[index]");
}
