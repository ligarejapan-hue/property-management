/**
 * 公開LP(設計 2026-09-08 §2.4)。React を使わない純関数。unsubscribe-page.ts と同じ作り。
 *  - 全ての動的値は escapeHtml。図(renderFigureHtml)だけは自前生成の固定 HTML/SVG としてそのまま埋める。
 *  - 見た目は 2026-10 の見本(発注者承認)どおり。会社固有の固定情報(ロゴ・受付時間・提携先など)は lp-brand.ts。
 *  - 画像は元の縦横比のまま(height:auto・object-fit:cover や aspect-ratio で切り落とさない=発注者ルール 2026-10-06)。
 *  - CSS は inline・外部読み込みなし。スマホ(〜767px)=1列+画面下の固定バー、PC(768px〜)=中央1列 760px。
 *  - <script> は電話タップ送信の固定文字列(live のみ)・申込フォーム・チェック札(live のみ)。token は jsString(JSON.stringify を
 *    </script>-safe にしたもの)で埋める。
 */
import { GOOGLE_ADS_SEND_TO_RE, googleConversionTarget } from "./google-conversion";
import { lpStampHiddenFields } from "./lp-form-stamp";
import { LP_CLICK_ID_KEEP_SCRIPT } from "./lp-click-ids";
import {
  LP_RECAPTCHA_ACTION,
  LP_RECAPTCHA_TOKEN_FIELD,
  lpRecaptchaCreditHtml,
  lpRecaptchaFormAttr,
  lpRecaptchaHeadHtml,
  lpSalesNoticeHtml,
} from "./lp-recaptcha-shared";
import { escapeHtml } from "./templates/index";
import { LP_MARKET_CSS, lpMarketSectionHtml } from "./lp-market";
import { renderFigureHtml, type FigureOptions } from "./lp-figures";
import { jaHeadingHtml, jaWrapHtml } from "./ja-line-break";
import { LP_BRAND, type LpBrandImage } from "./lp-brand";
import { formatPhoneJp } from "../phone-format-jp";
import type { LpRenderInput, LpImage, LpFormInput, LpPublicInput } from "./lp-render-input";
import { PUBLIC_PAGE_HEADERS } from "./unsubscribe-page";
import { INQUIRY_LIMITS, HONEYPOT_FIELD, INQUIRY_ERROR_MESSAGES } from "./inquiry-input";
export { PUBLIC_PAGE_HEADERS } from "./unsubscribe-page";

export const LP_CTA_LABEL = "無料査定を申し込む";
export { SERIF as LP_SERIF };
const CONTACT_ID = "contact";
export const INQUIRY_SECTION_ID = "inquiry";

/** 公開LP用の応答ヘッダ。外部読み込みなしを regex ではなくブラウザに強制させる(CSP)。
 *  - `connect-src 'self'` = 電話タップの送信先が自分自身のときだけ通る(これが無いと sendBeacon/fetch ごと遮断される)。
 *  - `form-action 'self'` / `base-uri 'none'` = 万一 HTML に細工が入っても外部へ送出・相対URLの付け替えをさせない。
 *  preview route(社内プレビュー・iframe埋め込み)は呼び出し側で frame-ancestors 'self' に上書きする。 */
