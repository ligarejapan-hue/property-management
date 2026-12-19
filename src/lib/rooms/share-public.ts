/**
 * /rooms/<トークン>/… の入口の共通部分(ログイン不要・認証は proxy.ts の PUBLIC_PATHS "/rooms/")。
 * 鍵が無い・形や署名が違う・止めた・作り直して古くなった・アーカイブした物件は、すべて同じ「使えません」(見分けさせない)。
 */
import { clientRateKey, createRateLimiter } from "@/lib/public-rate-limit";
import { cleanPhotoForShare } from "@/lib/photo-share/clean-image";
import { getStorage } from "@/lib/storage";
import { ROOM_FILE_KIND, roomModelFormatFromName } from "./constants";
import { chunkedByteStream, parseByteRange } from "./server";
import { roomShareKey, verifyRoomShareToken } from "./share-token";
import { findPublicRoomFile, loadOpenRoomShare, type OpenRoomShare } from "./share-store";
import { roomShareFileHeaders } from "./share-headers";

export { roomShareFileHeaders };

/** 形や署名の違うトークンを試す端末を止める(ページとファイルで同じ枠)。 */
export const badRoomTokenLimiter = createRateLimiter({ limit: 20, windowMs: 600_000 }, { onOverflow: "deny" });
/** ページを開く回数(同じ相手から1分に60回)。 */
export const roomPageLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 }, { onOverflow: "allow" });
/** ファイル1つずつ(間取り図・写真・動画の続きの読み込み・3D)。動画は少しずつ何回も読むので多めに。 */
export const roomFileLimiter = createRateLimiter({ limit: 1200, windowMs: 60_000 }, { onOverflow: "allow" });

export const ROOM_SHARE_UNAVAILABLE_MESSAGE = "このリンクは使えません。担当者へご連絡ください。";
export const ROOM_SHARE_THROTTLED_MESSAGE = "アクセスが集中しています。しばらくしてからもう一度お試しください。";
export const ROOM_SHARE_ERROR_MESSAGE = "ただいま表示できません。しばらくしてからもう一度お試しください。";

export type RoomShareResolve =
  | { kind: "ok"; share: OpenRoomShare; ip: string }
  | { kind: "unavailable" }
  | { kind: "throttled" }
  | { kind: "error" };

/**
 * トークンを確かめてリンクを読む。limiter はその入口の回数の枠(ページ・ファイル)。
 * 間違ったトークンは badRoomTokenLimiter で数える(DB を見る前に落とす)。
 */
export async function resolveRoomShare(
  headers: Pick<Headers, "get">,
  rawToken: string,
  limiter: { hit(k: string): boolean },
  scope: string,
): Promise<RoomShareResolve> {
  const ip = clientRateKey(headers as Headers);
  if (!limiter.hit(`room-${scope}:${ip}`) || !badRoomTokenLimiter.wouldAllow(`room-bad:${ip}`)) return { kind: "throttled" };
  const key = roomShareKey();
  const publicId = key ? verifyRoomShareToken(rawToken, key) : null;
  if (!publicId) {
    badRoomTokenLimiter.hit(`room-bad:${ip}`);
    return { kind: "unavailable" };
  }
  try {
    const share = await loadOpenRoomShare(publicId);
    return share ? { kind: "ok", share, ip } : { kind: "unavailable" };
  } catch (err) {
    console.error("[room_share] load failed", { name: err instanceof Error ? err.name : "Unknown" });
    return { kind: "error" };
  }
}

const textResponse = (text: string, status: number): Response =>
  new Response(text, {
    status,
    headers: { ...roomShareFileHeaders("text/plain; charset=utf-8", "txt"), "Content-Disposition": "inline" },
  });

const IMAGE_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/**
 * 公開ページのファイル1つ。mode: f=本体(写真・間取り図は位置情報などを外したもの・動画と 3D は少しずつ流す)
 * t=一覧の小さな画像(写真・間取り図のサムネイル。無ければ本体の画像)。
 */
export async function handleRoomShareFile(req: Request, token: string, fileId: string, mode: "f" | "t"): Promise<Response> {
  const r = await resolveRoomShare(req.headers, token, roomFileLimiter, "file");
  if (r.kind === "throttled") return textResponse(ROOM_SHARE_THROTTLED_MESSAGE, 429);
  if (r.kind === "error") return textResponse(ROOM_SHARE_ERROR_MESSAGE, 503);
  if (r.kind === "unavailable") return textResponse(ROOM_SHARE_UNAVAILABLE_MESSAGE, 404);
  try {
    const file = await findPublicRoomFile(r.share.propertyId, fileId);
    if (!file) return textResponse(ROOM_SHARE_UNAVAILABLE_MESSAGE, 404);

    // 動画と 3D(8MB ずつ分けて置いてある)。縮小画像は無い。Range(bytes=a-b)に答える。
    if (file.kind === ROOM_FILE_KIND.video || file.kind === ROOM_FILE_KIND.model) {
      if (mode === "t") return textResponse(ROOM_SHARE_UNAVAILABLE_MESSAGE, 404);
      const ext =
        file.kind === ROOM_FILE_KIND.video
          ? file.mimeType === "video/quicktime" ? "mov" : "mp4"
          : (roomModelFormatFromName(file.fileName) ?? "bin");
      const base = { ...roomShareFileHeaders(file.mimeType, ext), "Accept-Ranges": "bytes" };
      const range = parseByteRange(req.headers.get("range"), file.fileSize);
      if (range === "invalid") {
        return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${file.fileSize}` } });
      }
      const start = range ? range.start : 0;
      const end = range ? range.end : file.fileSize - 1;
      const headers = new Headers({ ...base, "Content-Length": String(end - start + 1) });
      if (range) headers.set("Content-Range", `bytes ${start}-${end}/${file.fileSize}`);
      return new Response(chunkedByteStream(file.storageKey, file.fileSize, start, end), { status: range ? 206 : 200, headers });
    }

    // 写真・間取り図のページ: 配るたびに記録を外す(外せないものは配らない)。
    const useThumb = mode === "t" && !!file.thumbKey;
    const read = await getStorage().read(useThumb ? (file.thumbKey as string) : file.storageKey);
    const mime = useThumb ? "image/jpeg" : file.mimeType;
    const clean = read ? cleanPhotoForShare(read.body, mime) : null;
    const ext = IMAGE_EXT[mime];
    if (!clean || !ext) return textResponse(ROOM_SHARE_UNAVAILABLE_MESSAGE, 404);
    return new Response(new Uint8Array(clean), {
      status: 200,
      headers: { ...roomShareFileHeaders(mime, ext), "Content-Length": String(clean.length) },
    });
  } catch (err) {
    console.error("[room_share] file failed", { name: err instanceof Error ? err.name : "Unknown" });
    return textResponse(ROOM_SHARE_UNAVAILABLE_MESSAGE, 404);
  }
}
