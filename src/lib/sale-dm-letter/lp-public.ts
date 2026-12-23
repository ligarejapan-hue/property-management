/**
 * 広告用の公開ページ(設計 docs/superpowers/specs/2026-10-20-lp-public-page-design.md)の純関数。
 *  - 公開名(/lp/<slug>)の規則
 *  - どの広告から来たか(utm_* と広告のクリックID gclid / gbraid / wbraid / yclid / oppref)の読み取り
 *  - Google のタグ ID・コンバージョン ラベルの規則
 *  - 公開ページの応答ヘッダ(Google のタグがあるときだけ CSP を広げる)
 * ⚠外部由来の文字は許可リストで組み立てる(伏せ字ではなく、合わないものは捨てる)。
 */
import { LP_PAGE_HEADERS } from "./lp-page";
import { GOOGLE_ADS_SEND_TO_RE, GOOGLE_CONV_LABEL_RE, type GoogleTagConfig } from "./google-conversion";
import { GOOGLE_CLICK_ID_KEYS, LP_CLICK_ID_KEYS, normalizeLpClickId, type LpClickIdKey } from "./lp-click-ids";

export { GOOGLE_ADS_SEND_TO_RE, GOOGLE_CONV_LABEL_RE, googleConversionTarget, type GoogleTagConfig } from "./google-conversion";

/** 公開名: 半角小文字英数字とハイフン 2〜40 字。 */
export const PUBLIC_SLUG_RE = /^[a-z0-9-]{2,40}$/;

/**
 * 正規化の結果。⚠文字列の目印("invalid" など)は使わない=規則上は有効な値(公開名 "invalid"・ラベル "invalid")と
 * 衝突する(@codex #535 R4 P2)。
 */
export type Normalized = { kind: "empty" } | { kind: "invalid" } | { kind: "ok"; value: string };
const EMPTY: Normalized = { kind: "empty" };
const INVALID: Normalized = { kind: "invalid" };

/**
 * 公開名に使えない名前(/lp/ の下の固定の道と重なるもの)。hp-inquiry = HP の査定フォームの申込の受け口
 * (src/app/lp/hp-inquiry/route.ts・2026-12-23)。同じ名前の公開名は、固定の道が勝って開けなくなる。
 */
export const RESERVED_PUBLIC_SLUGS: ReadonlySet<string> = new Set(["hp-inquiry"]);

/** 空=empty(公開しない)・規則外(予約された名前を含む)=invalid・それ以外は小文字に揃えた公開名。 */
export function normalizePublicSlug(raw: string | null | undefined): Normalized {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "") return EMPTY;
  return PUBLIC_SLUG_RE.test(s) && !RESERVED_PUBLIC_SLUGS.has(s) ? { kind: "ok", value: s } : INVALID;
}

/** 正規化の結果から値だけ取り出す(empty/invalid は null)。保存前の検証を通った値を読む側で使う。 */
export function normalizedValue(n: Normalized): string | null {
  return n.kind === "ok" ? n.value : null;
}

export function publicLpPath(slug: string): string {
  return `/lp/${slug}`;
}

/**
 * 査定の申込の一覧から、申し込まれた公開ページ(LP)を開くための絶対URL(2026-11-30 発注者: 流入経路にリンク)。
 * base は「LPの設定」の追跡用URL(公開側のドメイン)。base 未設定・非絶対・公開名が規則外なら null=リンクを出さない。
 * utm は付けない(社内の確認で広告の数字を汚さないため)。
 */
export function publicLpUrl(slug: string | null | undefined, base: string | null | undefined): string | null {
  const v = normalizedValue(normalizePublicSlug(slug));
  if (!v || !base || !/^https?:\/\/[^/]/i.test(base)) return null;
  return `${base.replace(/\/+$/, "")}${publicLpPath(v)}`;
}

/** フォームの隠し欄・URL の query の鍵(そのまま保存する列名は camelCase)。 */
export const AD_PARAM_KEYS = [
  ["utm_source", "utmSource"],
  ["utm_medium", "utmMedium"],
  ["utm_campaign", "utmCampaign"],
  ["utm_term", "utmTerm"],
  ["utm_content", "utmContent"],
  ["gclid", "gclid"],
  ["gbraid", "gbraid"],
  ["wbraid", "wbraid"],
  ["yclid", "yclid"],
  ["oppref", "oppref"],
] as const;
export type AdParamKey = (typeof AD_PARAM_KEYS)[number][1];
export type AdParams = Record<AdParamKey, string | null>;
export const AD_PARAM_MAX = 200;

const CONTROL_ALL = /[\u0000-\u001f\u007f]/g;

const CLICK_ID_FIELDS: ReadonlySet<string> = new Set<string>(LP_CLICK_ID_KEYS);