export const LP_PAGE_HEADERS: Readonly<Record<string, string>> = {
  ...PUBLIC_PAGE_HEADERS,
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

/** JSON.stringify の出力を <script> タグ内にそのまま埋め込んでも安全な文字列にする。
 *  "</script>" のような文字列が値に含まれていても要素を閉じない(U+003C/E/&をエスケープ)。 */
export function jsString(s: string): string {
  return JSON.stringify(s).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

// 2026-10 の見本(発注者承認)の色と書体。外部の書体は CSP(default-src 'none')で読めないため、端末の明朝体を使う。
const SERIF = "'Hiragino Mincho ProN','Yu Mincho','YuMincho','Noto Serif JP','BIZ UDPMincho',serif";
const CSS = [
  ":root{color-scheme:light}",
  "*{box-sizing:border-box}",
  "body{margin:0;background:#f6f1e7;color:#2b2a26;font-family:-apple-system,BlinkMacSystemFont,'Hiragino Kaku Gothic ProN','Yu Gothic UI','Noto Sans JP',sans-serif;font-size:16px;line-height:1.75;-webkit-text-size-adjust:100%}",
  // 下の余白=固定ボタン(約93px)+ホームバーのある iPhone の安全域(内部レビュー 2026-10-19)
  "main{margin:0 auto;padding:0 0 calc(110px + env(safe-area-inset-bottom))}",
  `h1,h2,h3,.dl-when,.flow li::before,.faq .q,.faq .a b,.flow-total{font-family:${SERIF}}`,
  "h1{font-size:25px;line-height:1.5;margin:0 0 12px;letter-spacing:.02em}",
  "h2{font-size:21px;line-height:1.55;margin:0 0 12px;letter-spacing:.02em}",
  "h2::before{content:\"\";display:block;width:28px;height:3px;background:#0e6b5c;border-radius:2px;margin-bottom:10px}",
  // 見出しの折り返しは行の長さをそろえる(スマホで1〜2文字だけ次の行に落ちるのを防ぐ。2026-10-21 見本 B)
  "h1,h2{text-wrap:balance}",
  // 見出し・実例の題と札・質問は、文節の切れ目(<wbr>)でだけ折る。1文節が1行に収まらないときだけ字の途中で折る。
  "h1,h2,.case summary strong,.case-tag,.faq .qt{word-break:keep-all;overflow-wrap:anywhere}",
  "h3{font-size:18px;margin:4px 0 4px}",
  "p{margin:0 0 12px}",
  "a{color:#0a5246}",
  ".band{background:#f7ebdd;color:#a85f1b;font-weight:700;text-align:center;padding:8px 12px;font-size:14px}",
  // ── 上部(ロゴ・電話) ──
  ".top{background:#fffdf8;border-bottom:1px solid #ddd3bf;border-top:3px solid #0e6b5c}",
  ".top-in{max-width:760px;margin:0 auto;padding:10px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}",
  // ロゴ側が縮み、電話側は折り返さない(2026-10-21 見本 A)。受付時間は「お電話でのご相談」と時間の2行(.hours)。
  // ロゴ下の一言は 375px 以上なら1行に収まる。それより狭い端末では切らずに折り返す(内部レビュー 2026-10-21)。
  ".brand{min-width:0;flex:1 1 auto}",
  ".brand-link{display:block;line-height:0}",
  ".brand img{display:block;width:150px;max-width:40vw;height:auto}",
  ".brand small{display:block;margin-top:4px;font-size:11px;color:#5d594f;line-height:1.4}",
  ".top-tel{flex:none;text-align:right;font-size:12px;color:#5d594f;line-height:1.4}",
  ".top-tel .hours{display:block}",
  ".top-tel a{display:block;font-size:19px;font-weight:700;color:#0e6b5c;text-decoration:none;letter-spacing:.04em;font-variant-numeric:tabular-nums}",
  // ── ヒーロー(画像は元の縦横比のまま=height:auto・切り落としなし。発注者ルール 2026-10-06) ──
  ".hero{display:block;width:100%;height:auto;background:#ece4d3}",
  // スマホでは絵を少し内側に置いて角を付ける(2026-10-19 見本)。幅を狭めるだけで比率はそのまま。
  "main>.hero{width:calc(100% - 24px);margin:12px auto 0;border-radius:14px}",
  ".wrap{padding:16px 16px 20px}",
  ".eyebrow{display:inline-block;font-size:13px;font-weight:700;color:#0e6b5c;border:1px solid #0e6b5c;border-radius:999px;padding:1px 10px;margin:0 0 10px}",
  ".lead{color:#5d594f;font-size:16px}",
  ".promises{list-style:none;margin:14px 0 18px;padding:0;display:flex;flex-wrap:wrap;gap:8px}",
  ".promises li{background:#fffdf8;border:1px solid #ddd3bf;border-radius:999px;padding:4px 12px 4px 30px;font-size:14px;font-weight:700;position:relative}",
  ".promises li::before{content:\"\";position:absolute;left:11px;top:50%;width:10px;height:6px;margin-top:-5px;border-left:2.5px solid #0e6b5c;border-bottom:2.5px solid #0e6b5c;transform:rotate(-45deg)}",
  ".cta-row{display:grid;gap:10px;margin:8px 0}",
  ".cta{display:block;background:#0e6b5c;color:#fff;text-align:center;text-decoration:none;border-radius:12px;padding:14px;font-size:17px;font-weight:700;min-height:44px;box-shadow:0 6px 16px rgba(14,107,92,.22);letter-spacing:.02em}",
  ".cta.secondary{background:#fffdf8;color:#0a5246;border:2px solid #0e6b5c;box-shadow:none}",
  // ── 本文の節 ──
  "section{margin:30px 0}",
  ".media{margin:10px 0 14px}",
  ".media img,img.fig{display:block;width:100%;height:auto;border-radius:12px;background:#ece4d3}",
  ".figure{margin:12px 0}",
  ".fig-svg svg{display:block;width:100%;height:auto;border-radius:12px;border:1px solid #ddd3bf;background:#fff}",
  ".dots{margin:0 0 12px;padding-left:1.3em}",
  ".dots li{margin:2px 0}",
  ".small-note{font-size:13px;color:#5d594f;line-height:1.7;margin-top:10px}",
  // 「くわしく」で開く畳み(2026-10-19 見本): 長い文章だけの節・期限の補足・同意文。押せる所は44px以上。
  "details.more{margin:6px 0 0}",
  "details.more summary{cursor:pointer;list-style:none;font-size:13px;font-weight:700;color:#0a5246;min-height:44px;display:inline-flex;align-items:center;gap:6px}",
  "details.more summary::-webkit-details-marker{display:none}",
  "details.more summary::before{content:\"＋\";display:inline-grid;place-items:center;width:18px;height:18px;border-radius:50%;background:#e3efe9;font-size:12px}",
  "details.more[open] summary::before{content:\"－\"}",
  "details.more .more-body{margin-top:4px;font-size:14px;color:#3d3a33}",
  "details.more .more-body p:last-child,details.more .more-body ul:last-child{margin-bottom:0}",
  // チェック札(□ の行)。押すと緑に。選んだ内容はスクリプトが申込欄へ入れる。
  ".checks{list-style:none;margin:0 0 12px;padding:0;display:grid;gap:6px}",
  ".check label{display:grid;grid-template-columns:24px 1fr;gap:10px;align-items:start;background:#fffdf8;border:1.5px solid #ddd3bf;border-radius:12px;padding:9px 12px;cursor:pointer;line-height:1.55;min-height:44px;position:relative}",
  ".check input{position:absolute;opacity:0;width:1px;height:1px}",
  ".check .box{width:24px;height:24px;border:2px solid #ddd3bf;border-radius:6px;background:#f6f1e7;display:grid;place-items:center}",
  ".check .box::after{content:\"\";width:12px;height:7px;border-left:3px solid #fffdf8;border-bottom:3px solid #fffdf8;transform:rotate(-45deg) translate(1px,-1px);opacity:0}",
  ".check input:checked~.box{background:#0e6b5c;border-color:#0e6b5c}",
  ".check input:checked~.box::after{opacity:1}",
  ".check input:focus-visible~.box{outline:3px solid #f6d96b;outline-offset:2px}",
  ".check label:has(input:checked){border-color:#0e6b5c;background:#e3efe9}",
  ".check-result{background:#e3efe9;border-radius:12px;padding:12px;margin:0 0 12px}",
  ".check-msg{font-weight:700;margin:0 0 10px}",
  // 案内役
  ".guide{display:grid;grid-template-columns:96px 1fr;gap:14px;align-items:start;background:#fffdf8;border:1px solid #ddd3bf;border-radius:14px;padding:14px}",
  ".guide p{font-size:15px;line-height:1.7}",
  ".guide-fig{margin:0;display:grid;gap:4px;justify-items:center}",
  ".guide-img{display:block;width:96px;height:auto;border-radius:12px;border:3px solid #e3efe9}",
  ".guide-fig figcaption{font-size:10px;color:#5d594f;text-align:center;line-height:1.3}",
  ".guide-name{font-weight:700;color:#0e6b5c;font-size:14px;margin:0 0 4px}",
  ".guide h2{font-size:18px}",
  ".guide h2::before{display:none}",
  // 期限の年表
  ".deadline{background:#fffdf8;border:1px solid #ddd3bf;border-radius:14px;padding:14px 12px 6px}",
  ".dl-list{list-style:none;margin:0;padding:0}",
  ".dl-item{display:grid;grid-template-columns:84px 1fr;gap:10px;position:relative;padding-bottom:12px}",
  ".dl-item::before{content:\"\";position:absolute;left:42px;top:32px;bottom:0;width:2px;background:#ddd3bf}",
  ".dl-item:last-child::before{display:none}",
  ".dl-when{align-self:start;background:#ece4d3;border-radius:8px;text-align:center;padding:5px 2px;font-weight:700;font-size:13px;line-height:1.35;position:relative;z-index:1}",
  ".dl-item.key .dl-when{background:#0e6b5c;color:#fffdf8}",
  ".dl-what strong{display:block;font-size:15px}",
  ".dl-item.key .dl-what strong{color:#0e6b5c}",
  ".dl-what span{display:block;font-size:13px;color:#5d594f;line-height:1.6}",
  ".dl-what span+span{margin-top:4px}",
  ".dl-what details.more{margin:2px 0 0}",
  // 流れ
  ".flow{list-style:none;margin:0;padding:0;counter-reset:step;display:grid;gap:6px}",
  ".flow li{counter-increment:step;display:grid;grid-template-columns:32px 1fr;gap:10px;align-items:start;background:#fffdf8;border:1px solid #ddd3bf;border-radius:12px;padding:9px 12px}",
  ".flow li::before{content:counter(step);width:32px;height:32px;border-radius:50%;background:#e3efe9;color:#0e6b5c;font-weight:700;font-size:15px;display:grid;place-items:center}",
  ".flow strong{display:block;font-size:15px}",
  ".flow span{display:block;font-size:13px;color:#5d594f;line-height:1.55}",
  ".flow-total{margin:8px 0 0;font-weight:700;color:#0e6b5c;font-size:16px}",
  // 段階のあいだの線・「3〜6か月」の帯・冒頭の写真の枠・税の特例の数字の札(発注者承認 2026-10-29)
  ".flow li{position:relative}",
  ".flow-link{position:absolute;left:27px;bottom:-8px;width:2px;height:10px;background:#0e6b5c;border-radius:2px;z-index:2;transform-origin:top}",
  ".flow-months{margin:10px 0 0}",
  ".flow-mbar{position:relative;height:10px;border-radius:999px;background:#ece4d3;overflow:hidden}",
  ".flow-mbar u{position:absolute;top:0;bottom:0;left:0;width:50%;background:#e3efe9}",
  ".flow-mbar i{position:absolute;top:0;bottom:0;left:50%;width:50%;background:#0e6b5c;border-radius:999px}",
  ".flow-mscale{display:flex;justify-content:space-between;font-size:12px;color:#5d594f;margin-top:4px;font-variant-numeric:tabular-nums}",
  ".hero-zoom{display:block;width:calc(100% - 24px);margin:12px auto 0;border-radius:14px;overflow:hidden;background:#ece4d3}",
  ".hero-zoom>.hero{width:100%;margin:0;border-radius:0}",
  ".h1-ph{display:inline}",
  ".tax-card{display:grid;gap:8px;background:#fffdf8;border:1px solid #e6dfd0;border-radius:14px;padding:14px;margin:4px 0 6px;box-shadow:0 1px 2px rgba(43,42,38,.04)}",
  ".tax-card .tax-lbl{font-size:13px;font-weight:700;color:#5d594f;margin:0}",
  `.tax-big{font-family:${SERIF};font-size:40px;line-height:1.15;font-weight:700;color:#0e6b5c;font-variant-numeric:tabular-nums;margin:0}`,
  ".tax-big small{font-size:17px;color:#2b2a26;margin:0 4px}",
  ".tax-card .tax-note{font-size:12.5px;color:#5d594f;margin:0}",
  ".tax-tl{position:relative;padding-top:22px}",
  ".tax-axis{position:relative;height:4px;border-radius:999px;background:#ece4d3}",
  ".tax-reach{position:absolute;top:0;right:0;bottom:0;left:0;border-radius:999px;background:#0e6b5c;transform-origin:left}",
  ".tax-ticks{display:grid;grid-template-columns:repeat(4,1fr);font-size:11.5px;line-height:1.4;color:#5d594f;margin-top:6px}",
  ".tax-ticks span:last-child{text-align:right;color:#0e6b5c;font-weight:700}",
  ".tax-pin{position:absolute;top:0;right:0;font-size:11px;font-weight:700;color:#fff;background:#0e6b5c;border-radius:6px;padding:1px 8px}",
  // 売る・貸す・しばらく持つ(2026-10-19 見本: 絵を左に小さく置いた1行ずつの一覧。絵は元の比率のまま)
  ".options{display:grid;grid-template-columns:1fr;gap:8px}",
  ".options.three{grid-template-columns:1fr}",
  ".opt-card{display:grid;grid-template-columns:64px 1fr;grid-template-rows:auto auto;gap:2px 12px;align-items:center;text-align:left;background:#fffdf8;border:1px solid #ddd3bf;border-radius:12px;padding:10px 12px}",
  ".opt-card h3{font-size:16px;margin:0;align-self:end}",
  ".opt-img{grid-row:1/3;width:64px;max-width:64px;margin:0;display:block;height:auto;border-radius:10px;align-self:center}",
  ".opt-card p{font-size:13px;color:#5d594f;line-height:1.55;margin:0;text-align:left;align-self:start}",
  // 窓口はひとつ
  ".network{background:#fffdf8;border:1px solid #ddd3bf;border-radius:14px;padding:10px 4px;display:grid;gap:8px;justify-items:center;text-align:center}",
  ".net-svg{display:block;width:100%;max-width:300px;height:auto}",
  // よくある質問
  ".faq details{background:#fffdf8;border:1px solid #ddd3bf;border-radius:12px;margin:6px 0}",
  ".faq summary{cursor:pointer;list-style:none;display:grid;grid-template-columns:24px 1fr;gap:10px;align-items:start;padding:11px 12px;font-weight:700;line-height:1.5;min-height:44px}",
  ".faq summary::-webkit-details-marker{display:none}",
  ".faq .q{color:#0e6b5c;font-size:17px;line-height:1.3}",
  ".faq .a{display:grid;grid-template-columns:24px 1fr;gap:10px;padding:0 14px 14px}",
  ".faq .a b{font-size:19px;line-height:1.4}",
  ".faq .a p{margin:0}",
  // ご相談の例(押すと広がる札)。続く札どうしは詰めて並べる。
  ".cases{display:grid;gap:12px;margin:0 0 36px}",
  "section.case{margin:0}",
  ".cases-head{margin:36px 0 4px}",
  ".case details{background:#fffdf8;border:1px solid #ddd3bf;border-radius:14px}",
  ".case summary{cursor:pointer;list-style:none;display:grid;gap:4px;padding:16px;min-height:44px}",
  ".case summary::-webkit-details-marker{display:none}",
  ".case-tag{justify-self:start;font-size:12px;font-weight:700;color:#0e6b5c;background:#e3efe9;border-radius:999px;padding:1px 10px}",
  `.case summary strong{font-family:${SERIF};font-size:18px;line-height:1.55}`,
  ".case-more{justify-self:start;font-size:14px;font-weight:700;color:#0a5246}",
  ".case-more::after{content:\" ▾\"}",
  ".case details[open] .case-more{display:none}",
  ".case-body{padding:0 16px 8px;border-top:1px dashed #ddd3bf;padding-top:12px;color:#3d3a33}",
  // 実例の札を横一列に並べてスワイプで送る形(発注者決定 2026-10-10・案B)。CASES_SCRIPT が .swipe を付けたときだけ効く
  // (JS なし・動きを減らす設定では上の2列の札のまま)。縦のスクロールと指2本の拡大は普通にできる(pan-y pinch-zoom=@codex #501 R2)。
  ".cases.swipe{display:block;overflow:hidden;touch-action:pan-y pinch-zoom;padding:4px 0 0}",
  ".cases.swipe .case-track{position:relative;display:flex;gap:14px;align-items:flex-start;will-change:transform;cursor:grab}",
  ".cases.swipe .case-track>.case{flex:0 0 min(82%,340px);transition:none}",
  ".cases.swipe .case-track.snap,.cases.swipe .case-track.snap>.case{transition:transform .45s cubic-bezier(.2,.7,.2,1),opacity .45s ease}",
  ".cases.swipe .case-track.dragging{cursor:grabbing;user-select:none;-webkit-user-select:none}",
  ".cases.swipe .case-nav{display:flex;align-items:center;justify-content:center;gap:14px;margin-top:14px}",
  ".cases.swipe .case-nav .arrow{flex:none;font:inherit;font-size:22px;line-height:1;width:44px;height:44px;border-radius:50%;border:1px solid #ddd3bf;background:#fffdf8;color:#0a5246;cursor:pointer}",
  ".cases.swipe .case-nav .arrow:disabled{opacity:.35;cursor:default}",
  // 札が多いとき(本文の見出しは最大30)も狭い画面からはみ出さないよう、点は折り返す(@codex #501 R1)
  ".cases.swipe .case-dots{display:flex;flex-wrap:wrap;justify-content:center;gap:8px 10px;min-width:0}",
  ".cases.swipe .case-dots button{width:12px;height:12px;padding:0;border:0;border-radius:50%;background:#ddd3bf;cursor:pointer}",
  ".cases.swipe .case-dots button.on{background:#0e6b5c;transform:scale(1.25)}",
  ".cases.swipe .case-nav button:focus-visible{outline:3px solid #0e6b5c;outline-offset:2px}",
  ".cases.swipe .case-hint{margin:6px 0 0;text-align:center;font-size:13px;color:#6b665b}",
  // 会社案内
  ".company{background:#fffdf8;border:1px solid #ddd3bf;border-radius:12px;padding:14px 16px;font-size:14px}",
  ".company .co-logo{display:block;width:120px;height:auto;margin-bottom:6px}",
  ".company p{margin:0}",
  ".company .name{font-weight:700;font-size:17px}",
  ".company .contact{color:#5d594f;white-space:pre-wrap;word-break:break-all}",
  ".company .hours,.company .co-hp,.company .co-addr,.company .co-lic{color:#5d594f;margin:4px 0 0}",
  ".tel{display:block;margin-top:12px}",
  ".inquiry{background:#fffdf8;border:1px solid #ddd3bf;border-radius:12px;padding:16px}",
  ".inquiry fieldset{border:0;margin:0;padding:0;min-width:0}",
  ".inquiry label{display:block;margin:0 0 14px;font-weight:700}",
  ".inquiry .req,.inquiry .opt{display:inline-block;margin-left:8px;font-size:12px;font-weight:700;border-radius:4px;padding:0 6px;vertical-align:2px}",
  ".inquiry .req{background:#a85f1b;color:#fff}",
  ".inquiry .opt{background:#e6ebe9;color:#4a5b5e}",
  ".inquiry input,.inquiry textarea{display:block;width:100%;margin-top:6px;font:inherit;font-size:16px;font-weight:400;padding:10px 12px;border:1px solid #b9c6c2;border-radius:8px;background:#fff;color:#1f2a2d;min-height:44px}",
  ".inquiry textarea{min-height:120px;resize:vertical}",
  ".inquiry .pref{display:flex;flex-wrap:wrap;gap:8px 18px;margin-top:6px;font-weight:400}",
  ".inquiry .pref label{display:flex;align-items:center;gap:6px;margin:0;font-weight:400;min-height:44px}",
  ".inquiry .pref input,.inquiry .consent input{width:auto;min-height:0;margin:0}",
  ".inquiry .privacy{font-size:14px;color:#4a5b5e;background:#f6f7f6;border-radius:8px;padding:10px 12px;margin:6px 0 0;white-space:normal}",
  ".inquiry details.privacy-more{margin:4px 0 12px}",
  // 申込欄の頭の一言と電話(2026-10-19 見本)
  ".inq-lead{margin:-4px 0 12px;color:#5d594f;font-size:14px}",
  ".inq-lead b{color:#0e6b5c}",
  ".inq-tel{font-size:14px;color:#5d594f;margin:0 0 12px;padding:10px 12px;background:#f6f1e7;border-radius:8px}",
  // 電話番号は途中(「03-」など)で折り返さない(2026-10-21 見本 E)
  ".inq-tel a{font-weight:700;color:#0e6b5c;text-decoration:none;font-size:17px;white-space:nowrap;display:inline-block}",
  ".inquiry .consent{display:flex;align-items:center;gap:8px;font-weight:700;min-height:44px}",
  ".inquiry button{margin-top:12px;width:100%;border:0;cursor:pointer;font:inherit;font-size:17px;font-weight:700}",
  ".inquiry fieldset:disabled button{background:#9fb3ae;cursor:not-allowed}",
  ".inquiry .fld-err{color:#b42318;font-weight:700;font-size:14px;margin:-8px 0 14px}",
  ".inquiry input.invalid,.inquiry textarea.invalid{border-color:#b42318;box-shadow:0 0 0 1px #b42318}",
  ".inquiry .consent input.invalid,.inquiry .pref input.invalid{outline:2px solid #b42318;outline-offset:2px}",
  ".inquiry .inq-note{color:#a85f1b;background:#f7ebdd;border-radius:8px;padding:10px 12px;margin:0 0 14px;font-weight:700;font-size:14px}",
  ".inq-msg{color:#a8481a;background:#fbeadf;border-radius:8px;padding:10px 12px;margin:8px 0;font-weight:700}",
  ".inq-msg ul{margin:0;padding-left:1.2em}",
  ".inq-done{color:#1f2a2d;background:#e8f1ee;border-radius:8px;padding:14px 12px;margin:0;font-weight:700}",
  ".hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}",
  // 配信停止は見つけやすく・押しやすく(2026-10-29 LP点検: 濃さ AA・押せる高さ44px)
  ".unsub{margin-top:28px;font-size:14px;color:#5d594f;text-align:center}",
  ".unsub a{color:#5d594f;display:inline-block;min-height:44px;line-height:44px}",
  // 枠線を薄く・影を少し(2026-10-19 見本)。色・書体・文章は変えない。
  ".check label,.guide,.deadline,.flow li,.opt-card,.network,.faq details,.case details,.company,.inquiry,.promises li{border-color:#e6dfd0;box-shadow:0 1px 2px rgba(43,42,38,.04)}",
  // 写真つきの節: スマホでも写真を左に小さく置く(2026-10-19 見本)。写真は元の比率のまま。
  ".split{display:grid;grid-template-columns:104px minmax(0,1fr);gap:12px;align-items:start}",
  ".split .media{margin:4px 0 0}",
  ".split .media img{border-radius:10px}",
  ".split h2{font-size:18px}",
  ".split h2::before{width:22px;margin-bottom:6px}",
  // ── 画面下の固定ボタン(申込・電話)。スマホも PC も(発注者決定 2026-10-19)。
  //    BAR_SCRIPT が「冒頭のボタンと申込欄が見えていない間」だけ .show を付ける。JS なしでは画面の外に隠れたまま
  //    (冒頭と申込欄に同じボタンがあるので困らない)。IntersectionObserver が無い端末では最初から出す。
  // 隠れている間は visibility も切る(Tab キーや読み上げが見えないボタンに届かないように)。出すときは即、隠すときは滑り終えてから。
  ".bar{display:block;position:fixed;left:0;right:0;bottom:0;z-index:50;transform:translateY(110%);visibility:hidden;transition:transform .35s cubic-bezier(.2,.7,.2,1),visibility 0s .35s;background:rgba(255,253,248,.97);border-top:1px solid #e6dfd0;box-shadow:0 -6px 20px rgba(43,42,38,.08);backdrop-filter:saturate(1.2) blur(6px);padding:8px 12px calc(8px + env(safe-area-inset-bottom))}",
  ".bar.show{transform:none;visibility:visible;transition:transform .35s cubic-bezier(.2,.7,.2,1),visibility 0s}",
  ".bar-in{max-width:760px;margin:0 auto;display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center}",
  ".bar.single .bar-in{grid-template-columns:1fr}",
  ".bar-note{grid-column:1/-1;font-size:12px;color:#5d594f;text-align:center;line-height:1.4;margin:0 0 2px}",
  ".bar-note b{color:#0e6b5c}",
  ".bar .cta{padding:12px;font-size:16px;margin:0;max-width:none;min-width:0}",
  ".bar .cta.secondary{padding:12px 16px;white-space:nowrap}",
  "@media (max-width: 767px){",
  "  .bar .cta{font-size:16px}",
  // 絵つきの節(2026-10-21 見本 C): スマホでは絵の横に見出しだけを置き、本文(段落・箇条書き・ボタン)は絵の下いっぱいに広げる。
  // .sec-body を display:contents にして中身を直接の格子の子にする(PC は 768px 以上の指定のまま=2列)。
  "  .split{align-items:center}",
  "  .split .media{margin:0}",
  "  .split .sec-body{display:contents}",
  "  .split h2{margin:0}",
  "  .split .sec-body>:not(h2){grid-column:1/-1;margin:2px 0 0}",
  // 案内役の札(見本 D): 絵の横に名乗りと見出し、本文は絵の下いっぱいに。
  "  .guide{align-items:center;gap:10px 14px}",
  "  .guide>div{display:contents}",
  "  .guide-fig{grid-row:1/3;align-self:center}",
  "  .guide .guide-name,.guide h2{grid-column:2;margin:0}",
  "  .guide .guide-name{align-self:end}",
  "  .guide h2{align-self:start}",
  "  .guide>div>:not(.guide-name):not(h2){grid-column:1/-1;margin:4px 0 0}",
  "}",
  "@media (min-width: 768px){",
  "  main{max-width:760px;padding:24px 0 calc(110px + env(safe-area-inset-bottom))}",
  "  .hero-zoom{width:100%;margin:0}",
  "  .hero{border-radius:14px}",
  "  main>.hero{width:100%;margin:0}",
  "  .wrap{padding:24px 8px}",
  "  h1{font-size:32px}",
  "  h2{font-size:24px}",
  "  .cta{max-width:420px;margin:0 auto}",
  "  .cta-row{grid-template-columns:1fr 1fr}",
  "  .cta-row .cta{max-width:none;margin:0}",
  "  .split{grid-template-columns:200px minmax(0,1fr);gap:20px;align-items:center}",
  "  .split .media{margin:0}",
  "  .split h2{font-size:22px}",
  "  .guide{grid-template-columns:132px 1fr;padding:20px}",
  "  .guide-img{width:132px;height:auto}",
  "  .options{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}",
  "  .options.three{grid-template-columns:repeat(3,minmax(0,1fr))}",
  "  .opt-card{grid-template-columns:72px 1fr;padding:12px 14px}",
  "  .opt-img{width:72px;max-width:72px;height:auto}",
  "  .opt-card h3{font-size:17px}",
  "  .opt-card p{font-size:14px;line-height:1.6}",
  "  .net-svg{max-width:360px}",
  "  .cases{grid-template-columns:1fr 1fr;align-items:start}",
  "  .bar-in{grid-template-columns:1fr auto auto;gap:12px}",
  "  .bar.single .bar-in{grid-template-columns:1fr auto}",
  "  .bar-note{grid-column:1;text-align:left;font-size:13px;margin:0}",
  "  .bar .cta{min-width:260px}",
  "  .bar .cta.secondary{min-width:0}",
  "}",
  "@media (prefers-reduced-motion: reduce){*{scroll-behavior:auto!important;transition:none!important}}",
  // 印刷では動きの途中の状態を使わない(MOTION_SCRIPT が beforeprint で .anim も外す・2026-10-29 LP点検)
  "@media print{*,*::before,*::after{transition:none!important;animation:none!important}}",
  "html{scroll-behavior:smooth}",
  // ── 動き(発注者承認 2026-10-08・見本 https://claude.ai/artifact/YENL8ErHQuMSHP2cjhSXwD)──
  // 「動きを減らす」設定でない端末だけ。隠すのは MOTION_SCRIPT が html に .anim を付けたときだけ
  // (JS なし・IntersectionObserver なしでは最初から全部見える)。画像は切り取らない・拡大しない。
  "@media (prefers-reduced-motion: no-preference){",
  // 1. 節がふわっと浮かび上がる
  ".anim main section{opacity:0;transform:translateY(18px);transition:opacity .7s ease,transform .7s cubic-bezier(.2,.7,.2,1)}",
  ".anim .cases-head{opacity:0;transform:translateY(18px);transition:opacity .7s ease,transform .7s cubic-bezier(.2,.7,.2,1)}",
  ".anim main section.in,.anim .cases-head.in{opacity:1;transform:none}",
  // 2. ヒーロー: 絵がやわらかく明るくなり、言葉が順に出る。申込ボタンにときどき光
  ".anim .hero{opacity:0;filter:saturate(.6) brightness(1.08);transition:opacity 1.2s ease,filter 1.6s ease}",
  ".anim .hero.in{opacity:1;filter:none}",
  ".anim .wrap>.eyebrow,.anim .wrap>h1,.anim .wrap>.lead,.anim .promises li,.anim .wrap>.cta-row{opacity:0;transform:translateY(12px);transition:opacity .7s ease,transform .7s ease}",
  ".anim .hero-go>.eyebrow{transition-delay:.2s}.anim .hero-go>h1{transition-delay:.4s}.anim .hero-go>.lead{transition-delay:.6s}",
  ".anim .hero-go .promises li:nth-child(1){transition-delay:.8s}.anim .hero-go .promises li:nth-child(2){transition-delay:.95s}.anim .hero-go .promises li:nth-child(3){transition-delay:1.1s}",
  ".anim .hero-go>.cta-row{transition-delay:1.3s}",
  ".anim .hero-go>.eyebrow,.anim .hero-go>h1,.anim .hero-go>.lead,.anim .hero-go .promises li,.anim .hero-go>.cta-row{opacity:1;transform:none}",
  ".cta:not(.secondary){position:relative;overflow:hidden}",
  ".cta:not(.secondary)::after{content:\"\";position:absolute;top:0;bottom:0;width:40%;left:-60%;background:linear-gradient(100deg,transparent,rgba(255,255,255,.35),transparent);transform:skewX(-20deg);animation:lp-shine 5s ease-in-out 2.5s infinite;pointer-events:none}",
  "@keyframes lp-shine{0%,70%{left:-60%}85%,100%{left:130%}}",
  ".inquiry fieldset:disabled .cta::after{display:none}",
  // 3. 期限の年表: 縦線が伸び、札が順に現れ、「売却期限」がそっと脈打つ
  ".anim .dl-item{opacity:0;transform:translateX(-12px);transition:opacity .5s ease,transform .5s ease}",
  ".anim .dl-item::before{transform:scaleY(0);transform-origin:top;transition:transform .6s ease}",
  ".anim .deadline.in .dl-item{opacity:1;transform:none}",
  ".anim .deadline.in .dl-item::before{transform:scaleY(1)}",
  ".anim .deadline.in .dl-item:nth-child(1),.anim .deadline.in .dl-item:nth-child(1)::before{transition-delay:.1s}",
  ".anim .deadline.in .dl-item:nth-child(2),.anim .deadline.in .dl-item:nth-child(2)::before{transition-delay:.6s}",
  ".anim .deadline.in .dl-item:nth-child(3),.anim .deadline.in .dl-item:nth-child(3)::before{transition-delay:1.1s}",
  ".anim .deadline.in .dl-item:nth-child(4){transition-delay:1.6s}",
  ".anim .deadline.in .dl-item.key .dl-when{animation:lp-pulse 2.2s ease-out 2.3s 2}",
  "@keyframes lp-pulse{0%{box-shadow:0 0 0 0 rgba(14,107,92,.45)}100%{box-shadow:0 0 0 14px rgba(14,107,92,0)}}",
  // 4. 流れ: 段階の札ははじめから見せ、番号が1つ灯る→下へ線が伸びる→次の番号、の順。最後に「3〜6か月」の帯が伸びる(発注者承認 2026-10-29)
  // 2026-10-29 LP点検: 全部そろうまで約13秒かかり空の枠に見えたため、札は隠さず、番号と線だけを約3.7秒で灯す。
  ".anim .flow li::before{transition:background .35s ease,color .35s ease}",
  ".anim .flow-box.in .flow li::before{background:#0e6b5c;color:#fffdf8}",
  ".anim .flow-box.in .flow li:nth-child(1)::before{transition-delay:.2s}",
  ".anim .flow-box.in .flow li:nth-child(2)::before{transition-delay:.7s}",
  ".anim .flow-box.in .flow li:nth-child(3)::before{transition-delay:1.2s}",
  ".anim .flow-box.in .flow li:nth-child(4)::before{transition-delay:1.7s}",
  ".anim .flow-box.in .flow li:nth-child(5)::before{transition-delay:2.2s}",
  ".anim .flow-link{transform:scaleY(0);transition:transform .4s ease-in-out}",
  ".anim .flow-box.in .flow-link{transform:none}",
  ".anim .flow-box.in .flow li:nth-child(1) .flow-link{transition-delay:.45s}.anim .flow-box.in .flow li:nth-child(2) .flow-link{transition-delay:.95s}",
  ".anim .flow-box.in .flow li:nth-child(3) .flow-link{transition-delay:1.45s}.anim .flow-box.in .flow li:nth-child(4) .flow-link{transition-delay:1.95s}",
  ".anim .flow-mbar u,.anim .flow-mbar i{transform:scaleX(0);transform-origin:left;transition:transform .9s cubic-bezier(.2,.7,.2,1)}",
  ".anim .flow-box.in .flow-mbar u{transform:none;transition-delay:2.5s}",
  ".anim .flow-box.in .flow-mbar i{transform:none;transition-delay:2.8s}",
  // 10. 冒頭の写真が12秒かけてほんの少し寄る(枠の中で1.06倍)・見出しが文節ごとに出る・申込ボタンのまわりが1回だけ光る(発注者承認 2026-10-29)
  ".anim .hero-zoom>.hero.in{animation:lp-zoom 12s ease-out .3s both;transform-origin:55% 60%}",
  "@keyframes lp-zoom{from{transform:scale(1)}to{transform:scale(1.06)}}",
  ".anim .hero-go>h1 .h1-ph{animation:lp-phrase .7s cubic-bezier(.2,.7,.2,1) both}",
  ".anim .hero-go>h1 .h1-ph:nth-child(1){animation-delay:.45s}.anim .hero-go>h1 .h1-ph:nth-child(2){animation-delay:.7s}.anim .hero-go>h1 .h1-ph:nth-child(3){animation-delay:.95s}",
  ".anim .hero-go>h1 .h1-ph:nth-child(4){animation-delay:1.2s}.anim .hero-go>h1 .h1-ph:nth-child(5){animation-delay:1.45s}.anim .hero-go>h1 .h1-ph:nth-child(6){animation-delay:1.7s}",
  ".anim .hero-go>h1 .h1-ph:nth-child(n+7){animation-delay:1.95s}",
  "@keyframes lp-phrase{from{opacity:.12;filter:blur(3px)}to{opacity:1;filter:none}}",
  ".anim .hero-go>.cta-row .cta:not(.secondary){animation:lp-ring 1.3s ease-out 2.2s 1 both}",
  "@keyframes lp-ring{from{box-shadow:0 0 0 0 rgba(14,107,92,.45),0 6px 16px rgba(14,107,92,.22)}to{box-shadow:0 0 0 14px rgba(14,107,92,0),0 6px 16px rgba(14,107,92,.22)}}",
  // 11. 税の特例: 期限の線が伸び、札が出る(数字の数え上げは MOTION_SCRIPT)
  ".anim .tax-reach{transform:scaleX(0);transition:transform 1.2s cubic-bezier(.2,.7,.2,1) .5s}",
  ".anim section.in .tax-reach{transform:none}",
  ".anim .tax-pin{opacity:0;transition:opacity .4s ease 1.6s}",
  ".anim section.in .tax-pin{opacity:1}",
  // 12. 写真つきの節: 絵が左から入り、見出しの上の線が伸びる
  ".anim .split .media img{opacity:.2;transform:translateX(-12px);transition:opacity .7s ease .15s,transform .7s cubic-bezier(.2,.7,.2,1) .15s}",
  ".anim section.in .split .media img{opacity:1;transform:none}",
  ".anim .split h2::before{transform:scaleX(0);transform-origin:left;transition:transform .6s ease-out .45s}",
  ".anim section.in .split h2::before{transform:none}",
  // 5. 売る・貸す・持つ: 札が順に浮かび、絵がゆっくり揺れる
  ".anim .opt-card{opacity:0;transform:translateY(16px);transition:opacity .6s ease,transform .6s cubic-bezier(.2,.7,.2,1),box-shadow .3s ease}",
  ".anim .options.in .opt-card{opacity:1;transform:none}",
  ".anim .options.in .opt-card:nth-child(2){transition-delay:.2s}.anim .options.in .opt-card:nth-child(3){transition-delay:.4s}.anim .options.in .opt-card:nth-child(4){transition-delay:.6s}",
  ".options.in .opt-img{animation:lp-float 5s ease-in-out 1.2s infinite}",
  ".options.in .opt-card:nth-child(2) .opt-img{animation-delay:2s}.options.in .opt-card:nth-child(3) .opt-img{animation-delay:2.8s}.options.in .opt-card:nth-child(4) .opt-img{animation-delay:3.6s}",
  "@keyframes lp-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}",
  ".opt-card:hover{box-shadow:0 8px 24px rgba(43,42,38,.12)}",
  // 6. 窓口はひとつ: 真ん中から線が伸び(線は pathLength=1)、札が順に現れる。真ん中から波紋
  ".anim .net-svg line{stroke-dasharray:1;stroke-dashoffset:1;transition:stroke-dashoffset .7s ease}",
  ".anim .net-svg .net-pill{opacity:0;transition:opacity .4s ease}",
  ".anim .network.in .net-svg line{stroke-dashoffset:0}",
  ".anim .network.in .net-svg .net-pill{opacity:1}",
  ".net-ripple{transform-box:fill-box;transform-origin:center}",
  ".network.in .net-ripple{animation:lp-ripple 2.8s ease-out 1.2s infinite}",
  "@keyframes lp-ripple{0%{transform:scale(1);opacity:.5}100%{transform:scale(1.9);opacity:0}}",
  // 7. 案内役: ときどき小さく会釈する
  ".guide-img{transform-origin:50% 90%;animation:lp-nod 6s ease-in-out 1s infinite}",
  "@keyframes lp-nod{0%,80%,100%{transform:rotate(0)}86%{transform:rotate(-2.5deg)}92%{transform:rotate(1.5deg)}}",
  // 8. チェック札: チェックがはねる / 9. 実例の札: 開くと中身がすっと出る
  ".check input:checked~.box{animation:lp-pop .3s ease}",
  "@keyframes lp-pop{0%{transform:scale(.8)}60%{transform:scale(1.15)}100%{transform:scale(1)}}",
  ".case details[open] .case-body{animation:lp-drop .4s ease}",
  "@keyframes lp-drop{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}",
  "}",
].join("\n");

/**
 * 動きのスクリプト(固定文字列・live/社内プレビューの両方)。「動きを減らす」設定や IntersectionObserver が
 * 無い端末では何もしない(=.anim を付けない=最初から全部見える)。画面に入った部品に .in を付けるだけ。
 */
const MOTION_SCRIPT = [
  "(function(){",
  'if(!window.IntersectionObserver||!window.matchMedia||window.matchMedia("(prefers-reduced-motion: reduce)").matches||window.matchMedia("print").matches)return;',
  'var root=document.documentElement;try{',
  'root.classList.add("anim");',
  'var ts=document.querySelectorAll("main section,.cases-head,.deadline,.flow-box,.options,.network");',
  'var io=new IntersectionObserver(function(es){for(var i=0;i<es.length;i++){if(es[i].isIntersecting){es[i].target.classList.add("in");io.unobserve(es[i].target)}}},{threshold:0,rootMargin:"0px 0px -33% 0px"});',
  "for(var t=0;t<ts.length;t++){io.observe(ts[t])}",
  'var hero=document.querySelector(".hero"),wrap=document.querySelector("main>.wrap");',
  'requestAnimationFrame(function(){requestAnimationFrame(function(){if(hero){hero.classList.add("in")}if(wrap){wrap.classList.add("hero-go")}})});',
  // 動き出しは、部品の上の端が画面の下から1/3の位置まで上がってきたとき(発注者 2026-10-29)。
  // 安全網: 見張りがうまく動かない閲覧アプリでも、スクロール・画面の大きさ変更・読み込み完了のたびに位置を見て、
  // 同じ位置まで来た部品には .in を付ける(画面の外の部品は先に動かさない=6秒後に全部出す仕組みはやめた)。
  'function chk(){var h=document.querySelectorAll(".anim main section:not(.in),.anim .cases-head:not(.in),.deadline:not(.in),.flow-box:not(.in),.options:not(.in),.network:not(.in)");var lim=(window.innerHeight||document.documentElement.clientHeight)*0.67;for(var i=0;i<h.length;i++){if(h[i].getBoundingClientRect().top<lim){h[i].classList.add("in")}}}',
  'window.addEventListener("scroll",chk,{passive:true});window.addEventListener("resize",chk);window.addEventListener("load",chk);setTimeout(chk,1500);',
  // 2026-10-29 LP点検: スクロールしない閲覧(広告審査の巡回・ページの撮影)では冒頭より下が白く写った。
  // 8秒のあいだ一度もスクロール・操作が無ければ全部に .in を付ける(操作した人には今までどおり位置で出す)。
  // 印刷の前は動きをやめて全部見せる(数え上げも最後の数字に)。
  'var acted=false;function act(){acted=true}var evs=["scroll","pointerdown","keydown","wheel","touchstart"];for(var e=0;e<evs.length;e++){window.addEventListener(evs[e],act,{passive:true,once:true})}',
  'function revealAll(){var a=document.querySelectorAll(".anim main section:not(.in),.anim .cases-head:not(.in),.deadline:not(.in),.flow-box:not(.in),.options:not(.in),.network:not(.in)");for(var i=0;i<a.length;i++){a[i].classList.add("in")}}',
  "setTimeout(function(){if(!acted)revealAll()},8000);",
  'function showAll(){root.classList.remove("anim");var n=document.querySelectorAll("[data-count-to]");for(var i=0;i<n.length;i++){n[i].setAttribute("data-count-done","1");n[i].textContent=String(n[i].getAttribute("data-count-to")).replace(/\\B(?=(\\d{3})+(?!\\d))/g,",")}}',
  'window.addEventListener("beforeprint",showAll);var pm=window.matchMedia("print");function onPm(m){if(m.matches)showAll()}if(pm.addEventListener){pm.addEventListener("change",onPm)}else if(pm.addListener){pm.addListener(onPm)}',
  // 税の特例の数字: 位置まで来たら 0 から数え上げ、最後の方ほどゆっくり(約4.5秒)。動かない端末では最初から最後の数字のまま。
  'var cs=document.querySelectorAll("[data-count-to]");for(var c=0;c<cs.length;c++){(function(el){var to=Number(el.getAttribute("data-count-to"));if(!(to>0))return;var done=false;function fmt(n){return String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g,",")}',
  'function run(){if(done)return;done=true;var t0=null;function step(t){if(el.hasAttribute("data-count-done"))return;if(t0===null){t0=t}var k=Math.min(1,(t-t0)/4500);k=1-Math.pow(1-k,6);el.textContent=fmt(Math.round(to*k));if(k<1){requestAnimationFrame(step)}}requestAnimationFrame(step)}',
  'var o=new IntersectionObserver(function(es){for(var j=0;j<es.length;j++){if(es[j].isIntersecting){run();o.disconnect()}}},{threshold:0,rootMargin:"0px 0px -33% 0px"});o.observe(el)})(cs[c])}',
  '}catch(_){root.classList.remove("anim")}',
  "})();",
].join("");

/**
 * 実例の札を横一列に並べ、指のスワイプ(PC はマウスで引く・矢印・点)で1枚ずつ正面に送る(固定文字列・live/プレビュー両方)。
 * 発注者決定 2026-10-10(見本 https://claude.ai/artifact/9FAbNjEdPDrwkGhBKiq2my の案B)。
 * サーバーの HTML は押すと広がる札のまま。「動きを減らす」設定・札が1枚・JS なしでは組み替えない。
 * 組み替えの途中で失敗したら札を元の並びに戻す。引いたあとの指の離しで札が開かないようにし、横の札を押すとその札を正面へ。
 */
const CASES_SCRIPT = [
  "(function(){",
  'if(!window.matchMedia||window.matchMedia("(prefers-reduced-motion: reduce)").matches)return;',
  'var boxes=document.querySelectorAll(".cases");for(var b=0;b<boxes.length;b++){setup(boxes[b])}',
  'function mk(cls,txt,label){var e=document.createElement("button");e.type="button";if(cls){e.className=cls}e.textContent=txt;e.setAttribute("aria-label",label);return e}',
  "function setup(box){",
  'var cards=[];for(var c=box.firstElementChild;c;c=c.nextElementSibling){if(c.classList.contains("case")){cards.push(c)}}',
  "if(cards.length<2)return;",
  'var N=cards.length,track=document.createElement("div"),nav=document.createElement("div"),hint=document.createElement("p"),dw=document.createElement("div"),dots=[],prev,next;',
  "try{",
  'track.className="case-track";nav.className="case-nav";hint.className="case-hint";dw.className="case-dots";hint.textContent="左右にスワイプしてご覧ください";',
  // 横に隠れた札は「浮かび上がる動き」の見張りに入らないので、組み替えた札にはすぐ .in を付ける
  'for(var i=0;i<N;i++){track.appendChild(cards[i]);cards[i].classList.add("in")}',
  'prev=mk("arrow","‹","前の実例");next=mk("arrow","›","次の実例");',
  'for(var k=0;k<N;k++){dots.push(dw.appendChild(mk("",""," "+(k+1)+"件目の実例")))}',
  "nav.appendChild(prev);nav.appendChild(dw);nav.appendChild(next);",
  'box.appendChild(track);box.appendChild(nav);box.appendChild(hint);box.classList.add("swipe");',
  '}catch(_){for(var r=0;r<N;r++){box.appendChild(cards[r])}if(track.parentNode){track.parentNode.removeChild(track)}if(nav.parentNode){nav.parentNode.removeChild(nav)}if(hint.parentNode){hint.parentNode.removeChild(hint)}box.classList.remove("swipe");return}',
  "var pos=0,startX=0,startPos=0,pid=null,dragging=false,moved=false,suppress=false,lastDown=0;",
  "function center(i){return cards[i].offsetLeft+cards[i].offsetWidth/2}",
  "function stepW(){return(center(1)-center(0))||1}",
  "function at(p){if(p<=0)return center(0)+p*stepW();if(p>=N-1)return center(N-1)+(p-N+1)*stepW();var f=Math.floor(p);return center(f)+(p-f)*(center(f+1)-center(f))}",
  "function front(){return Math.max(0,Math.min(N-1,Math.round(pos)))}",
  "function paint(){",
  'track.style.transform="translateX("+(box.clientWidth/2-at(pos))+"px)";',
  'for(var i=0;i<N;i++){var d=Math.abs(i-pos);cards[i].style.transform="scale("+Math.max(0.9,1-d*0.1)+")";cards[i].style.opacity=String(Math.max(0.5,1-d*0.5))}',
  'var f=front();for(var j=0;j<N;j++){dots[j].classList.toggle("on",j===f);dots[j].setAttribute("aria-current",j===f?"true":"false")}',
  "prev.disabled=f===0;next.disabled=f===N-1}",
  // 正面以外で開いている札は閉じる(隠れた長い札の高さが残って、正面の札の下に空白ができないように=@codex #501 R1)
  'function go(t){pos=Math.max(0,Math.min(N-1,t));var f=front();for(var i=0;i<N;i++){var dd=i!==f?cards[i].querySelector("details[open]"):null;if(dd){dd.open=false}}track.classList.add("snap");paint()}',
  'prev.addEventListener("click",function(){go(front()-1)});next.addEventListener("click",function(){go(front()+1)});',
  'for(var q=0;q<N;q++){dots[q].addEventListener("click",(function(n){return function(){go(n)}})(q))}',
  'box.addEventListener("keydown",function(e){if(e.key==="ArrowRight"){go(front()+1)}else if(e.key==="ArrowLeft"){go(front()-1)}});',
  // 指で引く。押せる部品と開いた本文の上からは引かない(文字を選べるように)
  // 押し始めで、前の「引いたあとのクリック抑止」を解く(指で引いたあとはクリックが来ないことがあるため)
  'track.addEventListener("pointerdown",function(e){suppress=false;lastDown=Date.now();if(e.button>0)return;if(e.target.closest&&e.target.closest("a,input,label,textarea,select,.case-body"))return;dragging=true;moved=false;startX=e.clientX;startPos=pos;pid=e.pointerId});',
  // マウスのボタンが札の外で離されていたら、引くのをやめる(8px 動く前は捕捉していないため pointerup が届かない)
  'track.addEventListener("pointermove",function(e){if(!dragging||e.pointerId!==pid)return;if(e.pointerType==="mouse"&&e.buttons===0){dragging=false;if(moved){finish();go(Math.round(pos))}return}var dx=e.clientX-startX;',
  'if(!moved&&Math.abs(dx)>8){moved=true;track.classList.remove("snap");track.classList.add("dragging");try{track.setPointerCapture(pid)}catch(_){}}',
  "if(!moved)return;pos=Math.max(-0.35,Math.min(N-0.65,startPos-dx/stepW()));paint()});",
  'function finish(){dragging=false;track.classList.remove("dragging");suppress=true;setTimeout(function(){suppress=false},400)}',
  // 指を離したら近い札へ。軽く払っただけでも1枚は進む
  'track.addEventListener("pointerup",function(e){if(!dragging||e.pointerId!==pid)return;if(!moved){dragging=false;return}finish();var dx=e.clientX-startX,t=Math.round(pos);if(t===Math.round(startPos)&&Math.abs(dx)>40){t+=dx<0?1:-1}go(t)});',
  'track.addEventListener("pointercancel",function(e){if(!dragging||e.pointerId!==pid)return;if(!moved){dragging=false;return}finish();go(Math.round(pos))});',
  'function onClick(e){if(suppress){e.preventDefault();e.stopPropagation();suppress=false;return}var c=e.target.closest?e.target.closest(".case"):null;var i=cards.indexOf(c);if(i>=0&&i!==front()&&e.target.closest("summary")){e.preventDefault();go(i)}}',
  'track.addEventListener("click",onClick,true);',
  // Tab で横の札へ移ったら正面へ送る(押して移ったときは onClick に任せる)。箱は overflow:hidden でも
  // フォーカスで横にずれることがあるので、ずれは戻す(位置は transform だけで決める)
  'box.addEventListener("focusin",function(e){if(Date.now()-lastDown<600)return;var c=e.target.closest?e.target.closest(".case"):null;var i=cards.indexOf(c);box.scrollLeft=0;if(i>=0&&i!==front()){go(i)}});',
  'box.addEventListener("scroll",function(){if(box.scrollLeft){box.scrollLeft=0}});',
  'window.addEventListener("resize",paint);window.addEventListener("load",paint);paint()',
  "}",
  "})();",
].join("");

function img(image: LpImage, cls: string, alt: string, priority = false): string {
  const loadAttrs = priority ? `loading="eager" fetchpriority="high"` : `loading="lazy"`;
  return `<img class="${cls}" src="/lp-assets/${escapeHtml(image.publicId)}" width="${image.width}" height="${image.height}" alt="${escapeHtml(alt)}" ${loadAttrs} decoding="async" />`;
}

const CHECK_DEFAULT_MSG = "ひとつでも当てはまれば、ご相談いただけます。";

function isLineList(p: string, mark: string): boolean {
  const lines = p.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
  return lines.length > 0 && lines.every((l) => l.startsWith(mark));
}

/**
 * 段落を描く(2026-10 見本)。行がすべて「□」で始まる段落=タップで選べるチェック札、
 * すべて「・」=箇条書き、それ以外=段落。チェック札の下には「相談する」ボタン(ctaHtml)を添える。
 */
function paragraphs(ps: string[], ctaHtml = ""): string {
  return ps.map((p) => {
    const items = p.split("\n").map((l) => l.trim()).filter((l) => l.length > 0).map((l) => l.slice(1).trim()).filter((t) => t.length > 0);
    if (isLineList(p, "□")) {
      return `<ul class="checks">` +
        items.map((t) => `<li class="check"><label><input type="checkbox" data-check="1" value="${escapeHtml(t)}" /><span class="box" aria-hidden="true"></span><span>${escapeHtml(t)}</span></label></li>`).join("") +
        `</ul><div class="check-result"><p class="check-msg" data-check-msg="1" aria-live="polite">${CHECK_DEFAULT_MSG}</p>${ctaHtml}</div>`;
    }
    if (isLineList(p, "・")) return `<ul class="dots">${items.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`;
    return `<p>${escapeHtml(p).replace(/\n/g, "<br />")}</p>`;
  }).join("");
}

/**
 * チェック札のスクリプト(固定文字列)。選んだ数を知らせ、選んだ項目を申込フォームの「ご要望・ご質問」へ入れる。
 * 人が書き足した欄は上書きしない(空か、前回この仕組みで入れた文のままのときだけ入れる)。表示は textContent だけ。
 */
const CHECKLIST_SCRIPT = [
  "(function(){",
  'var bs=document.querySelectorAll("input[data-check]");if(!bs.length)return;',
  'var msgs=document.querySelectorAll("[data-check-msg]");',
  'var ta=document.querySelector("form[data-inquiry] textarea[name=message]");',
  `var MAX=${INQUIRY_LIMITS.message};var last="";`,
  'function up(){var t=[];for(var i=0;i<bs.length;i++){if(bs[i].checked){t.push("・"+bs[i].value)}}',
  `var s=t.length?t.length+"つ当てはまりました。この内容のまま、ご相談いただけます。":${jsString(CHECK_DEFAULT_MSG)};for(var k=0;k<msgs.length;k++){msgs[k].textContent=s}`,
  'if(ta&&(ta.value===""||ta.value===last)){var v=t.join("\\n");if(v.length>MAX){v=v.slice(0,MAX)}ta.value=v;last=v}}',
  'for(var j=0;j<bs.length;j++){bs[j].addEventListener("change",up)}',
  "})();",
].join("");

function formatTel(digits: string): string {
  return formatPhoneJp(digits).value;
}

/**
 * 画面内の入力チェック(ES5 の関数式の文字列)。送信前にブラウザで走らせ、足りない欄を
 * [{f: 欄の name, m: 文言}] で**画面の上から順に**返す(最初の欄へスクロールするため)。
 * ⚠発注者の指定(2026-09-26)=「進めないときは入力欄のところに赤字で注意書きをして、そこまでスクロール」。
 *   スマホのブラウザ任せの吹き出しは見えないことがあり、同意のチェック忘れで無言のまま止まっていた。
 * 判定は inquiry-input.ts の parseInquiryForm と同じ規則(サーバー側の検証が正本・ここは先回りの案内)。
 * 文言も同じ INQUIRY_ERROR_MESSAGES を埋める(二重管理にしない)。
 */
export const INQUIRY_CLIENT_CHECK_SOURCE = [
  "function(v){var E=[];",
  `var M=${jsString(JSON.stringify(INQUIRY_ERROR_MESSAGES))};M=JSON.parse(M);`,
  // 全角→半角(NFKC)が無い古いブラウザでは形式のチェックをしない(全角の正しい番号を弾かない・@codex #446 R2)。
  // 空・同意なしだけ注意し、形式はサーバー(parseInquiryForm)に任せる。
  'var canN=typeof "".normalize==="function";',
  'function n(s){s=String(s==null?"":s);if(canN){try{s=s.normalize("NFKC")}catch(_){}}return s.replace(/[\\u0000-\\u001f\\u007f]/g,"").trim()}',
  'var nm=n(v.name);if(nm===""){E.push({f:"name",m:M.name_required})}else if(canN&&/[0-9@]/.test(nm)){E.push({f:"name",m:M.name_invalid})}',
  // 電話番号の区切り(括弧・点・中黒・スラッシュ・各種ハイフン)は inquiry-input.ts の normalizePhone と同じ規則で「-」1つにそろえる
  // (発注者決定 2026-11-17。ここが古い規則のままだと、サーバーが受け付ける番号を送信前に止めてしまう)。
  'var ph=n(v.phone).replace(/\\s+/g,"").replace(/[\\u30fc\\u2212\\u2013\\u2014\\u2015\\u2010\\u2011\\u2012().\\u30fb/]/g,"-").replace(/-{2,}/g,"-").replace(/^-+|-+$/g,"");',
  `if(ph===""){E.push({f:"phone",m:M.phone_required})}else if(canN&&(ph.length>${INQUIRY_LIMITS.phone}||!/^[0-9+\\-]+$/.test(ph)||ph.replace(/[^0-9]/g,"").length<10)){E.push({f:"phone",m:M.phone_invalid})}`,
  'var em=n(v.email);if(canN&&em!==""&&!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(em)){E.push({f:"email",m:M.email_invalid})}',
  // v.ee=「どちらでも」もメールが要るフォーム(売却の代表LP の compare・question 案=form の data-either-email・parseInquiryForm の emailRequiredForEither と同じ)。
  'var pf=n(v.pref);if((pf==="email"||(v.ee===true&&pf==="either"))&&em===""){E.push({f:"email",m:M.email_required_for_pref})}',
  'if(!v.consent){E.push({f:"consent",m:M.consent_required})}',
  "return E}",
].join("");

/** 申込フォームの送信スクリプト(フォームが有効なときだけ出す・固定文字列)。
 *  - fetch/URLSearchParams/FormData があれば画面を離れずに送る(accept: application/json)。
 *    サーバーの指摘(422 等)は送信ボタンの上の .inq-msg に出し、入力はそのまま残す。
 *  - 無いブラウザは preventDefault せず従来どおり通常送信(JS なしと同じ)+二重送信防止だけ。
 *  - 表示は textContent / createElement だけで組む(innerHTML は使わない)。
 *  - bfcache から戻ったとき(pageshow)は送信ボタンを押せる状態に戻す。 */
const INQUIRY_FORM_SETUP = [
  "function(f){",
  "if(!f)return;",
  // ボット対策(公開ページだけ・lp-form-stamp.ts): 入力欄に触れた・押した・キーを押したら隠し欄 lp_js を "1" に。
  // 欄が無いページ(DM 用の /t/<token>)では何もしない。値を入れるだけで、送信は止めない。
  'var J=f.querySelector(\'input[name="lp_js"]\');if(J){var mk=function(){J.value="1"};' +
    'var EV=["focusin","pointerdown","mousedown","touchstart","keydown"];for(var ei=0;ei<EV.length;ei++){f.addEventListener(EV[ei],mk,{capture:true,passive:true})}}',
  'var M={done:"お申し込みを受け付けました。内容を確認のうえ、担当者からご連絡いたします。",' +
    'preview:"まだお申し込みを受け付けていません。お急ぎの場合はお電話ください。",' +
    'throttled:"アクセスが集中しています。しばらく時間をおいてもう一度お試しください。",' +
    'fail:"お申し込みを完了できませんでした。少し時間をおいてもう一度お試しいただくか、お電話ください。"};',
  "var sending=false;",
  'function btn(){return f.querySelector("button[type=submit]")}',
  "function enable(){sending=false;var b=btn();if(b){b.disabled=false}}",
  'function box(){return f.querySelector(".inq-msg")}',
  "function show(lines,asList){var x=box();if(!x)return;while(x.firstChild){x.removeChild(x.firstChild)}" +
    'if(asList){var ul=document.createElement("ul");for(var i=0;i<lines.length;i++){var li=document.createElement("li");li.textContent=lines[i];ul.appendChild(li)}x.appendChild(ul)}' +
    "else{x.textContent=lines[0]}x.hidden=false;if(x.scrollIntoView){x.scrollIntoView({block:\"center\"})}}",
  // ── 画面内の入力チェック(ブラウザ任せの吹き出しは止める=JS なしのときだけ required が効く) ──
  `f.noValidate=true;var CK=${INQUIRY_CLIENT_CHECK_SOURCE};`,
  "function errEl(k){return f.querySelector('[data-err-for=\"'+k+'\"]')}",
  "function fieldOf(k){return f.querySelector('[name=\"'+k+'\"]')}",
  'function clearErrs(){var ps=f.querySelectorAll(".fld-err");for(var i=0;i<ps.length;i++){ps[i].hidden=true;ps[i].textContent=""}var bad=f.querySelectorAll(".invalid");for(var j=0;j<bad.length;j++){bad[j].classList.remove("invalid");bad[j].removeAttribute("aria-invalid")}}',
  "function vals(){var c=fieldOf(\"consent\");var p=f.querySelector('input[name=\"contactPref\"]:checked');" +
    'function val(k){var el=fieldOf(k);return el?el.value:""}' +
    'return{name:val("name"),phone:val("phone"),email:val("email"),pref:p?p.value:"",consent:!!(c&&c.checked),ee:f.getAttribute("data-either-email")==="1"}}',
  "function flag(errs){for(var i=0;i<errs.length;i++){var p=errEl(errs[i].f);if(p){p.textContent=errs[i].m;p.hidden=false}" +
    'var el=fieldOf(errs[i].f);if(el){el.classList.add("invalid");el.setAttribute("aria-invalid","true")}}' +
    'var first=errEl(errs[0].f)||fieldOf(errs[0].f);if(first&&first.scrollIntoView){first.scrollIntoView({block:"center"})}' +
    "var fe=fieldOf(errs[0].f);if(fe&&fe.focus){try{fe.focus({preventScroll:true})}catch(_){fe.focus()}}}",
  // 直した欄の注意を消す。連絡方法を変えたときは、それに連動する「メールが空」の注意(メール欄)も消す(@codex #446 R4)。
  'var DEP={contactPref:"email"};' +
  'function clearField(k){var p=errEl(k);if(p){p.hidden=true;p.textContent=""}' +
    'var same=f.querySelectorAll(\'[name="\'+k+\'"]\');for(var i=0;i<same.length;i++){same[i].classList.remove("invalid");same[i].removeAttribute("aria-invalid")}}',
  'function onEdit(e){var t=e.target;if(!t||!t.name)return;clearField(t.name);if(DEP[t.name]){clearField(DEP[t.name])}}',
  'f.addEventListener("input",onEdit);f.addEventListener("change",onEdit);',
  // 申込完了の合図(広告用の公開ページの Google のタグが受けてコンバージョンを送る・値は含めない・DM 用のページでは誰も受けない)。
  // silent(=サーバーが機械送信とみなして記録しなかった)のときは合図を出さない(@codex #535 P2)。
  'function done(silent){while(f.firstChild){f.removeChild(f.firstChild)}var p=document.createElement("p");p.className="inq-done";p.setAttribute("role","status");p.textContent=M.done;f.appendChild(p);' +
    'if(!silent){try{document.dispatchEvent(new CustomEvent("lp:inquiry-done"))}catch(_){}}}',
  "function handle(d){var k=d&&d.result;" +
    'if(k==="done"){done(d.silent===true);return}' +
    'if(k==="invalid"){var ms=[];if(d.messages&&d.messages.length){for(var i=0;i<d.messages.length;i++){if(typeof d.messages[i]==="string"){ms.push(d.messages[i])}}}' +
    "if(ms.length){show(ms,true);enable();return}}" +
    'if(k==="preview"){show([M.preview]);enable();return}' +
    'if(k==="throttled"){show([M.throttled]);enable();return}' +
    "show([M.fail]);enable()}",
  'f.addEventListener("submit",function(e){',
  "if(sending){e.preventDefault();return}",
  // 足りない欄があれば送らず、その欄の下に赤字の注意+最初の欄までスクロール(発注者指定)。
  "clearErrs();var errs=CK(vals());if(errs.length){e.preventDefault();flag(errs);return}",
  "var body=null;",
  // 古いブラウザの new URLSearchParams(formData) は黙って "[object FormData]" になるため、forEach で文字列欄だけ詰める。
  'if(!window.fetch||!window.URLSearchParams||!window.FormData){body=null}else{try{var fd=new FormData(f);if(typeof fd.forEach==="function"){var q=new URLSearchParams();fd.forEach(function(v,k){if(typeof v==="string"){q.append(k,v)}});body=q.toString()}}catch(_){body=null}}',
  // 送れないときは preventDefault せず通常送信(JS なしと同じ)。二重送信防止だけ残す。
  'if(body===null){var b0=btn();if(b0){setTimeout(function(){b0.disabled=true},0)}return}',
  "e.preventDefault();sending=true;var b=btn();if(b){b.disabled=true}var x=box();if(x){x.hidden=true}",
  'function send(bd){fetch(f.action,{method:"POST",headers:{"accept":"application/json","content-type":"application/x-www-form-urlencoded;charset=UTF-8"},body:bd,credentials:"same-origin"})' +
    ".then(function(r){return r.json()}).then(handle,function(){show([M.fail]);enable()})}",
  // reCAPTCHA v3(公開ページでキーがあるときだけ=form の data-rc-sitekey・lp-recaptcha-shared.ts): 送る直前に券を取って欄に足す。
  // 読み込みを最大3秒待ち、全体で4秒たっても券が返らなければ券なしで送る(受け口は「未確認」=通常の扱い・取りこぼさない)。
  'var rk=f.getAttribute("data-rc-sitekey");if(!rk){send(body);return}',
  `var fin=false;function go(t){if(fin)return;fin=true;send(typeof t==="string"&&t!==""?body+(body?"&":"")+"${LP_RECAPTCHA_TOKEN_FIELD}="+encodeURIComponent(t):body)}`,
  'setTimeout(function(){go("")},4000);',
  "var w0=Date.now();(function wait(){var g=window.grecaptcha;" +
    `if(g&&g.ready&&g.execute){try{g.ready(function(){try{g.execute(rk,{action:"${LP_RECAPTCHA_ACTION}"}).then(go,function(){go("")})}catch(_){go("")}})}catch(_){go("")}return}` +
    'if(Date.now()-w0>3000){go("");return}setTimeout(wait,100)})();',
  "});",
  'window.addEventListener("pageshow",function(){var b=btn();if(b){b.disabled=false}sending=false});',
  "}",
].join("");
/** 今の LP: ページの最初の申込フォームだけに付ける(1ページ1フォーム)。 */
const INQUIRY_SUBMIT_SCRIPT = `(function(){var f=document.querySelector("form[data-inquiry]");if(!f)return;(${INQUIRY_FORM_SETUP})(f)})();`;
/** 1ページに申込フォームが2つある見た目(売却の代表LP の form 案・lp-design-pages.ts)用: すべての申込フォームに同じ動きを付ける。 */
export const INQUIRY_SUBMIT_ALL_FORMS_SCRIPT = `(function(){var fs=document.querySelectorAll("form[data-inquiry]");for(var i=0;i<fs.length;i++){(${INQUIRY_FORM_SETUP})(fs[i])}})();`;

/** 入力欄の直下に出す赤字の注意書きの置き場(画面内チェックが textContent で埋める・初期は隠す)。 */
export function fieldError(name: string): string {
  return `<p class="fld-err" data-err-for="${name}" role="alert" hidden></p>`;
}

/**
 * 画面下の固定ボタンの出し入れ(固定文字列・live/プレビュー両方)。冒頭のボタン(.wrap>.cta-row)と申込欄(#inquiry)の
 * どちらも見えていない間だけ .show を付ける(同じボタンが二重に見えない)。「動きを減らす」設定でも出す(動きではなく導線)。
 * IntersectionObserver が無い端末・見張りの途中で失敗したときは最初から出す。
 */
const BAR_SCRIPT = [
  "(function(){",
  'var bar=document.querySelector(".bar");if(!bar)return;',
  'if(!window.IntersectionObserver){bar.classList.add("show");return}',
  'var hero=document.querySelector(".wrap>.cta-row"),inq=document.querySelector("#inquiry");',
  "var hv=!!hero,iv=false;",
  'function up(){bar.classList.toggle("show",!hv&&!iv)}',
  "try{var io=new IntersectionObserver(function(es){for(var i=0;i<es.length;i++){if(es[i].target===hero){hv=es[i].isIntersecting}else if(es[i].target===inq){iv=es[i].isIntersecting}}up()},{threshold:0.05});",
  "if(hero){io.observe(hero)}if(inq){io.observe(inq)}}",
  'catch(_){bar.classList.add("show")}',
  "})();",
].join("");

/** 広告の印の隠し欄(フォーム名は readAdParams が読む URL の鍵と同じ)。空の印は出さない。 */
export const AD_HIDDEN_FIELDS = [
  ["utmSource", "utm_source"], ["utmMedium", "utm_medium"], ["utmCampaign", "utm_campaign"],
  ["utmTerm", "utm_term"], ["utmContent", "utm_content"], ["gclid", "gclid"],
  // 広告のクリックID(2026-12-20・lp-click-ids.ts)。値は readAdParams が許可リストで確かめたものだけが来る。
  ["gbraid", "gbraid"], ["wbraid", "wbraid"], ["yclid", "yclid"], ["oppref", "oppref"],
] as const;

function formSection(form: LpFormInput, telHref: string | null, phone: string | null, pub: LpPublicInput | null): string {
  const privacy = escapeHtml(form.privacyText).replace(/\n/g, "<br />");
  const pref = (value: string, label: string) =>
    `<label><input type="radio" name="contactPref" value="${value}" />${label}</label>`;
  // 広告用の公開ページだけ: 物件が分からないので所在地の欄(任意)と、どの広告から来たかの隠し欄(設計 2026-10-20)。
  const addressField = pub
    ? `<label>物件の所在地<span class="opt">任意</span><input name="propertyAddress" type="text" maxlength="${INQUIRY_LIMITS.propertyAddress}" autocomplete="off" placeholder="例: 世田谷区○○ 1-2-3(分かる範囲で)" /></label>${fieldError("propertyAddress")}`
    : "";
  const adHidden = pub
    ? AD_HIDDEN_FIELDS.map(([field, name]) => {
        const v = pub.adParams[field];
        return v ? `<input type="hidden" name="${name}" value="${escapeHtml(v)}" />` : "";
      }).join("") + lpStampHiddenFields(pub.formStamp, true)
    : "";
  // 申込欄の頭に安心の一言(お名前と電話だけで送れる=必須が2つだけなのは parseInquiryForm の規則どおり)と電話の案内(2026-10-19 見本)。
  const lead = `<p class="inq-lead"><b>お名前と電話番号だけ</b>でお送りいただけます(ほかは任意)。査定・ご相談は無料で、売却を前提にしません。</p>`;
  const tel = telHref && phone
    ? `<p class="inq-tel">お電話でも承ります(${escapeHtml(LP_BRAND.phoneHours)}) <a href="${telHref}" data-phone-tap="1">${escapeHtml(formatTel(phone))}</a></p>`
    : "";
  return `<section class="inquiry" id="${INQUIRY_SECTION_ID}"><h2>${escapeHtml(LP_CTA_LABEL)}</h2>${lead}${tel}` +
    `<form method="post" action="${escapeHtml(form.action)}" data-inquiry="1"${pub && !form.disabled ? lpRecaptchaFormAttr(pub.recaptchaSiteKey) : ""}>` +
    // 送付前は欄がすべて入力できない。上部の帯だけでは気づかれない(2026-09-26 実機テスト)ので、フォームの中にも理由を書く。
    (form.disabled ? `<p class="inq-note">この宛先はまだ送付前のため、入力とお申し込みはできません(社内確認用の表示です。「送付済み」にすると入力できます)。</p>` : "") +
    `<fieldset${form.disabled ? " disabled" : ""}>` +
    `<label>お名前<span class="req">必須</span><input name="name" type="text" required maxlength="${INQUIRY_LIMITS.name}" autocomplete="name" /></label>${fieldError("name")}` +
    `<label>電話番号<span class="req">必須</span><input name="phone" type="tel" required maxlength="${INQUIRY_LIMITS.phone}" inputmode="tel" autocomplete="tel" placeholder="例: 09012345678(ハイフンなしでも可)" /></label>${fieldError("phone")}` +
    addressField +
    `<label>メールアドレス<span class="opt">任意</span><input name="email" type="email" maxlength="${INQUIRY_LIMITS.email}" autocomplete="email" /></label>${fieldError("email")}` +
    `<div><strong>ご希望の連絡方法</strong><span class="opt">任意</span><div class="pref">${pref("phone", "電話")}${pref("email", "メール")}${pref("either", "どちらでも")}</div></div>` +
    `<label>連絡のつきやすい時間帯<span class="opt">任意</span><input name="contactTime" type="text" maxlength="${INQUIRY_LIMITS.contactTime}" placeholder="例: 平日18時以降" /></label>` +
    `<label>ご要望・ご質問<span class="opt">任意</span><textarea name="message" maxlength="${INQUIRY_LIMITS.message}" rows="4"></textarea></label>` +
    adHidden +
    `<div class="hp" aria-hidden="true"><label>この欄は空のままにしてください<input name="${HONEYPOT_FIELD}" type="text" tabindex="-1" autocomplete="off" /></label></div>` +
    // 同意文は畳む(2026-10-19 見本)。同意のチェックは畳まない。
    `<details class="more privacy-more"><summary>個人情報の取り扱いについて</summary><div class="privacy">${privacy}` +
    `<br />詳しくは当社の<a href="${escapeHtml(LP_BRAND.privacyPolicyUrl)}" target="_blank" rel="noopener">プライバシーポリシー</a>をご覧ください。</div></details>` +
    `<label class="consent"><input type="checkbox" name="consent" value="yes" required />個人情報の取り扱いに同意する</label>${fieldError("consent")}` +
    `<div class="inq-msg" role="alert" aria-live="assertive" hidden></div>` +
    // 送信ボタンの直前のお断り文(公開ページだけ・2026-12-14 発注者)。
    (pub ? lpSalesNoticeHtml("light") : "") +
    `<button type="submit" class="cta">${escapeHtml(LP_CTA_LABEL)}</button>` +
    `</fieldset></form></section>`;
}

/** 会社固有の静的画像(public/lp-assets/brand/)。元の縦横比の実寸を width/height に持つ。 */
function brandImg(image: LpBrandImage, cls: string, eager = false): string {
  return `<img class="${cls}" src="${escapeHtml(image.src)}" width="${image.width}" height="${image.height}" alt="${escapeHtml(image.alt)}" ${eager ? 'loading="eager"' : 'loading="lazy"'} decoding="async" />`;
}

/** 見出しがこの言葉で始まる節は「ご相談の例(実例)」=押すと広がる札で描く(発注者要望 2026-10-07)。 */
const CASE_PREFIXES = ["ご相談の例", "実例"] as const;
/** 見出しが実例の札の対象なら、その言葉を返す。言葉の直後は「終わり・区切り記号・かっこ・数字」に限る
 *  (「実例集のご紹介」のような、ふつうの節を誤って札にしない)。 */
function casePrefixOf(heading: string): string | undefined {
  return CASE_PREFIXES.find((p) => heading.startsWith(p) && /^($|[\s:：・|｜()（）「」【】〈〉\-－–—0-9０-９①-⑳])/.test(heading.slice(p.length)));
}

/**
 * 実例の札。見出しの残り(「(世田谷区・戸建て・築35年)」など)を小さな札に、
 * 本文全体の1行目を題に、残りを開いたときの本文にする(題のあとに空行があっても同じ=@codex #488 R2 P2)。
 * 本文が1行しか無いときは見出しを題にして、その1行を中に入れる。
 */
function renderCaseSection(s: LpRenderInput["sections"][number], prefix: string, cta: string, fig: FigureOptions): string {
  const rest = s.heading.slice(prefix.length).replace(/^[\s:：・|｜（(]+|[\s）)]+$/g, "");
  const tag = rest ? `${prefix} ${rest}` : prefix; // 区切りはスペース(発注者指定 2026-10-07)
  const [first = "", ...others] = s.paragraphs;
  const firstLines = first.split("\n");
  const totalLines = s.paragraphs.reduce((n, p) => n + p.split("\n").length, 0);
  const hasTitleLine = totalLines > 1 && firstLines[0].trim().length > 0;
  const title = hasTitleLine ? firstLines[0].trim() : s.heading;
  const restOfFirst = firstLines.slice(1).join("\n");
  const bodyParas = hasTitleLine ? [...(restOfFirst.trim() ? [restOfFirst] : []), ...others] : s.paragraphs;
  // 写真も図も落とさない(@codex #488 R1 P2: 管理画面ではどの節にも図を付けられる)。写真は本文の前、図は本文の後。
  // 案内役は絵だけでなく、名乗り+本文と組んだ形のまま札の中に置く(@codex #488 R5 P2)。
  const isGuide = s.media?.kind === "figure" && s.media.figureKind === "consult_guide";
  const photo = s.media?.kind === "asset" ? `<div class="media">${img(s.media.image, "fig", s.heading)}</div>` : "";
  const figure = s.media?.kind === "figure" && !isGuide ? `<div class="figure">${renderFigureHtml(s.media.figureKind, fig)}</div>` : "";
  const text = paragraphs(bodyParas, cta);
  const inner = isGuide
    ? `<div class="guide">${renderFigureHtml("consult_guide")}<div><p class="guide-name">${escapeHtml(LP_BRAND.guideName)}</p>${text}</div></div>`
    : `${photo}${text}${figure}`;
  return `<section class="case"><details><summary><span class="case-tag">${jaHeadingHtml(tag)}</span><strong>${jaHeadingHtml(title)}</strong>` +
    `<span class="case-more" aria-hidden="true">続きを読む</span></summary><div class="case-body">${inner}</div></details></section>`;
}

/** 文章だけの節をこの字数(空白を除く)以上なら畳む。見本の「税の特例」(約330字)は畳み、2〜3行の節は畳まない。 */
const FOLD_TEXT_MIN = 200;

/** 見出しを文節ごとの <span> に分ける(冒頭の見出しが文節ごとに出る動き用)。折り位置は jaHeadingHtml と同じ <wbr>。 */
function headlinePhrasesHtml(text: string): string {
  return jaHeadingHtml(text).split("<wbr>").map((c) => `<span class="h1-ph">${c}</span>`).join("<wbr>");
}

/** 税の特例の節で、本文の「…3,000万円特別控除:」の項目から名前を取る。無ければ null。 */
const TAX_ITEM_RE = /^・?\s*([^:：\n]{1,40}3,000万円特別控除)\s*[:：]/;
/** 期限の線は、この言い回しがある節(築年数を重ねた家のページ)だけに出す(相続・空き家は期限の数え方が違うため出さない)。 */
const TAX_DEADLINE_PHRASE = "住まなくなってから3年目の年末";

/**
 * 税の特例の節の「最大3,000万円」の札(発注者承認 2026-10-29・見本 https://claude.ai/artifact/KBSnaEquPuZrpbqrNzaCRB)。
 * 本文はこれまでどおり「くわしく読む」に畳み、その上に大事な数字だけを見せる。数字は MOTION_SCRIPT が数え上げる
 * (動かない端末では 3,000 のまま)。見出しに「特例」が無い・本文に該当の項目が無い節には何も出さない。
 */
function taxCardHtml(s: LpRenderInput["sections"][number]): string {
  if (!s.heading.includes("特例")) return "";
  const lines = s.paragraphs.flatMap((p) => p.split("\n")).map((l) => l.trim());
  const m = lines.map((l) => TAX_ITEM_RE.exec(l)).find((x) => x !== null);
  if (!m) return "";
  const label = m[1].trim();
  // 「マイホームを売ったとき」の特例は、相続人自身が住んでいた場合だけの例外(相続（マンション）の本文)。
  // 大きな数字で見せると多くの方に当てはまるように読めるため、札は出さず本文だけにする(2026-10-29 LP点検)。
  if (label.startsWith("マイホーム")) return "";
  const withDeadline = s.paragraphs.join("").includes(TAX_DEADLINE_PHRASE);
  const timeline = withDeadline
    ? `<div class="tax-tl" role="img" aria-label="${escapeHtml(TAX_DEADLINE_PHRASE)}まで"><span class="tax-pin" aria-hidden="true">期限</span>` +
      `<div class="tax-axis" aria-hidden="true"><span class="tax-reach"></span></div>` +
      `<div class="tax-ticks" aria-hidden="true"><span>住まなく<br />なった年</span><span>1年目</span><span>2年目</span><span>3年目の<br />年末まで</span></div></div>`
    : "";
  const note = withDeadline
    ? "売却益から差し引けます。住まなくなった家も、期限までに売れば対象になります。細かい条件は「くわしく読む」をご覧ください。"
    : "売却益から差し引ける特例があります。細かい条件は「くわしく読む」をご覧ください。";
  return `<div class="tax-card"><p class="tax-lbl">${escapeHtml(label)}</p>` +
    `<p class="tax-big">最大<small></small><span data-count-to="3000">3,000</span><small>万円</small></p>` +
    `<p class="tax-note">${escapeHtml(note)}</p>${timeline}</div>`;
}

function renderSection(s: LpRenderInput["sections"][number], cta: string, fig: FigureOptions): string {
  const casePrefix = casePrefixOf(s.heading);
  if (casePrefix) return renderCaseSection(s, casePrefix, cta, fig);
  // 見出しは文節の切れ目でだけ折り(<wbr>+keep-all)、読点は表示から抜く(2026-10-21 発注者)。写真の alt は元の文のまま。
  const h2 = `<h2>${jaHeadingHtml(s.heading)}</h2>`;
  const body = paragraphs(s.paragraphs, cta);
  if (s.media?.kind === "asset") {
    // 写真つきの節: PC は写真と文章の2列(スマホは縦に積む)。写真は元の比率のまま。
    return `<section><div class="split"><div class="media">${img(s.media.image, "fig", s.heading)}</div><div class="sec-body">${h2}${body}</div></div></section>`;
  }
  if (s.media?.kind === "figure" && s.media.figureKind === "consult_guide") {
    // 案内役: イメージイラストの横に、名乗り+この節の見出しと文章。
    return `<section><div class="guide">${renderFigureHtml("consult_guide")}<div><p class="guide-name">${escapeHtml(LP_BRAND.guideName)}</p>${h2}${body}</div></div></section>`;
  }
  const figure = s.media?.kind === "figure" ? `<div class="figure">${renderFigureHtml(s.media.figureKind, fig)}</div>` : "";
  // 文章だけの長い節(写真・図・チェック札なし)は、見出しを残して中身を「くわしく読む」に畳む(2026-10-19 見本)。
  if (!s.media && !s.paragraphs.some((p) => isLineList(p, "□")) && s.paragraphs.join("").replace(/\s/g, "").length >= FOLD_TEXT_MIN) {
    return `<section>${h2}${taxCardHtml(s)}<details class="more"><summary>くわしく読む</summary><div class="more-body">${body}</div></details></section>`;
  }
  return `<section>${h2}${body}${figure}</section>`;
}

export function renderLpPage(input: LpRenderInput): string {
  const ctaTarget = input.form ? INQUIRY_SECTION_ID : CONTACT_ID;
  const cta = `<a class="cta" href="#${ctaTarget}">${escapeHtml(LP_CTA_LABEL)}</a>`;
  const telHref = input.company.phone ? `tel:${escapeHtml(input.company.phone)}` : null;
  const telBtn = telHref ? `<a class="cta secondary tel" href="${telHref}" data-phone-tap="1">電話で相談する</a>` : "";
  const header = `<header class="top"><div class="top-in"><div class="brand">` +
    `<a class="brand-link" href="${escapeHtml(LP_BRAND.homepageUrl)}" target="_blank" rel="noopener">${brandImg(LP_BRAND.logo, "logo", true)}</a>` +
    `<small>${escapeHtml(input.tagline)}</small></div>` +
    (telHref && input.company.phone
      ? `<div class="top-tel"><span class="hours">お電話でのご相談</span><span class="hours">${escapeHtml(LP_BRAND.phoneHours)}</span><a href="${telHref}" data-phone-tap="1">${escapeHtml(formatTel(input.company.phone))}</a></div>`
      : "") +
    `</div></header>`;
  const pub = input.mode === "public" ? (input.public ?? null) : null;
  // 広告用の公開ページは手紙を受け取っていない人が開く=冒頭の一言を一般向けに。
  const eyebrow = input.mode === "public" ? LP_BRAND.publicEyebrow : LP_BRAND.heroEyebrow;
  const heroCopy = `<p class="eyebrow">${escapeHtml(eyebrow)}</p><h1>${headlinePhrasesHtml(input.headline)}</h1>` +
    (input.lead ? `<p class="lead">${escapeHtml(input.lead)}</p>` : "") +
    `<ul class="promises">${LP_BRAND.promises.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>` +
    `<div class="cta-row">${cta}${telHref ? `<a class="cta secondary" href="${telHref}" data-phone-tap="1">電話で相談する</a>` : ""}</div>`;
  // 実例の札が続く並びは1つの枠(.cases=PC では左右2列)にまとめ、先頭にまとめの見出しを1つ置く。
  const isCase = (h: string) => casePrefixOf(h) !== undefined;
  // 図の文言も、公開ページは手紙を受け取っていない人向け(流れの「お手紙の物件」→「ご相談の物件」)。
  const fig: FigureOptions = { audience: input.mode === "public" ? "public" : "letter" };
  const sections = input.sections.map((s, i) => {
    const html = renderSection(s, cta, fig);
    if (!isCase(s.heading)) return html;
    const first = !(i > 0 && isCase(input.sections[i - 1].heading));
    const last = !(i + 1 < input.sections.length && isCase(input.sections[i + 1].heading));
    return (first ? `<h2 class="cases-head">これまでのご相談から</h2><div class="cases">` : "") + html + (last ? `</div>` : "");
  }).join("");
  const introHtml = paragraphs(input.intro, cta);
  // チェック札を実際に描いたかで判定する(元の段落で判定すると、実例の題を切り分けた後にできた札を見落とす=@codex #488 R4 P2)。
  const hasChecks = /data-check="1"/.test(introHtml + sections);
  // 「今の相場の動き」(lp-market.ts・2026-12-24 発注者)。一棟のページ(見出しに「一棟」)は区分の単価を当てはめないよう表を出さない。
  const isIttou = [input.headline, ...input.sections.map((s) => s.heading)].some((t) => t.includes("一棟"));
  const market = lpMarketSectionHtml(isIttou ? "ittou" : "default");
  const faq = input.faq.length === 0 ? "" : `<section><h2>よくあるご質問</h2><div class="faq">${input.faq.map((f) =>
    `<details><summary><span class="q">Q</span><span class="qt">${jaWrapHtml(f.q)}</span></summary><div class="a"><b>A</b><p>${escapeHtml(f.a).replace(/\n/g, "<br />")}</p></div></details>`,
  ).join("")}</div></section>`;
  const company = `<section class="company" id="${CONTACT_ID}">` +
    brandImg(LP_BRAND.logo, "co-logo") +
    (input.company.name ? `<div class="name">${escapeHtml(input.company.name)}</div>` : "") +
    (input.company.contact ? `<div class="contact">${escapeHtml(input.company.contact)}</div>` : "") +
    (telHref ? `<p class="hours">受付時間 ${escapeHtml(LP_BRAND.phoneHours)}</p>` : "") +
    `<p class="co-addr">${escapeHtml(LP_BRAND.address)}</p>` +
    `<p class="co-lic">${escapeHtml(LP_BRAND.license)}</p>` +
    `<p class="co-hp">ホームページ <a href="${escapeHtml(LP_BRAND.homepageUrl)}" target="_blank" rel="noopener">${escapeHtml(LP_BRAND.homepageUrl.replace(/^https:\/\//, "").replace(/\/$/, ""))}</a></p>` +
    `<p style="margin-top:10px">${input.form ? "お電話でのご相談も承ります。" : "無料査定のお申し込み・ご相談は、お電話で承ります。"}</p>${telBtn}</section>`;
  const unsub = input.unsubscribeUrl ? `<p class="unsub">今後このようなお手紙が不要な方は <a href="${escapeHtml(input.unsubscribeUrl)}">こちら(配信停止)</a></p>` : "";
  const band = input.mode === "preview" ? `<div class="band">プレビュー ── この宛先はまだ送付前です。お申し込みは受け付けません</div>` : "";
  const barNote = `<p class="bar-note"><b>査定・ご相談は無料</b>　売却を前提にしません</p>`;
  const bar = telHref
    ? `<div class="bar"><div class="bar-in">${barNote}${cta}<a class="cta secondary" href="${telHref}" data-phone-tap="1">電話</a></div></div>`
    : `<div class="bar single"><div class="bar-in">${barNote}${cta}</div></div>`;
  const script = input.mode === "live" && input.phoneTapToken && telHref
    ? (() => {
        const url = jsString(`/t/${input.phoneTapToken}/phone-tap`);
        return `<script>(function(){document.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("[data-phone-tap]"):null;if(!a)return;try{if(navigator.sendBeacon){navigator.sendBeacon(${url})}else{fetch(${url},{method:"POST",keepalive:true}).catch(function(){})}}catch(_){}});})();</script>`;
      })()
    : "";
  const submitGuard = input.form && !input.form.disabled
    ? `<script>${INQUIRY_SUBMIT_SCRIPT}</script>`
    : "";
  // 広告用の公開ページだけ: 広告のクリックIDをタブの中に覚え、ほかの公開名へ移っても申込フォームに足す(lp-click-ids.ts)。
  const clickIdKeep = pub ? `<script data-lp-click-ids="1">${LP_CLICK_ID_KEEP_SCRIPT}</script>` : "";
  // チェック札の数の表示・申込欄への写し(live と public。preview は script を出さない=見た目だけ CSS で切り替わる)。
  const checklistScript = input.mode !== "preview" && hasChecks ? `<script>${CHECKLIST_SCRIPT}</script>` : "";
  // 広告用の公開ページ: 見出し情報(OGP)・Google のタグ(設定があるときだけ)。検索結果には載せない(自社HPの売却ページと検索順位を食い合わないため。広告からの流入は noindex でも影響なし)。
  // 例外=検索に載せる公開LP(DMの種類でリンクの名前が入っているもの・lp-search-index.ts・2026-12-07 発注者)だけ index,follow+canonical+「ほかの物件のご相談」。
  // DM 用は今までどおり noindex・外部読み込みなし。
  const search = pub?.search ?? null;
  const robots = search ? "index,follow" : "noindex,nofollow";
  // reCAPTCHA(公開ページで申込フォームが使えて、キーがあるときだけ): 読み込み+右下のマークを隠す・会社情報の枠のすぐ下(枠の外)に規約の一文。
  const rcKey = pub && input.form && !input.form.disabled ? (pub.recaptchaSiteKey ?? null) : null;
  const ogMeta = pub ? ogMetaTags(input, pub) : "";
  const googleTag = pub?.google ? googleTagScripts(pub.google, pub.safeQuery) : "";
  const canonical = search?.canonicalUrl ? `<link rel="canonical" href="${escapeHtml(search.canonicalUrl)}" />` : "";
  const related = search && search.related.length > 0
    ? `<section class="lp-more" aria-label="ほかの物件のご相談"><h2>ほかの物件のご相談</h2><ul>` +
      search.related.map((l) => `<li><a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a></li>`).join("") + `</ul></section>`
    : "";
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="robots" content="${robots}" /><meta name="referrer" content="strict-origin" /><title>${escapeHtml(input.headline)}</title>${canonical}${ogMeta}<style>${CSS}</style>${related ? `<style>${LP_RELATED_CSS}</style>` : ""}${market ? `<style>${LP_MARKET_CSS}</style>` : ""}${googleTag}${lpRecaptchaHeadHtml(rcKey)}</head><body>${band}${header}<main>` +
    // 写真は枠(.hero-zoom)の中でゆっくり寄る(発注者承認 2026-10-29)。枠の外にははみ出さない。
    (input.hero ? `<div class="hero-zoom">${img(input.hero, "hero", "", true)}</div>` : "") +
    `<div class="wrap">${heroCopy}` +
    introHtml + sections + market + faq + (input.form ? formSection(input.form, telHref, input.company.phone, pub) : "") + related + company + lpRecaptchaCreditHtml(rcKey, "light") + unsub +
    `</div></main>${bar}<script data-lp-bar="1">${BAR_SCRIPT}</script>${script}${clickIdKeep}${submitGuard}${checklistScript}<script>${MOTION_SCRIPT}${sections.includes('<div class="cases">') ? CASES_SCRIPT : ""}</script></body></html>`;
}

/** 「ほかの物件のご相談」(検索に載せる公開LPだけ・2026-12-07 発注者承認の見本)。出すときだけ head に足す=ほかのページの出力は変えない。 */
const LP_RELATED_CSS = [
  ".lp-more{margin:30px 0}",
  ".lp-more ul{list-style:none;margin:0;padding:0;display:grid;gap:8px}",
  ".lp-more a{display:flex;justify-content:space-between;align-items:center;gap:12px;min-height:48px;padding:10px 16px;background:#fffdf8;border:1px solid #ddd3bf;border-radius:12px;color:#0a5246;font-weight:700;text-decoration:none}",
  ".lp-more a::after{content:\"\";flex:none;width:8px;height:8px;border-right:2.5px solid #0e6b5c;border-top:2.5px solid #0e6b5c;transform:rotate(45deg)}",
  ".lp-more a:hover{border-color:#0e6b5c;background:#e3efe9}",
  ".lp-more a:focus-visible{outline:3px solid #f6d96b;outline-offset:2px}",
  "@media (min-width: 600px){.lp-more ul{grid-template-columns:1fr 1fr}}",
].join("\n");

const OG_DESCRIPTION_MAX = 120;

/**
 * 見出し情報(OGP・設計 2026-10-20 §1)。説明はリード文、無ければ本文の最初の段落(120字まで)。写真が無ければ og:image と twitter:card は出さない。
 * descriptionSource: 見た目ごとの説明の元(compare の買取の版=最初の画面の2文・2026-12-07)。無ければ上のとおり。
 */
export function ogMetaTags(input: LpRenderInput, pub: LpPublicInput, descriptionSource?: string): string {
  const descSource = descriptionSource ?? input.lead ?? input.intro.find((p) => p.trim() !== "") ?? input.sections[0]?.paragraphs[0] ?? "";
  const description = [...descSource.replace(/\s+/g, " ").trim()].slice(0, OG_DESCRIPTION_MAX).join("");
  const tags = [
    `<meta property="og:type" content="website" />`,
    `<meta property="og:title" content="${escapeHtml(input.headline)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    `<meta property="og:url" content="${escapeHtml(pub.og.url)}" />`,
    `<meta name="description" content="${escapeHtml(description)}" />`,
  ];
  if (pub.og.imageUrl) {
    tags.push(`<meta property="og:image" content="${escapeHtml(pub.og.imageUrl)}" />`);
    tags.push(`<meta name="twitter:card" content="summary_large_image" />`);
  }
  return tags.join("");
}

/**
 * Google のタグ(gtag.js)。広告用の公開ページでタグ ID が設定されているときだけ出す。
 *  - ID・ラベルは lp-public.ts の許可リスト(英数字と - _ のみ)を通った値だけ=jsString で埋めるが、そもそも記号は入らない。
 *  - gtag.js は Google が随時差し替える配信物なので integrity(SRI)は付けられない。CSP の script-src で配信元だけを許す。
 *  - 申込完了は送信スクリプトが出す lp:inquiry-done の合図で送る(Google広告のコンバージョン=ラベルがあるとき・GA4 の generate_lead=常に)。
 */
export function googleTagScripts(google: { tagId: string; convLabel: string | null }, safeQuery: string): string {
  // 許可リスト([A-Z0-9-] / ラベル [A-Za-z0-9_-] か send_to AW-…/ラベル)を通った値だけを受け取る前提。念のためここでも合わなければ出さない。
  if (!/^[A-Z0-9-]+$/.test(google.tagId) || (google.convLabel !== null && !/^[A-Za-z0-9_-]+$/.test(google.convLabel) && !GOOGLE_ADS_SEND_TO_RE.test(google.convLabel))) return "";
  // コンバージョンの送り先: ラベルだけなら AW- のタグ ID のときだけ(G-/GT- にラベルが残っていても送らない・@codex #535 R2 P2)。
  // send_to まるごと(AW-…/…)なら、タグ ID が G- のままでも Google広告の ID を追加で config して送る(2026-11-15 発注者)。
  const target = googleConversionTarget(google);
  const conv = target ? `gtag('event','conversion',{send_to:'${target.sendTo}'});` : "";
  // page_location は素の URL(document.location)を使わない: query の utm_* は訪問者が自由に書ける文字列(連絡先が紛れ得る)なので、
  // サーバーで許可リストを通した印だけを付け直した URL を渡す(@codex #535 R4 P1)。
  // config の値はその宛先だけに効くので、追加の Google広告の config にも同じ値を渡す(@codex #731 P1)。
  const loc = `location.origin+location.pathname+${jsString(safeQuery)}`;
  const extraConfig = target?.extraConfigId ? `gtag('config','${target.extraConfigId}',{page_location:${loc}});` : "";
  return `<script async src="https://www.googletagmanager.com/gtag/js?id=${google.tagId}"></script>` +
    `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','${google.tagId}',{page_location:${loc}});${extraConfig}` +
    `document.addEventListener("lp:inquiry-done",function(){try{${conv}gtag('event','generate_lead')}catch(_){}});</script>`;
}
