/**
 * /photos/<トークン> の各入口の中身(route.ts は薄くこれを呼ぶ)。
 */
import { photoKeysOf, readStoredBytes, loadCompanyForSharePage, countShareUse, photoZipEntries } from "./store";
import { cleanPhotoForShare } from "./clean-image";
import { attachmentDisposition, PUBLIC_PHOTO_BASE_NAME } from "./names";
import { photoSerial } from "./constants";
import { zipStream } from "./zip";
import { newPhotoPageNonce, photoFileHeaders, photoPageHeaders, renderPhotoSharePage } from "./public-page";
import { publicZipSlots, withRelease } from "./slots";
import {
  photoPositionOf, resolveShare, sharePageLimiter, sharePhotoLimiter, shareZipIpLimiter, shareZipLinkLimiter,
  shareMessage, throttled, unavailable,
} from "./public-route";

const MIME_OF: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** ページ。開いた回数を数える。 */
export async function handleSharePage(req: Request, token: string): Promise<Response> {
  const r = await resolveShare(req, token, sharePageLimiter, "page");
  if (r.kind === "response") return r.response;
  try {
    const company = await loadCompanyForSharePage();
    await countShareUse(r.share.id, "view");
    const nonce = newPhotoPageNonce();
    const html = renderPhotoSharePage({
      ...company, title: r.share.title, numbers: r.share.photos.map((p) => p.position + 1), expiresAt: r.share.expiresAt, nonce,
    });
    return new Response(html, { status: 200, headers: photoPageHeaders("text/html; charset=utf-8", nonce) });
  } catch (err) {
    console.error("[photo_share] page failed", { name: err instanceof Error ? err.name : "Unknown" });
    return shareMessage("ただいま表示できません。しばらくしてからもう一度お試しください。", 503);
  }
}

/**
 * 写真1枚。mode: t=一覧の小さな写真(あればサムネイル)・v=大きく表示・d=保存(保存した回数を数える)。
 * どれも位置情報を外したものだけを出す。
 */
export async function handleSharePhoto(req: Request, token: string, rawIndex: string, mode: "t" | "v" | "d"): Promise<Response> {
  const r = await resolveShare(req, token, sharePhotoLimiter, "photo");
  if (r.kind === "response") return r.response;
  const position = photoPositionOf(rawIndex);
  const photo = position === null ? undefined : r.share.photos.find((p) => p.position === position);
  if (!photo) return unavailable();
  const keys = photoKeysOf(r.share.propertyId, photo);
  if (!keys) return unavailable();
  try {
    const useThumb = mode === "t" && keys.thumbKey !== null;
    const raw = await readStoredBytes(useThumb ? keys.thumbKey! : keys.fileKey);
    const clean = raw ? cleanPhotoForShare(raw, useThumb ? "image/jpeg" : photo.mimeType) : null;
    if (!clean) return unavailable();
    const ext = useThumb ? "jpg" : keys.ext;
    const serial = photoSerial(photo.position, r.share.slots);
    const name = `${PUBLIC_PHOTO_BASE_NAME}_${serial}.${ext}`;
    const disposition = mode === "d" ? attachmentDisposition(name, `photo_${serial}.${ext}`) : "inline";
    if (mode === "d") await countShareUse(r.share.id, "download");
    return new Response(new Uint8Array(clean), { status: 200, headers: { ...photoFileHeaders(MIME_OF[ext], disposition), "Content-Length": String(clean.length) } });
  } catch (err) {
    console.error("[photo_share] photo failed", { name: err instanceof Error ? err.name : "Unknown" });
    return unavailable();
  }
}

/** まとめて保存(ZIP)。流しながら作る。保存した回数を数える。 */
export async function handleShareZip(req: Request, token: string): Promise<Response> {
  const r = await resolveShare(req, token, sharePhotoLimiter, "zip-page");
  if (r.kind === "response") return r.response;
  if (r.share.photos.length === 0) return unavailable();
  const ipKey = `photo-zip:${r.ip}`;
  const linkKey = `photo-zip-link:${r.share.id}`;
  if (!shareZipIpLimiter.wouldAllow(ipKey) || !shareZipLinkLimiter.wouldAllow(linkKey)) return throttled();
  const release = publicZipSlots.acquire();
  if (!release) return throttled();
  shareZipIpLimiter.hit(ipKey);
  shareZipLinkLimiter.hit(linkKey);
  await countShareUse(r.share.id, "download");
  const total = r.share.slots;
  const entries = photoZipEntries(
    r.share.propertyId, r.share.photos,
    (i, ext) => `${PUBLIC_PHOTO_BASE_NAME}_${photoSerial(i, total)}.${ext}`,
    cleanPhotoForShare,
  );
  return new Response(withRelease(zipStream(entries), release), {
    status: 200,
    headers: photoFileHeaders("application/zip", attachmentDisposition(`${PUBLIC_PHOTO_BASE_NAME}.zip`, "photos.zip")),
  });
}