/**
 * URL の query かフォームの隠し欄から、広告の印を読む。
 *  - utm_*: 制御文字は落とし・前後の空白を除き・200 字で切る(今までどおり)。
 *  - クリックID(lp-click-ids.ts): 許可リストに合う値だけ。合わなければ null=保存しない(切り詰めない・2026-12-20 発注者)。
 */
export function readAdParams(get: (key: string) => string | null): AdParams {
  const out = {} as AdParams;
  for (const [query, field] of AD_PARAM_KEYS) {
    if (CLICK_ID_FIELDS.has(field)) {
      out[field] = normalizeLpClickId(get(query));
      continue;
    }
    const v = (get(query) ?? "").replace(CONTROL_ALL, "").trim();
    out[field] = v === "" ? null : [...v].slice(0, AD_PARAM_MAX).join("");
  }
  return out;
}

export const EMPTY_AD_PARAMS: Readonly<AdParams> = Object.freeze({
  utmSource: null, utmMedium: null, utmCampaign: null, utmTerm: null, utmContent: null,
  gclid: null, gbraid: null, wbraid: null, yclid: null, oppref: null,
});

/** 受け口の「戻る」リンク(JS なしの送信で不備があったとき)に付け直す、規則どおりのクリックIDだけの query(先頭 "?"・無ければ "")。 */
export function clickIdQuery(ad: AdParams): string {
  const parts: string[] = [];
  for (const k of LP_CLICK_ID_KEYS) {
    const v = normalizeLpClickId(ad[k as LpClickIdKey]);
    if (v) parts.push(`${k}=${encodeURIComponent(v)}`);
  }
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

/**
 * Google のタグに渡してよい広告の印だけで組んだ query(先頭の "?" 付き・無ければ "")。
 * 広告の印は訪問者が自由に書ける文字列(電話番号・メールが紛れ得る)なので、タグには素の URL を渡さず、
 * 許可リスト(英数字と . _ - のみ・@ や空白を含むものは落とす)を通った値だけを付け直す(@codex #535 R4 P1)。
 * クリックIDは Google のもの(gclid / gbraid / wbraid)だけを付け直す。Yahoo!・ChatGPT の印は Google に渡さない。
 */
const SAFE_UTM_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const GOOGLE_CLICK_FIELDS: ReadonlySet<string> = new Set<string>(GOOGLE_CLICK_ID_KEYS);
/**
 * utm の値を、監査に記録してよい・Google のタグに渡してよい形のときだけ返す。それ以外は null(電話・メール等が紛れても残さない)。
 *  - 英数字と _ . - だけ・100文字まで
 *  - そのうえで、区切り(- . _)を除いて数字が10桁以上続く値は外す。電話番号は国内(0 始まり10〜11桁)も国番号つき
 *    (81-90-… など)も10桁以上になるので、形を1つずつ禁止するのでなく「長い数字の並び」を丸ごと残さない(@codex #785 P1)。
 *    9桁以下の数字の ID は残す。
 */
export function safeUtmValue(v: string | null): string | null {
  if (v === null || !SAFE_UTM_RE.test(v)) return null;
  if (/[0-9]{10,}/.test(v.replace(/[-._]/g, ""))) return null;
  return v;
}
export function safeAdQuery(ad: AdParams): string {
  const parts: string[] = [];
  for (const [query, field] of AD_PARAM_KEYS) {
    const v = ad[field];
    if (!v) continue;
    // utm は監査と同じ規則(国番号つきの電話番号も外す)。クリックIDは広告の会社が付ける乱数の印なので形だけ見る。
    const ok = CLICK_ID_FIELDS.has(field) ? GOOGLE_CLICK_FIELDS.has(field) && normalizeLpClickId(v) !== null : safeUtmValue(v) !== null;
    if (ok) parts.push(`${query}=${encodeURIComponent(v)}`);
  }
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

/** Google のタグ ID(G-=GA4 / AW-=Google広告 / GT-=Google タグ)。 */
export const GOOGLE_TAG_ID_RE = /^(G|AW|GT)-[A-Z0-9]{4,20}$/;
export function normalizeGoogleTagId(raw: string | null | undefined): Normalized {
  const s = (raw ?? "").trim().toUpperCase();
  if (s === "") return EMPTY;
  return GOOGLE_TAG_ID_RE.test(s) ? { kind: "ok", value: s } : INVALID;
}

/**
 * 申込完了のコンバージョン ラベル。次のどちらか:
 *  - ラベルだけ(Google広告の「send_to」の後半)=タグ ID が AW- のときだけ使う(今までの形)
 *  - send_to まるごと(AW-数字/ラベル)=タグ ID が GA4(G-)のままでも、Google広告のタグを追加で読み込んで成果を送る
 *    (2026-11-15 発注者「アナリティクスと Google広告の両方」)。AW- の部分は大文字にそろえる。
 */
export function normalizeGoogleConvLabel(raw: string | null | undefined): Normalized {
  const s = (raw ?? "").trim();
  if (s === "") return EMPTY;
  if (GOOGLE_CONV_LABEL_RE.test(s)) return { kind: "ok", value: s };
  const slash = s.indexOf("/");
  if (slash === -1) return INVALID;
  const sendTo = `${s.slice(0, slash).toUpperCase()}${s.slice(slash)}`;
  return GOOGLE_ADS_SEND_TO_RE.test(sendTo) ? { kind: "ok", value: sendTo } : INVALID;
}



/**
 * Google のタグを動かすのに要る通信先(gtag.js の配信・GA4・Google広告のコンバージョン)。
 * ⚠ここに無い通信先はブラウザが止める(タグが増えたら設計書とこの一覧を同時に直す)。
 */
const GOOGLE_SCRIPT_SRC = ["https://www.googletagmanager.com"];
const GOOGLE_CONNECT_SRC = [
  "https://www.googletagmanager.com",
  "https://*.google-analytics.com",
  "https://*.analytics.google.com",
  "https://*.googleadservices.com",
  "https://www.google.com",
  "https://www.google.co.jp",
  "https://googleads.g.doubleclick.net",
  "https://pagead2.googlesyndication.com",
];
const GOOGLE_IMG_SRC = [
  // Google広告の成果の送信は、ビーコンが使えないと画像で送る(googleadservices の /pagead/conversion)。
  "https://*.googleadservices.com",
  "https://www.google.com",
  "https://www.google.co.jp",
  "https://www.googletagmanager.com",
  "https://*.google-analytics.com",
  "https://googleads.g.doubleclick.net",
  "https://pagead2.googlesyndication.com",
];
const GOOGLE_FRAME_SRC = ["https://td.doubleclick.net", "https://www.googletagmanager.com"];

/** 既にある directive には末尾に足し、無い directive は新しく足す。 */
function addToDirective(csp: string, directive: string, hosts: string[]): string {
  const parts = csp.split(";").map((p) => p.trim()).filter((p) => p !== "");
  const i = parts.findIndex((p) => p === directive || p.startsWith(`${directive} `));
  if (i === -1) return [...parts, `${directive} ${hosts.join(" ")}`].join("; ");
  parts[i] = `${parts[i]} ${hosts.join(" ")}`;
  return parts.join("; ");
}

function widenCsp(base: string, google: GoogleTagConfig | null): string {
  if (!google) return base;
  let csp = base;
  csp = addToDirective(csp, "script-src", GOOGLE_SCRIPT_SRC);
  csp = addToDirective(csp, "connect-src", GOOGLE_CONNECT_SRC);
  csp = addToDirective(csp, "img-src", GOOGLE_IMG_SRC);
  csp = addToDirective(csp, "frame-src", GOOGLE_FRAME_SRC);
  return csp;
}

/** reCAPTCHA v3 の読み込み・券の発行に要る通信先(キーがあるときだけ足す・2026-12-14)。パスまで絞る。 */
const RECAPTCHA_SCRIPT_SRC = ["https://www.google.com/recaptcha/", "https://www.gstatic.com/recaptcha/"];
const RECAPTCHA_FRAME_SRC = ["https://www.google.com/recaptcha/"];
const RECAPTCHA_CONNECT_SRC = ["https://www.google.com/recaptcha/"];

function widenCspForRecaptcha(base: string): string {
  let csp = addToDirective(base, "script-src", RECAPTCHA_SCRIPT_SRC);
  csp = addToDirective(csp, "frame-src", RECAPTCHA_FRAME_SRC);
  csp = addToDirective(csp, "connect-src", RECAPTCHA_CONNECT_SRC);
  return csp;
}

/**
 * 広告用の公開ページの応答ヘッダ。DM 用(LP_PAGE_HEADERS)と同じ守りを基本にし、
 * Google のタグが設定されているときだけ、その通信先を許す。検索よけ(X-Robots-Tag)は付けない。
 * recaptchaSiteKey があるとき(=ページに reCAPTCHA を読み込むとき)だけ reCAPTCHA の通信先も許す。
 */
export function buildPublicLpHeaders(google: GoogleTagConfig | null, recaptchaSiteKey: string | null = null): Record<string, string> {
  const headers: Record<string, string> = { ...LP_PAGE_HEADERS };
  delete headers["X-Robots-Tag"];
  const csp = widenCsp(LP_PAGE_HEADERS["Content-Security-Policy"], google);
  headers["Content-Security-Policy"] = recaptchaSiteKey ? widenCspForRecaptcha(csp) : csp;
  return headers;
}
