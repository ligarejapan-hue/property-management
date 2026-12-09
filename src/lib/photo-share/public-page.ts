import crypto from "crypto";
import { photoShareExpiresOn } from "./constants";

/**
 * 相手が開くページ(/photos/<トークン>)の HTML(2026-12-09 発注者・承認済みの画面イメージ③④)。
 * ⚠出すのは会社名・電話・ロゴ・題名(担当が書いたもの)・枚数・期限・写真だけ。住所・所有者名・物件ID・撮影位置・
 *   写真の元の名前や説明は渡さない=引数に無い。
 * ⚠外部のフォント・画像・スクリプトを読まない。ロゴは data: で埋め込む。
 * ⚠トークンは HTML に入れない。写真・保存の URL はスクリプトが今の URL から作る(お客様の書類提出と同じ)。
 */

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** /photos/ のページに付けるヘッダ。画像は同じ場所('self')と埋め込み(data:)だけ。 */
export function photoPageHeaders(contentType: string, nonce?: string): Record<string, string> {
  const pageSources = nonce ? ` img-src 'self' data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';` : "";
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": `default-src 'none';${pageSources} form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
  };
}

/** 写真・ZIP の応答に付けるヘッダ。 */
export function photoFileHeaders(contentType: string, disposition: string): Record<string, string> {
  return {
    "Content-Type": contentType,
    "Content-Disposition": disposition,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
}

export const PHOTO_SHARE_UNAVAILABLE_MESSAGE = "このリンクは使えません。担当者へご連絡ください。";
export const PHOTO_SHARE_THROTTLED_MESSAGE = "アクセスが集中しています。しばらくしてからもう一度お試しください。";
export const newPhotoPageNonce = (): string => crypto.randomBytes(16).toString("base64");

const STYLE = `*{box-sizing:border-box}
body{margin:0;background:#f9fafb;color:#111827;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif}
header{background:#fff;border-bottom:1px solid #e5e7eb;padding:12px 16px;display:flex;align-items:center;gap:10px}
header img{height:36px;width:auto}
header .co{font-weight:700;font-size:15px}
main{max-width:960px;margin:0 auto;padding:16px;display:flex;flex-direction:column;gap:14px}
h1{margin:0;font-size:20px;line-height:1.4}
.meta{font-size:13px;color:#4b5563}.meta b{color:#b45309}
.all{display:flex;align-items:center;justify-content:center;min-height:48px;border-radius:8px;background:#1d4ed8;color:#fff;font-weight:700;text-decoration:none;font-size:16px}
.hint{margin:0;font-size:12px;color:#4b5563}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
@media (min-width:640px){.grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (min-width:900px){.grid{grid-template-columns:repeat(4,minmax(0,1fr))}}
figure{margin:0;background:#fff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;display:flex;flex-direction:column}
figure a.v{display:block;aspect-ratio:4/3;background:#e5e7eb}
figure img{width:100%;height:100%;object-fit:contain;display:block}
figcaption{padding:6px 8px;display:flex;align-items:center;gap:6px;font-size:12px;color:#374151}
figcaption span{flex:1}
figcaption a{font-size:13px;font-weight:700;min-height:36px;display:inline-flex;align-items:center;padding:0 10px;border:1px solid #bfdbfe;border-radius:6px;color:#1d4ed8;text-decoration:none}
footer{border-top:1px solid #e5e7eb;background:#fff;padding:16px;font-size:12px;color:#4b5563;display:flex;flex-direction:column;gap:2px;align-items:flex-start}
footer .n{font-weight:700;color:#111827;font-size:14px}footer a{color:#1d4ed8}
.empty{background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:20px;font-size:14px}`;

/* 写真・保存の URL を今の URL から作る(トークンを HTML に書かない)。 */
const SCRIPT = `(function(){var b=location.pathname.replace(/\\/+$/,"");
document.querySelectorAll("[data-t]").forEach(function(e){e.setAttribute("src",b+"/t/"+e.getAttribute("data-t"))});
document.querySelectorAll("[data-v]").forEach(function(e){e.setAttribute("href",b+"/v/"+e.getAttribute("data-v"))});
document.querySelectorAll("[data-d]").forEach(function(e){e.setAttribute("href",b+"/d/"+e.getAttribute("data-d"))});
document.querySelectorAll("[data-zip]").forEach(function(e){e.setAttribute("href",b+"/zip")});})();`;

const telHref = (tel: string): string => `tel:${tel.replace(/[^0-9+]/g, "")}`;

function jpDate(expiresAt: Date): string {
  const [y, m, d] = photoShareExpiresOn(expiresAt).split("-").map(Number);
  const w = "日月火水木金土"[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}月${d}日(${w})`;
}

export function renderPhotoSharePage(input: {
  companyName: string; companyTel: string | null; logo: string | null;
  /** 写真の番号(URL の /t/<番号>)。作ったときの並びで、消えた写真の番号は飛ぶ。 */
  title: string | null; numbers: number[]; expiresAt: Date; nonce: string;
}): string {
  const count = input.numbers.length;
  const logo = input.logo && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(input.logo)
    ? `<img src="${esc(input.logo)}" alt="">` : "";
  const tel = input.companyTel?.trim() ? `<a href="${esc(telHref(input.companyTel))}">${esc(input.companyTel.trim())}</a>` : "";
  const heading = input.title?.trim() ? esc(input.title.trim()) : "写真";
  const figures = input.numbers.map((n, i) => {
    return `<figure><a class="v" data-v="${n}" target="_blank" rel="noopener noreferrer"><img data-t="${n}" alt="写真 ${i + 1}" loading="lazy"></a><figcaption><span>写真 ${i + 1}</span><a data-d="${n}" download>保存</a></figcaption></figure>`;
  }).join("");
  const body = count > 0
    ? `<a class="all" data-zip download>まとめて保存(ZIP・${count}枚)</a>
<p class="hint">1枚ずつ保存するときは、写真の下の「保存」を押してください。写真を押すと大きく表示します。</p>
<div class="grid">${figures}</div>`
    : `<p class="empty">お見せできる写真がありません。担当者へご連絡ください。</p>`;
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>${heading}</title><style nonce="${input.nonce}">${STYLE}</style></head><body>
<header>${logo}<span class="co">${esc(input.companyName)}</span></header>
<main>
<div><h1>${heading}</h1><div class="meta">${count}枚 ・ <b>${jpDate(input.expiresAt)}まで</b> ご覧いただけます</div></div>
${body}
<noscript><p>写真を表示するには JavaScript を有効にしてください。</p></noscript>
</main>
<footer><span class="n">${esc(input.companyName)}</span>${tel}<span>このページは、受け取った方だけが見られるリンクです。</span></footer>
<script nonce="${input.nonce}">${SCRIPT}</script></body></html>`;
}

/** 使えないリンク。期限切れ・無効・存在しないを見分けられないよう同じ画面(会社名も出さない)。 */
export function renderPhotoShareMessage(message: string): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>写真</title></head><body><p>${esc(message)}</p></body></html>`;
}
