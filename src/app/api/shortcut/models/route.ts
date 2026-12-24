/**
 * iPhone のショートカット用: 部屋の 3D(Polycam・Scaniverse の書き出し)を受け取る(2026-12-25 発注者)。
 * POST Authorization: Bearer <API トークン>
 *      ?propertyId=物件の番号 &roomId=部屋の番号(新しい部屋は "new")&roomName=新しい部屋の名前 &fileName=ファイル名(無くてもよい)
 *      本文 = ファイルそのもの(ショートカットの「本文を要求: ファイル」。multipart ではない)
 *   → 201 { data: { propertyId, roomId, roomName, createdRoom, fileId, format, fileSize, url, message }, message, url }
 *
 * - 形式は GLB・USDZ・PLY・SPZ。拡張子と中身の先頭の両方で確かめる。拡張子が無ければ中身から決める。
 * - 上限は画面と同じ(1つ 300MB・1部屋 10個・物件の合計 3GB)。
 * - 本文は 8MB ずつ流して、画面から入れたときと同じ形で置く(src/lib/rooms/shortcut-model.ts)。
 * - ⚠proxy を通らない道(src/proxy.ts の LARGE_UPLOAD_API_PATTERN)。ログインの cookie では入れず、
 *   必ずトークンで確かめる。順番は「トークン → Content-Length → 権限・物件・部屋 → 本文」
 *   (proxy-matcher-large-upload.test.ts で固定)。
 * - 成功でも失敗でも、返事の一番上に message と url を入れる(shortcut-response.ts)。
 */
import { NextRequest } from "next/server";
import { ApiError, apiResponse } from "@/lib/api-helpers";
import { resolveApiTokenSession } from "@/lib/api-token/server";
import { ROOM_MODEL_FORMATS } from "@/lib/rooms/constants";
import { requireRoomPropertyFor } from "@/lib/rooms/server";
import { shortcutModelMessage, shortcutPropertyUrl } from "@/lib/rooms/shortcut";
import { declaredModelSize, parseShortcutRoomTarget, receiveShortcutModel } from "@/lib/rooms/shortcut-model";
import { shortcutAppBaseUrl, shortcutErrorResponse } from "@/lib/rooms/shortcut-response";

export async function POST(request: NextRequest) {
  try {
    const tokenSession = await resolveApiTokenSession(request.headers);
    const fileSize = declaredModelSize(request.headers);

    const q = request.nextUrl.searchParams;
    const propertyId = (q.get("propertyId") ?? "").trim();
    if (propertyId === "") {
      // 物件を探して1件も無かった行を選んだとき(値が空)。
      throw new ApiError(422, "物件が選ばれていません。探す言葉を変えて、もう一度送ってください", "VALIDATION_ERROR");
    }
    const { session } = await requireRoomPropertyFor(tokenSession, propertyId, "write");
    const target = parseShortcutRoomTarget(q.get("roomId"), q.get("roomName"));

    // ここまで本文は読んでいない。ここから流しながら置く。
    const saved = await receiveShortcutModel(request.body, session, {
      propertyId,
      target,
      fileName: q.get("fileName"),
      fileSize,
    });

    const url = shortcutPropertyUrl(await shortcutAppBaseUrl(), propertyId);
    const message = shortcutModelMessage(saved.roomName, ROOM_MODEL_FORMATS[saved.format].label, saved.fileSize, saved.createdRoom);
    const res = apiResponse({ data: { propertyId, ...saved, url, message }, message, url }, 201);
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (error) {
    return shortcutErrorResponse(error);
  }
}
