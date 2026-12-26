/**
 * iPhone のショートカット用: 物件の部屋の一覧(3D を送る先を選ぶ・2026-12-25 発注者)。
 * GET  Authorization: Bearer <API トークン>   ?propertyId=物件の番号
 *   → { data: [{ id, name }], menu: { 部屋名: 部屋の id, …, "＋ 新しい部屋を足す": "new" }, message, url }
 *
 * - menu は「リストから選択」にそのまま入れられる(同じ名前は後ろに (2)(3)…)。最後に「新しい部屋を足す」。
 * - 送るための一覧なので、物件を**編集できる人**だけ(送れない物件は、ここで理由が出る)。
 * - 失敗のときも menu を返す(理由の文の1行・値は空)=ショートカットが分かりにくい形で止まらない。
 * - ⚠ログインの cookie では入れない道(門番の PUBLIC_EXACT_PATHS)。必ずトークンで確かめる。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse } from "@/lib/api-helpers";
import { resolveApiTokenSession } from "@/lib/api-token/server";
import { requireRoomPropertyFor } from "@/lib/rooms/server";
import { shortcutPropertyUrl, shortcutRoomMenu } from "@/lib/rooms/shortcut";
import { shortcutAppBaseUrl, shortcutErrorResponse } from "@/lib/rooms/shortcut-response";

export async function GET(request: NextRequest) {
  try {
    const tokenSession = await resolveApiTokenSession(request.headers);
    const propertyId = (request.nextUrl.searchParams.get("propertyId") ?? "").trim();
    if (propertyId === "") {
      // 物件を探して1件も無かった行を選んだとき(値が空)。
      throw new ApiError(422, "物件が選ばれていません。探す言葉を変えて、もう一度お試しください", "VALIDATION_ERROR");
    }
    await requireRoomPropertyFor(tokenSession, propertyId, "write");
    const rooms = await prisma.propertyRoom.findMany({
      where: { propertyId },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true },
    });
    const res = apiResponse({
      data: rooms,
      menu: shortcutRoomMenu(rooms),
      message: rooms.length === 0 ? "部屋はまだありません" : `部屋は${rooms.length}つあります`,
      url: shortcutPropertyUrl(await shortcutAppBaseUrl(), propertyId),
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (error) {
    return shortcutErrorResponse(error, { withMenu: true });
  }
}
