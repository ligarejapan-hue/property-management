/**
 * /photos/<トークン>/… の入口の共通部分(ログイン不要・認証は proxy.ts の PUBLIC_PATHS "/photos/")。
 * 鍵が無い・形や署名が違う・期限切れ・無効・アーカイブした物件は、すべて同じ 404(見分けさせない)。
 */
import { clientRateKey, createRateLimiter } from "@/lib/public-rate-limit";
import { photoShareKey, verifyPhotoShareToken } from "./token";
import { loadOpenShare, type OpenShare } from "./store";
import { PHOTO_SHARE_THROTTLED_MESSAGE, PHOTO_SHARE_UNAVAILABLE_MESSAGE, photoPageHeaders, renderPhotoShareMessage } from "./public-page";

/** 形や署名の違うトークンを試す端末を止める(ページと写真で同じ枠)。 */
export const badShareTokenLimiter = createRateLimiter({ limit: 20, windowMs: 600_000 }, { onOverflow: "deny" });
/** ページを開く回数(同じ相手から1分に60回)。 */
export const sharePageLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 }, { onOverflow: "allow" });
/** 写真1枚ずつ(一覧の小さな写真・拡大・保存)。1ページ最大100枚なので多めに。 */
export const sharePhotoLimiter = createRateLimiter({ limit: 600, windowMs: 60_000 }, { onOverflow: "allow" });
/** ZIP: 同じ相手から1時間に10回・1つのリンクで1時間に30回。 */
export const shareZipIpLimiter = createRateLimiter({ limit: 10, windowMs: 3_600_000 }, { onOverflow: "deny" });
export const shareZipLinkLimiter = createRateLimiter({ limit: 30, windowMs: 3_600_000 }, { onOverflow: "deny" });

const HTML = "text/html; charset=utf-8";
export const shareMessage = (text: string, status: number): Response =>
  new Response(renderPhotoShareMessage(text), { status, headers: photoPageHeaders(HTML) });
export const unavailable = (): Response => shareMessage(PHOTO_SHARE_UNAVAILABLE_MESSAGE, 404);
export const throttled = (): Response => shareMessage(PHOTO_SHARE_THROTTLED_MESSAGE, 429);

export type ResolveResult = { kind: "ok"; share: OpenShare; ip: string } | { kind: "response"; response: Response };

/**
 * トークンを確かめてリンクを読む。limiter はその入口の回数の枠(ページ・写真)。
 * 間違ったトークンは badShareTokenLimiter で数える(DB を見る前に落とす)。
 */
export async function resolveShare(req: Request, rawToken: string, limiter: { hit(k: string): boolean }, scope: string): Promise<ResolveResult> {
  const ip = clientRateKey(req.headers);
  if (!limiter.hit(`photo-${scope}:${ip}`) || !badShareTokenLimiter.wouldAllow(`photo-bad:${ip}`)) {
    return { kind: "response", response: throttled() };
  }
  const key = photoShareKey();
  const publicId = key ? verifyPhotoShareToken(rawToken, key) : null;
  if (!publicId) {
    badShareTokenLimiter.hit(`photo-bad:${ip}`);
    return { kind: "response", response: unavailable() };
  }
  try {
    const share = await loadOpenShare(publicId, new Date());
    if (!share) return { kind: "response", response: unavailable() };
    return { kind: "ok", share, ip };
  } catch (err) {
    console.error("[photo_share] load failed", { name: err instanceof Error ? err.name : "Unknown" });
    return { kind: "response", response: shareMessage("ただいま表示できません。しばらくしてからもう一度お試しください。", 503) };
  }
}

/** 「/t/3」の 3 → 0 始まりの番号。範囲外・形が違えば null。 */
export function photoIndexOf(raw: string, count: number): number | null {
  if (!/^[1-9][0-9]{0,2}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= count ? n - 1 : null;
}
