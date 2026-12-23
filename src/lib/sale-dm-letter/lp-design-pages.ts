/**
 * 売却の代表LP 5つの見た目(比較テスト用・設計 docs/superpowers/specs/2026-11-24-lp-design-ab/README.md)。
 * React を使わない純関数。今の renderLpPage と同じ入力(LpRenderInput)から HTML を返す。
 *  - 文言は見本(同じフォルダの design-*.html・発注者確認済み)のものだけ。足さない・変えない。
 *    例外は今の LP と同じものを出す部分=個人情報の取り扱いの文面(設定)・申込の注意/完了の文言(送信スクリプト)・
 *    電話番号と会社名(差出人の設定)・所在地と免許番号と受付時間(lp-brand.ts)。
 *    2026-11-25 発注者の依頼で compare・question 案に足した文言(連絡方法・時間帯の欄・相談の分岐・電話の案内など)と、
 *    5案共通の下の固定バーの番号も例外。
 *  - どの公開名でどの見た目を出すかは LP_DESIGN_BY_SLUG(比較テストのための仮の形。続けるなら種類ごとの列にする=migration は相談)。
 *  - 2026-12-04 発注者: 一棟アパート・一棟マンション用の compare(ittou-*-compare)。見た目・動き・フォームは compare のまま、
 *    文言と線画だけ COMPARE_COPY などで差し替える(事例の節は出さない・日数とリースバックは書かない)。
 *  - 2026-12-06 発注者: その2つと区分マンション(kubun-mansion-compare)を「買取」で探している人向けの構成に組み直した
 *    (compareKaitori)。日数・買取の条件の言い切り・価格の約束・実績の数字は書かない。
 *  - 外部の読み込みなし(CSP は今の公開ページのまま)。書体は端末の明朝体・ゴシック体、ロゴは /lp-assets/brand/。
 *  - 申込フォームは今の受け口(POST /lp/<公開名>/inquiry)。欄の名前・同意・ボット除け・広告の印の隠し欄・
 *    送信中/完了/エラーの表示・Google のタグへの成果の送信は、今の LP と同じ部品(lp-page.ts)を使う。
 *  - スクロールで現れる部分は、スクリプトが動くとき(html.rv)だけ隠す。スクリプトが無い・止まったときは全部見える。
 *  - 動的な値はすべて escapeHtml。スクリプトはすべて固定の文字列(値を埋めない)。
 */
import { escapeHtml } from "./templates/index";
import { lpStampHiddenFields } from "./lp-form-stamp";
import { LP_CLICK_ID_KEEP_SCRIPT } from "./lp-click-ids";
import { lpRecaptchaCreditHtml, lpRecaptchaFormAttr, lpRecaptchaHeadHtml, lpSalesNoticeHtml } from "./lp-recaptcha-shared";
import { formatPhoneJp } from "../phone-format-jp";
import { LP_BRAND } from "./lp-brand";
import { LP_MARKET_DESIGN_CSS, lpMarketDesignSectionHtml } from "./lp-market";
import { HONEYPOT_FIELD, INQUIRY_LIMITS } from "./inquiry-input";
import { AD_HIDDEN_FIELDS, INQUIRY_SUBMIT_ALL_FORMS_SCRIPT, LP_CTA_LABEL, fieldError, googleTagScripts, ogMetaTags } from "./lp-page";
import type { LpFormInput, LpPublicInput, LpRenderInput } from "./lp-render-input";
import { LP_COMPARE_KAITORI_CSS, LP_DESIGN_COMMON_CSS, LP_DESIGN_EXTRA_CSS, LP_DESIGN_RELATED_CSS } from "./lp-design-styles";

export type LpDesignKey = "base" | "form" | "question" | "compare" | "editorial";
export const LP_DESIGN_KEYS = ["base", "form", "question", "compare", "editorial"] as const satisfies readonly LpDesignKey[];

/** 公開名 → 見た目(2026-11-24 発注者了承の公開名)。ここに無い公開名は今までの見た目(renderLpPage)。 */
export const LP_DESIGN_BY_SLUG: Readonly<Record<string, LpDesignKey>> = Object.freeze({
  baikyaku: "base",
  "baikyaku-form": "form",
  "baikyaku-question": "question",
  "baikyaku-compare": "compare",
  "baikyaku-editorial": "editorial",
  // 2026-12-04 発注者: 一棟アパート・一棟マンション用の compare(見た目・動き・フォームは同じ・文言と線画だけ違う)
  "ittou-apartment-compare": "compare",
  "ittou-mansion-compare": "compare",
  // 2026-12-06 発注者: 区分マンション用の compare(買取で探している人向けの構成・一棟の2つと同じ形)
  "kubun-mansion-compare": "compare",
});

/** 正規化済みの公開名から見た目を引く(対応表に無ければ null・Object の既定の鍵は拾わない)。 */
export function lpDesignForSlug(slug: string): LpDesignKey | null {
  return Object.prototype.hasOwnProperty.call(LP_DESIGN_BY_SLUG, slug) ? LP_DESIGN_BY_SLUG[slug] : null;
}

/** compare 案の文言の版(null=売却の代表LP のまま)。版はどれも「買取」で探している人向けの構成(2026-12-06)。 */
export type LpCompareVariant = "apartment" | "mansion" | "kubun";
export const LP_COMPARE_VARIANT_BY_SLUG: Readonly<Record<string, LpCompareVariant>> = Object.freeze({
  "ittou-apartment-compare": "apartment",
  "ittou-mansion-compare": "mansion",
  "kubun-mansion-compare": "kubun",
});
export function lpCompareVariantForSlug(slug: string): LpCompareVariant | null {
  return Object.prototype.hasOwnProperty.call(LP_COMPARE_VARIANT_BY_SLUG, slug) ? LP_COMPARE_VARIANT_BY_SLUG[slug] : null;
}

/** 連絡方法・メール・時間帯の欄を出す案(2026-11-25 発注者: compare・question だけ)。 */
const CONTACT_PREF_DESIGNS: ReadonlySet<LpDesignKey> = new Set<LpDesignKey>(["compare", "question"]);

/**
 * この公開名のフォームは連絡方法を聞く案か(=「どちらでも」でもメールアドレスが要る)。
 * 申込口(/lp/<公開名>/inquiry)が parseInquiryForm の emailRequiredForEither に渡す。
 */
export function lpDesignAsksContactPref(slug: string): boolean {
  const d = lpDesignForSlug(slug);
  return d !== null && CONTACT_PREF_DESIGNS.has(d);
}

/** 連絡のつきやすい時間帯の選択肢(任意・今の contactTime 欄にこの文字のまま入る)。 */
export const LP_CONTACT_TIME_OPTIONS = ["平日 10〜12時", "平日 12〜15時", "平日 15〜19時", "いつでも"] as const;

/** question 案の「相談しながら進めたい」(選ぶと質問2と連絡先の詳しい欄を飛ばす・この文字が message に入る)。 */
export const QUESTION_CONSULT_LABEL = "事情が複雑なので、相談しながら進めたい";

/** 濃い地に載せるロゴ(文字を生成り色にした版・赤い丸はそのまま)。 */
export const LP_LOGO_LIGHT = { src: "/lp-assets/brand/logo-light.png", width: 560, height: 80, alt: "Ligare Japan" } as const;

/**
 * question 案の「種類・都県・市区町村・ご事情」を、新しい列を作らずに今の欄へ入れる(ES5 の関数式の文字列・ブラウザで走る)。
 * 種類 → message、ご事情(任意の自由記述・2026-11-25)→ message の答えの後ろ、都県+市区町村 → propertyAddress。
 * 市区町村に都県から書いてあれば重ねない。message は上限(INQUIRY_LIMITS.message)で切る(サロゲートの片割れは残さない)。
 * cs(相談しながら進めたい)のときは、その選択だけを message に入れる(質問2・ご事情の欄は飛ばしている)。
 */
export const QUESTION_COMPOSE_SOURCE = [
  "function(k,p,c,n,cs){",
  'function t(s){return String(s==null?"":s).replace(/\\s+/g," ").replace(/^\\s+|\\s+$/g,"")}',
  `if(cs){return{message:${JSON.stringify(`ご希望: ${QUESTION_CONSULT_LABEL}`)},propertyAddress:""}}`,
  'n=String(n==null?"":n).replace(/\\r\\n?/g,"\\n").replace(/^\\s+|\\s+$/g,"");',
  "k=t(k);p=t(p);c=t(c);",
  'var a=p&&c.indexOf(p)===0?c:(p+c);',
  'var L=[];if(k){L.push("物件の種類: "+k)}if(n){L.push("ご事情: "+n)}var m=L.join("\\n");',
  // 受け口は NFKC にそろえてから数える(「…」は3字・「㈱」は3字に伸びる)=先にそろえてから切る(内部レビュー P3)。
  'if(typeof m.normalize==="function"){try{m=m.normalize("NFKC")}catch(_){}}',
  `if(m.length>${INQUIRY_LIMITS.message}){m=m.slice(0,${INQUIRY_LIMITS.message});var z=m.charCodeAt(m.length-1);if(z>=55296&&z<=56319){m=m.slice(0,-1)}}`,
  "return{message:m,propertyAddress:a}}",
].join("");

/** 市区町村の欄の上限: いちばん長い都県名(4字)をつないでも所在地の上限に収まる長さ。 */
const CITY_MAX = INQUIRY_LIMITS.propertyAddress - 4;
/** ご事情の欄の上限: 「物件の種類: そのほか」+改行+「ご事情: 」を足しても message の上限に収まる長さ(超えた分は組み立てで切る)。 */
const NOTE_MAX = INQUIRY_LIMITS.message - 20;

interface Ctx {
  tel: { href: string; text: string } | null;
  /** 電話の受付時間(LP_BRAND.phoneHours)。空なら null=受付時間を含む文は出さない。 */
  hours: string | null;
  form: LpFormInput | null;
  pub: LpPublicInput | null;
  /** 連絡方法・メール・時間帯の欄を出すか(compare・question 案)。 */
  contact: boolean;
}

/** 番号と受付時間の両方があるときだけ返す(どちらかが無ければ電話を案内する文と導線を出さない)。 */
function telWithHours(ctx: Ctx): { href: string; text: string; hours: string } | null {
  return ctx.tel && ctx.hours ? { ...ctx.tel, hours: ctx.hours } : null;
}

const arrow = `<span class="ar" aria-hidden="true"></span>`;
const ctaLink = (label: string, extra = "") => `<a class="cta${extra}" href="#apply"><span>${escapeHtml(label)}</span>${arrow}</a>`;

/** 見出しを1行ずつ下から出す(読み上げは aria-label の1文)。 */
function lines(cls: string, parts: string[], label: string, style = ""): string {
  return `<h1 class="${cls}"${style ? ` style="${style}"` : ""} aria-label="${escapeHtml(label)}">` +
    parts.map((p) => `<span class="m" aria-hidden="true"><span>${escapeHtml(p)}</span></span>`).join("") + `</h1>`;
}
function h2(parts: string[]): string {
  return `<h2 class="h2">${parts.map((p) => `<span class="m"><span>${escapeHtml(p)}</span></span>`).join("")}</h2>`;
}

const skyOpen = `<div class="sky" id="sky" aria-hidden="true"><svg viewBox="0 0 390 300" preserveAspectRatio="xMidYMax meet">`;
const skyClose = `</svg></div><div class="veil"></div>`;
const skyPath = (cls: string, d: string) => `<path class="${cls}" pathLength="1" d="${d}"/>`;

/** 一棟アパート(2階建て・外廊下・外階段)。線の太さ・色・描く順の組(s1〜s6・thin)は今の線画と同じ。 */
const SKY_APARTMENT = skyOpen +
  `<circle class="thin s5" pathLength="1" cx="330" cy="62" r="26"/>` +
  skyPath("s1", "M-10 262 H400") +
  skyPath("s2", "M44 262 V160 H244 V262") +
  skyPath("s3", "M34 160 H254 M44 160 V150 H244 V160 M44 212 H256") +
  skyPath("s4 thin", "M44 194 H244 M84 194 V212 M124 194 V212 M164 194 V212 M204 194 V212") +
  skyPath("s4 thin", "M60 262 V230 H78 V262 M108 262 V230 H126 V262 M156 262 V230 H174 V262 M204 262 V230 H222 V262") +
  skyPath("s4 thin", "M60 194 V174 H78 V194 M108 194 V174 H126 V194 M156 194 V174 H174 V194 M204 194 V174 H222 V194") +
  skyPath("s3", "M256 212 L306 262 M256 212 V194 M256 194 L306 244") +
  skyPath("s5 thin", "M262 222 H270 M272 232 H280 M282 242 H290 M292 252 H300") +
  skyPath("s5", "M350 262 V214 M335 200 a15 18 0 1 0 30 0 a15 18 0 1 0 -30 0") +
  skyPath("s6 thin", "M14 262 V236 M6 226 a8 10 0 1 0 16 0 a8 10 0 1 0 -16 0") +
  skyClose;

/** 一棟マンション(中層・各階のバルコニー・塔屋・入口のひさし)。 */
const SKY_MANSION = skyOpen +
  `<circle class="thin s5" pathLength="1" cx="334" cy="58" r="24"/>` +
  skyPath("s1", "M-10 262 H400") +
  skyPath("s2", "M118 262 V54 H272 V262") +
  skyPath("s3", "M110 54 H280 M158 54 V40 H232 V54") +
  skyPath("s4 thin", "M118 88 H272 M118 122 H272 M118 156 H272 M118 190 H272 M118 224 H272") +
  skyPath("s4 thin", "M156 54 V224 M195 54 V224 M234 54 V224") +
  skyPath("s3", "M176 262 V236 H214 V262 M168 236 H222") +
  skyPath("s5", "M70 262 V214 M55 200 a15 18 0 1 0 30 0 a15 18 0 1 0 -30 0") +
  skyPath("s5", "M318 262 V232 M308 222 a10 12 0 1 0 20 0 a10 12 0 1 0 -20 0") +
  skyPath("s6 thin", "M8 262 V236 M0 226 a8 10 0 1 0 16 0 a8 10 0 1 0 -16 0 M384 262 V240") +
  skyClose;

/**
 * 区分マンション(中層の建物の一室)。建物はマンションの線画と同じ形で、一つの部屋だけを太い線の窓と手すりで示す
 * (2026-12-06 発注者「中層の建物の一室が分かるもの」)。
 */
const SKY_KUBUN = skyOpen +
  `<circle class="thin s5" pathLength="1" cx="334" cy="58" r="24"/>` +
  skyPath("s1", "M-10 262 H400") +
  skyPath("s2", "M118 262 V54 H272 V262") +
  skyPath("s3", "M110 54 H280 M158 54 V40 H232 V54") +
  skyPath("s4 thin", "M118 88 H272 M118 122 H272 M118 156 H272 M118 190 H272 M118 224 H272") +
  skyPath("s4 thin", "M156 54 V224 M195 54 V224 M234 54 V224") +
  skyPath("s3", "M176 262 V236 H214 V262 M168 236 H222") +
  skyPath("s5", "M200 127 H229 V147 H200 Z M214.5 127 V147 M197 151 H232 M203 147 V151 M226 147 V151") +
  skyPath("s5", "M70 262 V214 M55 200 a15 18 0 1 0 30 0 a15 18 0 1 0 -30 0") +
  skyPath("s5", "M318 262 V232 M308 222 a10 12 0 1 0 20 0 a10 12 0 1 0 -20 0") +
  skyPath("s6 thin", "M8 262 V236 M0 226 a8 10 0 1 0 16 0 a8 10 0 1 0 -16 0 M384 262 V240") +
  skyClose;

const SKY =`<div class="sky" id="sky" aria-hidden="true"><svg viewBox="0 0 390 300" preserveAspectRatio="xMidYMax meet">` +
  `<circle class="thin s5" pathLength="1" cx="318" cy="62" r="26"/>` +
  `<path class="s1" pathLength="1" d="M-10 262 H400"/>` +
  `<path class="s2" pathLength="1" d="M34 262 V176 L92 128 L150 176 V262"/>` +
  `<path class="s3" pathLength="1" d="M22 180 L92 120 L162 180"/>` +
  `<path class="s4 thin" pathLength="1" d="M78 262 V214 H106 V262 M118 192 H138 V214 H118 Z M48 192 H68 V214 H48 Z"/>` +
  `<path class="s2" pathLength="1" d="M196 262 V70 H292 V262"/>` +
  `<path class="s4 thin" pathLength="1" d="M196 110 H292 M196 150 H292 M196 190 H292 M196 230 H292 M228 70 V262 M260 70 V262"/>` +
  `<path class="s3" pathLength="1" d="M186 70 H302 M204 70 V56 H284 V70"/>` +
  `<path class="s3" pathLength="1" d="M312 262 V150 H372 V262 M312 150 L342 128 L372 150"/>` +
  `<path class="s5 thin" pathLength="1" d="M326 172 H340 V192 H326 Z M348 172 H362 V192 H348 Z M334 262 V226 H352 V262"/>` +
  `<path class="s5" pathLength="1" d="M172 262 V214 M157 200 a15 18 0 1 0 30 0 a15 18 0 1 0 -30 0"/>` +
  `<path class="s6 thin" pathLength="1" d="M8 262 V236 M0 226 a8 10 0 1 0 16 0 a8 10 0 1 0 -16 0 M384 262 V240"/>` +
  `</svg></div><div class="veil"></div>`;

const SCROLLCUE = (cls: string, style = "") => `<div class="scrollcue${cls}" aria-hidden="true"${style ? ` style="${style}"` : ""}><b></b>Scroll</div>`;
const KICKER = `<p class="kicker f">不動産の売却</p>`;

// ── 申込フォーム(今の受け口・今の LP と同じ部品) ──

/** フォームの中身(お名前・電話・隠し欄・同意・注意の置き場)。id は1ページに2つあっても重ならないよう前置きを付ける。 */
function formFields(ctx: Ctx, idp: string, form: LpFormInput): string {
  const privacy = escapeHtml(form.privacyText).replace(/\n/g, "<br>");
  const ad = ctx.pub
    ? AD_HIDDEN_FIELDS.map(([field, name]) => {
        const v = ctx.pub!.adParams[field];
        return v ? `<input type="hidden" name="${name}" value="${escapeHtml(v)}">` : "";
      }).join("") + lpStampHiddenFields(ctx.pub.formStamp, false)
    : "";
  return `<div class="fld"><input id="${idp}nm" type="text" name="name" placeholder=" " autocomplete="name" required maxlength="${INQUIRY_LIMITS.name}"><label for="${idp}nm">お名前</label></div>${fieldError("name")}` +
    `<div class="fld"><input id="${idp}tl" type="tel" name="phone" placeholder=" " autocomplete="tel" inputmode="tel" required maxlength="${INQUIRY_LIMITS.phone}"><label for="${idp}tl">電話番号</label></div>${fieldError("phone")}` +
    (ctx.contact ? contactFields(idp) : "") +
    ad +
    `<div class="hp" aria-hidden="true"><label>この欄は空のままにしてください<input name="${HONEYPOT_FIELD}" type="text" tabindex="-1" autocomplete="off"></label></div>` +
    `<details class="pv"><summary>個人情報の取り扱いについて</summary><p>${privacy}<br>詳しくは当社の<a href="${escapeHtml(LP_BRAND.privacyPolicyUrl)}" target="_blank" rel="noopener">プライバシーポリシー</a>をご覧ください。</p></details>` +
    `<label class="consent"><input type="checkbox" name="consent" value="yes" required><span>個人情報の取り扱いに同意する</span></label>${fieldError("consent")}` +
    `<div class="inq-msg" role="alert" aria-live="assertive" hidden></div>`;
}

/**
 * 連絡方法(既定は電話)・メールアドレス・連絡のつきやすい時間帯(任意・選ぶだけ)。欄の名前は今の受け口のまま
 * (contactPref / email / contactTime)。メール・どちらでもを選んだらメールアドレスが要る(form の data-either-email)。
 * 相談の分岐(question 案)では .qn-only ごと隠す(電話が選ばれたまま・時間帯は空=そのまま送れる)。
 */
function contactFields(idp: string): string {
  const pref = (value: string, label: string, checked = false) =>
    `<label><input type="radio" name="contactPref" value="${value}"${checked ? " checked" : ""}><span>${label}</span></label>`;
  return `<div class="ct qn-only"><p class="ctl">ご希望の連絡方法</p><div class="pref">${pref("phone", "電話", true)}${pref("email", "メール")}${pref("either", "どちらでも")}</div></div>` +
    `<div class="fld qn-only"><input id="${idp}em" type="email" name="email" placeholder=" " autocomplete="email" maxlength="${INQUIRY_LIMITS.email}"><label for="${idp}em">メールアドレス（メールをご希望の方）</label></div>` +
    `<div class="qn-only">${fieldError("email")}</div>` +
    `<div class="ct qn-only"><label class="ctl" for="${idp}ctm">連絡のつきやすい時間帯（任意）</label><select id="${idp}ctm" name="contactTime"><option value="">指定なし</option>` +
    LP_CONTACT_TIME_OPTIONS.map((t) => `<option>${escapeHtml(t)}</option>`).join("") + `</select></div>`;
}

function formOpen(ctx: Ctx, form: LpFormInput, cls: string, style = "", id = ""): string {
  return `<form class="${cls}"${id ? ` id="${id}"` : ""} method="post" action="${escapeHtml(form.action)}" data-inquiry="1"${ctx.contact ? ` data-either-email="1"` : ""}${lpRecaptchaFormAttr(ctx.pub?.recaptchaSiteKey)} novalidate${style ? ` style="${style}"` : ""}>`;
}

/** 「お電話で直接ご相談: 番号(受付時間)」(question 案の各段・番号と受付時間が両方あるときだけ)。 */
function qtel(ctx: Ctx, extra = ""): string {
  const t = telWithHours(ctx);
  return t ? `<p class="qtel${extra}">お電話で直接ご相談: <a href="${t.href}">${escapeHtml(t.text)}</a>（${escapeHtml(t.hours)}）</p>` : "";
}
const Q_SAFE = `<p class="note qsafe">連絡先を入れるまで、当社からご連絡することはありません。</p>`;
// 送信ボタンの直前にお断り文(公開ページだけ・2026-12-14 発注者)。tone=暗い地の上のフォーム(冒頭)は dark。
const submit = (ctx: Ctx, style: string, tone: "light" | "dark") =>
  (ctx.pub ? lpSalesNoticeHtml(tone) : "") + `<button class="cta" type="submit" style="${style}"><span>${escapeHtml(LP_CTA_LABEL)}</span>${arrow}</button>`;

// ── 冒頭(案ごと) ──

function heroBase(): string {
  return `<section class="hero dark" id="hero">${SKY}<div class="wrap" data-rv>${KICKER}` +
    lines("h1", ["その不動産、", "いくらなら", "買い手がつくか。"], "その不動産、いくらなら買い手がつくか。") +
    `<p class="lede f d3">住み替え、相続、空き家、資産の整理。ご事情は問いません。売ると決める前の段階から、ご相談いただけます。</p>` +
    ctaLink(LP_CTA_LABEL, " f d4") + SCROLLCUE(" f d4") + `</div></section>`;
}

function heroForm(ctx: Ctx): string {
  const form = ctx.form
    ? formOpen(ctx, ctx.form, "form f d3", "margin-top:28px;gap:22px") + formFields(ctx, "h", ctx.form) + submit(ctx, "margin-top:4px", "dark") +
      `<p class="note" style="margin-top:-8px">入力はこの2つだけです。しつこい電話はしません。</p></form>`
    : "";
  return `<section class="hero dark" id="hero" style="justify-content:flex-start;padding-top:calc(64px + min(25svh,210px) + 30px)">${SKY}<div class="wrap" data-rv>${KICKER}` +
    lines("h1", ["いくらなら売れるか、", "2〜3営業日で", "お答えします"], "いくらなら売れるか、2〜3営業日でお答えします", "font-size:clamp(26px,8vw,40px)") +
    form + `</div></section>`;
}

export const LP_SATEI_SAMPLE = { src: "/lp-assets/brand/satei-sample.webp", width: 960, height: 625, alt: "査定書の見本（査定結果・成約事例・相場のページ）" } as const;
const SATEI_SAMPLE =
  `<figure class="qsmp"><img src="${LP_SATEI_SAMPLE.src}" width="${LP_SATEI_SAMPLE.width}" height="${LP_SATEI_SAMPLE.height}" alt="${LP_SATEI_SAMPLE.alt}" loading="lazy" decoding="async">` +
  `<figcaption>2〜3営業日で、このような査定書をお届けします。ご家族と話し合うための資料としてお使いいただけます。<small>画像は見本です。</small></figcaption></figure>`;

function heroQuestion(ctx: Ctx): string {
  const tile = (attr: string, v: string, small: string | null, style = "") =>
    `<button type="button" class="tile" aria-pressed="false" ${attr}="${escapeHtml(v)}"${style ? ` style="${style}"` : ""}><b>${escapeHtml(v)}</b>${small ? `<small>${escapeHtml(small)}</small>` : ""}</button>`;
  // 質問3(連絡先)の段: ご事情の欄(任意・2026-11-25)+すぐ下に電話 → お届け先の欄。
  // 「相談しながら進めたい」を選んだとき(#wz.cs)は、ご事情・連絡方法などの欄(.qn-only)を隠し、お名前・電話番号だけにする。
  // 連絡先の前に査定書の見本(2026-11-25 発注者確認済み: 実在の査定報告書から所在地・駅名・コメントを外し、金額は見本の数字に差し替えたもの)。
  const step3 = ctx.form
    ? `<div class="stp"><div class="qn-only">${SATEI_SAMPLE}<div class="qnote"><label class="ctl" for="wnt">ご事情があればお書きください（任意）</label>` +
      `<textarea id="wnt" data-q-note="1" maxlength="${NOTE_MAX}" rows="4"></textarea></div>${qtel(ctx)}</div>` +
      `<h2 class="qh qn-only">査定書のお届け先を、<br>教えてください</h2><h2 class="qh cs-only">お名前とお電話番号を、<br>教えてください</h2>${qtel(ctx, " cs-only")}` +
      `<div class="form" style="margin-top:22px;gap:22px">` +
      formFields(ctx, "w", ctx.form) +
      `<input type="hidden" name="message" value=""><input type="hidden" name="propertyAddress" value="">` +
      `</div>${submit(ctx, "", "dark")}<p class="note">査定書は2〜3営業日でお届けします。しつこい電話はしません。</p></div>`
    : "";
  const body = `<div class="stp on"><h1 class="qh">売却を考えているのは、<br><span class="nb">どのような不動産ですか？</span></h1><div class="tiles">` +
    tile("data-qk", "戸建て", "土地つきの家") + tile("data-qk", "マンション", "1室・区分") + tile("data-qk", "土地", "更地・駐車場など") + tile("data-qk", "そのほか", "アパート・ビルなど") +
    tile("data-qcs", QUESTION_CONSULT_LABEL, null, "grid-column:1/-1;min-height:62px") +
    `</div><p class="note" style="text-align:left;margin-top:18px">選ぶと、次の質問へ進みます。</p>${Q_SAFE}${qtel(ctx)}</div>` +
    `<div class="stp"><h2 class="qh">その不動産は、<br>どちらにありますか？</h2><div class="tiles">` +
    ["東京都", "神奈川県", "埼玉県", "千葉県"].map((p) => tile("data-qp", p, null, "min-height:62px")).join("") +
    `</div><div class="fld" style="margin-top:22px"><input id="wct" type="text" data-q-city="1" maxlength="${CITY_MAX}" placeholder=" "><label for="wct">市区町村（任意）</label></div>` +
    `<button class="cta nx" type="button"><span>次の質問へ進む</span>${arrow}</button>${Q_SAFE}${qtel(ctx)}</div>` +
    step3 + `<button type="button" class="back" hidden>前の質問に戻る</button>`;
  const open = ctx.form ? formOpen(ctx, ctx.form, "f d1", "", "wz") : `<div id="wz" class="f d1">`;
  return `<section class="hero dark" id="hero" style="justify-content:flex-start;padding-top:calc(64px + min(25svh,210px) + 44px)">${SKY}<div class="wrap" data-rv>` +
    `<div class="prog f"><span id="pgt">質問 一／三</span><span>残り1分ほど</span></div><div class="pl f"><b id="pgb"></b></div>` +
    open + body + (ctx.form ? `</form>` : `</div>`) + `</div></section>`;
}

function heroCompare(): string {
  const h1 = ["ご所有の不動産、", "いくらなら売れるか"];
  // 2026-11-29 発注者: 小さい画面で文が上の線画に重ならないよう、文の固まりは線画の下から始める(.skyclear)
  return `<section class="hero dark skyclear" id="hero">${SKY}<div class="wrap" data-rv>${KICKER}` +
    // 2026-11-27 発注者: 広告の見出しに合わせる。各行は途中で折り返さず、幅に合わせて文字を小さくする(.hc)
    lines("h1 hc", h1, h1.join("")) +
    `<p class="lede f d3">仲介で売った場合と、当社が買い取る場合。両方の金額を、根拠と一緒にお伝えします。</p>` +
    // 2026-11-25 発注者: 冒頭の直下に、答えが届くまでの日数
    `<p class="cpq f d4">仲介と買取、両方の金額を2〜3営業日でお答えします。</p>` +
    ctaLink(LP_CTA_LABEL, " f d4") +
    SCROLLCUE(" f d4") + `</div></section>`;
}

/** 買取の版の冒頭(2026-12-06 発注者の文・日数は書かない)。ボタンのすぐ下に電話の回数の一言。 */
/** 買取の版の最初の画面の2文(「|」の後ろは折り返さない印)。検索結果の説明文はこの2文をつないだもの(2026-12-07 発注者)。 */
const KAITORI_LEDE = "当社が直接買い取る場合の金額と、仲介で売った場合の金額。両方を、根拠と一緒にお伝えします。";
const KAITORI_CPQ = "入居者がいるまま、そのままの状態で|買い取ります。";
export const KAITORI_DESCRIPTION = KAITORI_LEDE + KAITORI_CPQ.replace("|", "");

function heroKaitori(copy: CompareCopy): string {
  const h1 = [`${copy.kind}、買取なら`, "いくらになるか"];
  return `<section class="hero dark skyclear" id="hero">${copy.sky}<div class="wrap" data-rv>` +
    `<p class="kicker f">${escapeHtml(copy.kind)}の買取・売却</p>` +
    // 1行目が長い(11〜12字)=割る数を大きくして 320px でも収める(1字だけ次の行に残さない)
    lines("h1 hc", h1, h1.join(""), hcStyle(copy.hcDiv)) +
    `<p class="lede f d3">${escapeHtml(KAITORI_LEDE)}</p>` +
    // 文の終わりは折り返さない(390px などで「す。」だけ次の行に残さない)
    `<p class="cpq f d4">${nbTail(KAITORI_CPQ)}</p>` +
    ctaLink(LP_CTA_LABEL, " f d4") +
    `<p class="note cpnote f d4">${nbTail("お申し込み後のお電話は、担当者から1回です。|しつこい電話はしません。")}</p>` +
    SCROLLCUE(" f d4") + `</div></section>`;
}
/**
 * 長い1行目(句読点込み n 字・字間 .06em)を幅に収める大きさ。div は n×1.06 より少し大きく取る
 * (11字=12.5・12字=13.5)。最小は 320px 幅(左右の余白 44px・中身 276px)でも収まる値。
 */
function hcStyle(div: number): string {
  return `font-size:clamp(20px,calc((min(100vw,560px) - 44px) / ${div}),46px)`;
}

function heroEditorial(): string {
  return `<section class="hero dark vhero" id="hero"><div class="wrap vh">` +
    `<h1 class="vt" aria-label="売るか、持つか。決めるのは、価格を知ってから。"><span class="vc" aria-hidden="true">売るか、持つか。</span><span class="vc" aria-hidden="true">決めるのは、</span><span class="vc" aria-hidden="true">価格を知ってから。</span></h1>` +
    `<div class="vside"><i class="vr" aria-hidden="true"></i><p>住み替え、相続、空き家、資産の整理。ご事情は問いません。</p>${SCROLLCUE("", "margin-top:6px")}</div>` +
    `</div></section>`;
}

// ── 下半分の節(5案で共通) ──

const MARQUEE_WORDS = ["住み替え", "相続", "空き家", "資産の整理", "戸建て", "マンション", "土地"];
function marquee(): string {
  const once = MARQUEE_WORDS.map((w) => `<span>${w}</span><span>/</span>`).join("");
  return `<div class="mq dark" id="mq"><div class="track" aria-hidden="true">${once}${once}</div><button class="mqbtn" id="mqbtn" type="button" aria-pressed="false">止める</button></div>`;
}

const SAY_WORDS = ["相場より高い", "査定額を", "お見せして、", "ご依頼を", "いただくことは", "しません。", "近くで実際に", "売れた事例を", "もとに、", "いくらなら", "買い手が", "つくかを、", "根拠と一緒に", "お伝えします。"];
function say(): string {
  return `<section class="sec light"><div class="wrap"><div class="rule" data-rv></div>` +
    `<p class="say" id="say" aria-label="${SAY_WORDS.join("")}">${SAY_WORDS.map((w) => `<span aria-hidden="true">${w}</span>`).join("")}</p></div></section>`;
}

/** 「売る、だけが答えではありません」の4枚(題・文・絵の線)。 */
interface WaysCopy { lede: string; items: ReadonlyArray<readonly [string, string, string]> }
const WAYS_DEFAULT: WaysCopy = {
  lede: "売る・貸す・しばらく持つ・住み続けて売る。それぞれを選んだときの金額や手間の見通しを並べてお伝えします。横にめくってご覧ください。",
  items: [
    ["売る", "今の価格の目安と、手元に残る金額の見込みをお伝えします。", `<path d="M8 26 L27 10 L46 26 M13 23 V44 H41 V23 M23 44 V32 H31 V44"/>`],
    ["貸す", "貸したときの家賃の目安や、かかる手間もご説明します。", `<circle cx="19" cy="27" r="9"/><path d="M28 27 H46 M40 27 V34 M46 27 V32"/>`],
    ["しばらく持つ", "持ち続けるときの費用と、気をつけたい期限を整理します。", `<circle cx="27" cy="27" r="18"/><path d="M27 15 V27 L35 32"/>`],
    ["住み続けて売る", "自宅を売った後も、そのまま住み続けられる方法（リースバック）もご案内します。", `<path d="M8 26 L27 10 L46 26 M13 23 V44 H41 V23"/><path d="M21 34 a6 6 0 0 1 12 0 M27 28 V25"/>`],
  ],
};
function ways(copy: WaysCopy = WAYS_DEFAULT): string {
  const way = (no: string, title: string, text: string, svg: string) =>
    `<article class="way"><div class="no">${no}</div><h3>${escapeHtml(title)}</h3><p>${escapeHtml(text)}</p><svg viewBox="0 0 54 54" aria-hidden="true">${svg}</svg></article>`;
  return `<section class="sec dark" style="padding-bottom:70px"><div class="wrap" data-rv><div class="rule"></div>` + h2(["売る、だけが", "答えではありません"]) +
    `<p class="lede f d2">${escapeHtml(copy.lede)}</p></div>` +
    `<div class="ways" id="ways">` +
    copy.items.map(([title, text, svg], i) => way(`0${i + 1}`, title, text, svg)).join("") +
    `</div><div class="dots" id="dots" aria-hidden="true">${copy.items.map((_, i) => `<i${i === 0 ? ` class="on"` : ""}></i>`).join("")}</div></section>`;
}

/** 買取の版の「買取と仲介、どちらが合うか」(売り方の4枚の節の代わり・2026-12-06 発注者の文)。 */
// 「|」の後ろは折り返さない(スマホ幅で1字だけ次の行に残さない)
const FIT_KAITORI = ["早く現金に|したい", "買い手を探す手間や内見の対応を|減らしたい", "売り出していることを周りに|知られたくない", "売るときの費用を|抑えたい"];
const FIT_CHUKAI = ["時間がかかっても、価格を|優先したい", "広く買い手を|探したい"];
/** 「前|後ろ」の後ろを折り返さない形にする(「|」が無ければそのまま)。 */
function nbTail(t: string): string {
  const i = t.indexOf("|");
  return i < 0 ? escapeHtml(t) : `${escapeHtml(t.slice(0, i))}<span class="nb">${escapeHtml(t.slice(i + 1))}</span>`;
}
function kaitoriFit(): string {
  const col = (cls: string, title: string, items: string[]) =>
    `<div class="fit${cls}"><h3>${escapeHtml(title)}</h3><ul>${items.map((t) => `<li>${nbTail(t)}</li>`).join("")}</ul></div>`;
  return `<section class="sec dark"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["買取と仲介、", "どちらが合うか"]) + `</div>` +
    `<div class="fits" data-rv>${col(" k f", "買取が向いている方", FIT_KAITORI)}${col(" f d2", "仲介が向いている方", FIT_CHUKAI)}</div>` +
    `<p class="cpq fitend">迷うときは、両方の金額を聞いてからお決めください。</p></div></section>`;
}

/** 買取の版の節(2026-12-04 発注者の文)。 */
function ittouNoContact(): string {
  return `<section class="sec light"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["入居者や管理会社へ、", "当社から連絡する", "ことはありません"]) +
    `<p class="lede f d2">査定の段階で、入居者の方や管理会社へ当社から連絡することはありません。まだ売ると決めていない段階でも、安心してご相談ください。</p></div></div></section>`;
}

/** 区分の版だけの節(「連絡しません」の節の後・2026-12-06 発注者の文)。 */
function kubunLoan(): string {
  return `<section class="sec dark"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["借入が残っている", "部屋もご相談ください"]) +
    `<p class="lede f d2">売却価格が借入の残りを下回る場合は、差額をご用意いただく必要があります。残っている金額と価格の目安を比べて、売る時期も含めてご説明します。</p></div></div></section>`;
}

/**
 * 買取の版の2枚: 買取 → 仲介の順(2026-12-06 発注者)。先に出す買取を目立つ地(a)に。文は 12-04 の一棟の版のまま
 * (「一棟」に当たる言葉は入っていない=区分も同じ文)。
 */
// 2026-12-06 発注者の確認済み: 仲介手数料・そのままの状態の2行を足す
const PANES_KAITORI = `<div class="pane a wipe"><small>早く確実に売りたい方</small><h3>買取で売る</h3><p>当社が直接買い取るほか、ご希望に応じて複数の買取会社もご紹介し、価格を並べてお見せします。入居者がいるままで買い取ります。</p><p>当社が直接買い取るため、仲介手数料はかかりません。</p><p>室内や建物を直さず、そのままの状態で買い取ります。</p><p class="c">一般に、仲介より価格は低くなります。</p></div>` +
  `<div class="pane b wipe r"><small>価格を重視したい方</small><h3>仲介で売る</h3><p>広く買主を探します。他社からの購入希望もすべてお伝えし、情報を抱え込むことはしません。</p><p class="c">買主が決まるまで、時間がかかることがあります。</p></div>`;

const PANES =`<div class="pane a wipe"><small>価格を重視したい方</small><h3>仲介で売る</h3><p>広く買主を探します。他社からの購入希望もすべてお伝えし、情報を抱え込むことはしません。</p><p class="c">買主が決まるまで、時間がかかることがあります。</p></div>` +
  `<div class="pane b wipe r"><small>早く確実に売りたい方</small><h3>買取で売る</h3><p>当社が直接買い取るほか、ご希望に応じて複数の買取会社もご紹介し、価格を並べてお見せします。荷物が残ったままでも構いません。</p><p class="c">一般に、仲介より価格は低くなります。</p></div>`;

function duo(): string {
  return `<section class="sec light"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["売り方は、", "仲介と買取の二つ"]) +
    `<p class="lede f d2">どちらもご案内できます。迷うときは、両方の金額を並べてお出しします。</p></div>` +
    `<div class="duo" data-rv>${PANES}</div></div></section>`;
}

function duoDark(panes = PANES): string {
  return `<section class="sec dark" style="padding-top:26px"><div class="wrap"><div class="duo dk" data-rv style="margin-top:0">${panes}</div></div></section>`;
}

/** compare 案の「両方の金額」の節。金額の表は置かない(2026-11-24 発注者: 査定書はこの表の形式では作らない・査定では仲介と買取の両方の金額を伝える)。 */
function compareBoth(extra = ""): string {
  return `<section class="sec light"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["迷うときは、", "両方の金額を聞いてから"]) +
    `<p class="lede f d2">査定では、仲介で売る場合の金額と、買取の場合の金額の両方をお伝えします。比べてから、お決めください。</p>` +
    // 買取の版だけの一文(もとの compare には出さない)
    (extra ? `<p class="lede f d2 bothx">${nbTail(extra)}</p>` : "") + `</div>` +
    ctaLink("両方の金額を無料で確かめる") +
    // 2026-11-25 発注者: ボタンの近くに、査定書の使い道
    `<p class="note" style="text-align:left">査定書は、ご家族の話し合いの材料としてお使いいただけます。</p></div></section>`;
}

/** compare 案のフォームの直前の一言(番号と受付時間が両方あるときだけ・2026-11-25 発注者)。 */
function compareCallNote(ctx: Ctx): string {
  const t = telWithHours(ctx);
  return t
    ? `<p class="lede cpcall">お申込みのあと、${escapeHtml(t.hours)}に担当者から1回お電話します。${escapeHtml(t.text)}からおかけします。メールをご希望の方には、メールでお送りします。</p>`
    : "";
}

function chapters(): string {
  const ch = (no: string, head: string[], text: string, cta = "") =>
    `<div class="ch" data-rv><div class="rule"></div><p class="chno f">${no}</p>${h2(head)}<p class="lede mn f d2">${text}</p>${cta}</div>`;
  return `<section class="sec light"><div class="wrap">` +
    ch("一", ["高い査定額は、", "お出ししません"], "相場より高い金額を見せられて依頼し、あとから値下げを重ねる。そうした売り方を、当社はしません。お伝えするのは「いくらなら買い手がつくか」です。近くで実際に売れた事例をもとに、根拠を書面でお渡しします。") +
    ch("二", ["買いたい人の声は、", "すべて届けます"], "他社から届いた購入の希望も、すべて売主さまにお伝えします。情報を抱え込んで、機会を減らすことはしません。") +
    ch("三", ["決めるのは、", "結果を見てから"], "査定とご相談は無料です。売るかどうかは、査定書をご覧になってからお決めください。しつこい電話はしません。", ctaLink(LP_CTA_LABEL, " f d3")) +
    `</div></section>`;
}

const FLOW_STEP1_DEFAULT = "机上の査定は2〜3営業日。現地の確認が必要な場合は1週間ほどで、査定書をお届けします。";
/** 買取の版は日数を約束しない(2026-12-04 発注者「2〜3営業日など日数は書かない」)。 */
const FLOW_STEP1_ITTOU = "机上の査定、または現地を確認したうえで、査定書をお届けします。";
/** 買取の版の節の最後の一文(2026-12-06 発注者)。 */
const FLOW_END_KAITORI = "当社が買い取る場合は、買い手を探す期間が|ありません。";
function flow(step1 = FLOW_STEP1_DEFAULT, end = ""): string {
  const step = (no: string, title: string, text: string) => `<div class="step"><em>${no}</em><h3>${title}</h3><p>${text}</p></div>`;
  return `<section class="sec dark"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["お引き渡しまで、", "五つの段階"]) +
    `<p class="lede f d2">ご相談からお引き渡しまで、3〜6か月ほどが目安です。途中でやめても構いません。</p></div>` +
    `<div class="flow" id="flow"><div class="rail"><i id="rail"></i></div>` +
    step("01", "ご相談・無料査定", escapeHtml(step1)) +
    step("02", "ご家族での話し合い", "査定の結果を材料に、売るかどうかを決めていただきます。急かしません。") +
    step("03", "販売のご依頼", "売ると決めた場合に、販売をお任せいただく契約を結びます。") +
    step("04", "販売活動・ご契約", "買主を探し、条件がまとまれば売買契約を結びます。") +
    step("05", "お引き渡し", "代金を受け取り、鍵をお渡しして完了です。") +
    `</div>` + (end ? `<p class="lede fend">${nbTail(end)}</p>` : "") + `</div></section>`;
}

const CASES: Array<[string, string, string]> = [
  ["神奈川県・マンション・築30年", "売買契約の直前まで買い手を探しご希望より高い価格で売却", "早く売りたいとのご依頼でした。ご希望の価格で購入を考える方が見つかりましたが、売買契約の直前まで、より良い条件の買い手を探し続けました。その結果、ご希望を上回る価格で購入される方が見つかり、売却にかかる諸費用やお引っ越しの費用もまかなうことができました。"],
  ["世田谷区・戸建て・築35年", "権利書も見つからない状態から相続税の申告期限までに売却", "相続人であるお子様たちはすでにそれぞれ家を所有しているため、売却のご相談をいただきました。不動産の権利書も見つからず、何から手を付けてよいか分からないという状況から始まりましたが、遺産の分割協議と並行して、納税計画、あわせて不動産の調査も進めさせていただきました。相続税の申告期限までに無事売却も完了し、ご兄弟でご両親の遺産を確実に受け継いでいただくことができました。"],
  ["埼玉県・戸建て・築20年", "リースバックで住み続けながら資金を用意し数年後にご自宅を買い戻し", "ご家族でお住まいのご自宅について、ご事情によりまとまった資金が必要になったとのご相談でした。ご自宅は相続されたもので借り入れは残っていませんでしたが、学校やお仕事の関係で、すぐに引っ越すことはできない状況でした。金融機関のリバースモーゲージも検討されましたが、金融機関の評価と市場の相場に開きがあり、必要な金額を一度に借りることはできなかったそうです。そこで当社から、リースバックをご提案しました。必要な資金を上回る評価が出たため、リースバック事業者と交渉し、売買価格を抑える代わりに家賃を下げていただきました。数年間賃貸でお住まいになった後、買い戻しの資金が整い、ご自宅を無事に買い戻されました。ご家族は一度も引っ越すことなく元の暮らしに戻られ、大変喜んでいただけました。"],
];
function cases(): string {
  return `<section class="sec light"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["これまでの", "ご相談から"]) + `</div><div class="cases">` +
    CASES.map(([where, title, text]) =>
      `<article class="case f" data-rv><small>${where}</small><h3>${title}</h3><div class="body"><div><p>${text}</p></div></div>` +
      `<button class="more" type="button" aria-expanded="false"><i aria-hidden="true"></i><span>続きを読む</span></button></article>`).join("") +
    `</div></div></section>`;
}

const FAQ: Array<[string, string]> = [
  ["相談したら、必ず売らないといけませんか？", "いいえ。査定の結果を見てから、売るかどうかをお決めいただけます。売却をしつこくお勧めすることはありません。"],
  ["査定に費用はかかりますか？", "かかりません。査定もご相談も無料です。"],
  ["住宅ローンが残っていても売れますか？", "売れた代金などでローンを完済できれば、売却できます。残っている金額と査定額を見比べて、見通しをお伝えします。"],
  ["住みながら売ることはできますか？", "できます。お住まいのまま販売を進め、引き渡しの時期はご都合をうかがって決めていきます。"],
  ["荷物が残ったままでも大丈夫ですか？", "大丈夫です。空き家の場合は、家具や荷物が残ったままの状態で査定できます。片付けの進め方もあわせてご案内します。"],
  ["どの地域の不動産を相談できますか？", "東京都・神奈川県・埼玉県・千葉県の一都三県の不動産を承っています。"],
];
/** 一棟の版の FAQ(2026-12-04 発注者: /lp/ittou-apartment・/lp/ittou-mansion に登録済みの6問と同じ文)。 */
const FAQ_ITTOU_QUIET: [string, string] = ["入居者や管理会社に知られずに相談できますか？", "はい。査定の段階で、入居者の方や管理会社へ当社から連絡することはありません。"];
const FAQ_ITTOU_TENANT: [string, string] = ["入居者がいるままでも売れますか？", "はい、ご相談いただけます。入居中の方との賃貸借契約は、新しい持ち主に引き継がれます。"];
const FAQ_ITTOU_LOAN: [string, string] = ["借入が残っていても売れますか？", "売却代金などで借入を返済し、担保を外せる見込みがあれば売却できます。残っている金額と価格の目安を比べて、ご説明します。"];
const FAQ_ITTOU_NOT_SELL: [string, string] = ["相談したら、必ず売らないといけませんか？", "いいえ。持ち続けるという結論でも構いません。ご相談いただいたからといって、売却をしつこくお勧めすることはありません。"];
const FAQ_ITTOU_FEE: [string, string] = ["査定に費用はかかりますか？", "かかりません。査定とご相談は無料です。"];
const FAQ_APARTMENT: ReadonlyArray<[string, string]> = [
  FAQ_ITTOU_QUIET, FAQ_ITTOU_TENANT,
  ["空室が多くても売れますか？", "はい、ご相談いただけます。空室の状況を踏まえた価格の目安と、売り方の見通しをお伝えします。"],
  FAQ_ITTOU_LOAN, FAQ_ITTOU_NOT_SELL, FAQ_ITTOU_FEE,
];
const FAQ_MANSION: ReadonlyArray<[string, string]> = [
  FAQ_ITTOU_QUIET, FAQ_ITTOU_TENANT, FAQ_ITTOU_LOAN,
  ["一括借り上げ(サブリース)の契約中でも相談できますか？", "はい。契約の内容によって売り方が変わるため、契約書を一緒に確かめるところから承ります。"],
  FAQ_ITTOU_NOT_SELL, FAQ_ITTOU_FEE,
];
/** 区分の版(2026-12-06 発注者: /lp/kubun-mansion に登録済みの6問と同じ文・借入の答えだけ一棟と違う)。 */
const FAQ_KUBUN: ReadonlyArray<[string, string]> = [
  FAQ_ITTOU_QUIET, FAQ_ITTOU_TENANT,
  ["借入が残っていても売れますか？", "売却代金などで借入を返済し、担保を外せる見込みがあれば売却できます。売却価格が借入の残りを下回る場合は、差額のご用意が必要です。"],
  FAQ_MANSION[3], FAQ_ITTOU_NOT_SELL, FAQ_ITTOU_FEE,
];
/** 買取の版で、登録済みの6問の前に足す2問(2026-12-06 発注者)。 */
const FAQ_KAITORI_HEAD: ReadonlyArray<[string, string]> = [
  ["買取と仲介は、どう違いますか？", "買取は、当社が直接買い取る方法です。仲介は、当社が買い手を探して売る方法です。どちらが合うかは、価格を優先するか、早さや手間の少なさを優先するかで変わります。"],
  ["買取と仲介、両方の金額を聞くことはできますか？", "はい。両方の金額をお伝えしますので、比べてからお決めください。"],
  ["買取の金額は、どのくらいで分かりますか？", "お申し込みから1週間ほどでお伝えします。物件の状況によって前後することがあります。"],
];

function faq(items: ReadonlyArray<[string, string]> = FAQ): string {
  return `<section class="sec dark"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["よくあるご質問"]) + `</div><div class="faq" id="faq">` +
    items.map(([q, a], i) =>
      `<div class="q${i === 0 ? " open" : ""}"><button type="button" aria-expanded="${i === 0}">${escapeHtml(q)}<span class="x" aria-hidden="true"></span></button><div class="a"><div><p>${escapeHtml(a)}</p></div></div></div>`).join("") +
    `</div></div></section>`;
}

/** compare 案の買取の版の差し替え(見た目・動き・フォームは同じ)。 */
interface CompareCopy {
  /** 物件の呼び名(小見出し・見出しに入る)。 */
  kind: string;
  /** 見出しの大きさの割る数(hcStyle)。 */
  hcDiv: number;
  sky: string;
  /** 登録済みの6問(この前に FAQ_KAITORI_HEAD を足す)。 */
  faq: ReadonlyArray<[string, string]>;
  /** 「借入が残っている部屋も」の節を出すか(区分だけ)。 */
  loan: boolean;
}
const COMPARE_COPY: Readonly<Record<LpCompareVariant, CompareCopy>> = {
  apartment: { kind: "一棟アパート", hcDiv: 12.5, sky: SKY_APARTMENT, faq: FAQ_APARTMENT, loan: false },
  mansion: { kind: "一棟マンション", hcDiv: 13.5, sky: SKY_MANSION, faq: FAQ_MANSION, loan: false },
  kubun: { kind: "区分マンション", hcDiv: 13.5, sky: SKY_KUBUN, faq: FAQ_KUBUN, loan: true },
};

/** 「両方の金額」の節に足す一文(2026-12-06 発注者の確認済み・仲介の査定の日数は書かない)。 */
const BOTH_KAITORI = "買取の金額は、お申し込みから1週間ほどで|お伝えします。";

/**
 * 買取の版のフォームの直前の一文(必ず出す・2026-12-06 発注者)。番号と受付時間があるときは
 * compareCallNote と重ならないよう1文にまとめる(発注者が B を選択)。
 */
function kaitoriCallNote(ctx: Ctx): string {
  const t = telWithHours(ctx);
  const head = t
    ? `お申し込みのあと、${escapeHtml(t.hours)}に担当者から1回お電話します。${escapeHtml(t.text)}からおかけします。`
    : "お申し込みのあと、担当者から1回お電話します。";
  return `<p class="lede cpcall">${head}メールをご希望の方には、メールでご連絡します。しつこい電話はしません。</p>`;
}

/**
 * 買取の版の並び(2026-12-06 発注者): 冒頭 → 買取/仲介の2枚 → 両方の金額 → どちらが合うか → 連絡しません
 * (→ 区分は借入の節)→ 約束の一文 → 五つの段階 → FAQ 8問 → 申込。cases(事例)は出さない。
 */
function compareKaitori(c: Ctx, copy: CompareCopy): string[] {
  return [
    heroKaitori(copy), duoDark(PANES_KAITORI), compareBoth(BOTH_KAITORI), kaitoriFit(), ittouNoContact(),
    ...(copy.loan ? [kubunLoan()] : []),
    say(), flow(FLOW_STEP1_ITTOU, FLOW_END_KAITORI), faq([...FAQ_KAITORI_HEAD, ...copy.faq]),
    apply(c, kaitoriCallNote(c)),
  ];
}

function apply(ctx: Ctx, beforeForm = ""): string {
  const form = ctx.form ? beforeForm + formOpen(ctx, ctx.form, "form", "", "form") + formFields(ctx, "", ctx.form) + submit(ctx, "margin-top:6px", "light") + `</form>` : "";
  const tel = ctx.tel
    ? `<div style="margin-top:56px;text-align:center" data-rv class="f"><p style="font-family:var(--mincho);letter-spacing:.2em;font-size:14px">お電話でのご相談</p>` +
      `<a class="telbig" href="${ctx.tel.href}">${escapeHtml(ctx.tel.text)}</a><p class="note" style="margin-top:6px">${escapeHtml(LP_BRAND.phoneHours)}</p></div>`
    : "";
  return `<section class="sec light" id="apply"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["無料査定の", "お申し込み"]) +
    `<p class="lede f d2">お名前と電話番号だけでお送りいただけます。査定・ご相談は無料で、売却を前提にしません。しつこい電話はしません。</p></div>` +
    form + tel + `</div></section>`;
}

const ORDER: Record<LpDesignKey, (ctx: Ctx) => string[]> = {
  base: (c) => [heroBase(), marquee(), say(), ways(), duo(), flow(), cases(), faq(), apply(c)],
  form: (c) => [heroForm(c), marquee(), say(), ways(), duo(), flow(), cases(), faq(), apply(c)],
  question: (c) => [heroQuestion(c), marquee(), say(), ways(), duo(), flow(), cases(), faq(), apply(c)],
  compare: (c) => [heroCompare(), duoDark(),compareBoth(), ways(), say(), flow(), cases(), faq(), apply(c, compareCallNote(c))],
  editorial: (c) => [heroEditorial(), marquee(), chapters(), ways(), duo(), flow(), cases(), faq(), apply(c)],
};

/**
 * 最初に読む一言: スクリプトが動く印(html.rv)を付ける。本体のスクリプトが4秒たっても動き出さなければ(読み込みや実行の失敗)、
 * 印を外して全部見せる(スクロールで現れる部分を隠したままにしない)。
 */
const RV_HEAD_SCRIPT = 'document.documentElement.classList.add("rv");setTimeout(function(){if(!window.__lpDesignReady){document.documentElement.classList.remove("rv")}},4000);';

/**
 * 動き(見本のスクリプトを写し、無い部品でも止まらないようにしたもの・固定の文字列)。
 *  - 画面に入った部品に .in。IntersectionObserver が無ければ全部出す。8秒操作が無ければ全部出す(スクロールしない撮影・巡回でも読める)。
 *  - 「動きを減らす」設定ではスクロールに連動する動きをしない(文言はすべて見える)。
 *  - 途中で失敗したら印(rv)を外して全部見せる。
 */
const MOTION_SCRIPT = [
  "(function(){var root=document.documentElement;try{",
  'var reduce=window.matchMedia?window.matchMedia("(prefers-reduced-motion: reduce)"):{matches:true};',
  "var $=function(s,r){return(r||document).querySelector(s)},$$=function(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))};",
  'function reveal(el){el.classList.add("in");$$(".m,.f,.rule,.wipe",el).forEach(function(c){c.classList.add("in")})}',
  'var targets=$$("[data-rv]");',
  'if("IntersectionObserver" in window){var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){reveal(e.target);io.unobserve(e.target)}})},{threshold:.18,rootMargin:"0px 0px -6% 0px"});targets.forEach(function(t){io.observe(t)})}else{targets.forEach(reveal)}',
  'var acted=false;["scroll","pointerdown","keydown","wheel","touchstart"].forEach(function(ev){window.addEventListener(ev,function(){acted=true},{passive:true,once:true})});',
  "setTimeout(function(){if(!acted){targets.forEach(reveal)}},8000);",
  'var top=$("#top"),bar=$("#bar"),hero=$("#hero"),sky=$("#sky"),say=$("#say"),words=say?$$("span",say):[],flow=$("#flow"),rail=$("#rail"),steps=flow?$$(".step",flow):[],apply=$("#apply"),ticking=false;',
  "function prog(el,a,b){var r=el.getBoundingClientRect(),vh=window.innerHeight;return Math.max(0,Math.min(1,(vh*a-r.top)/(r.height+vh*(a-b))))}",
  "function frame(){ticking=false;var y=window.scrollY||window.pageYOffset||0,vh=window.innerHeight,hh=hero?hero.offsetHeight:0;",
  'if(top){top.classList.toggle("solid",y>24)}',
  'if(bar){var near=false;if(apply){var ar=apply.getBoundingClientRect();near=ar.top<vh*.75&&ar.bottom>vh*.3}bar.classList.toggle("show",y>hh*.7&&!near)}',
  "if(reduce.matches)return;",
  'if(sky&&y<hh){sky.style.transform="translate3d(0,"+(y*.22).toFixed(1)+"px,0)";sky.style.opacity=String(Math.max(0,1-y/(hh*.75)))}',
  'if(say){var p=prog(say,.82,.38),n=Math.round(p*words.length);for(var i=0;i<words.length;i++){words[i].classList.toggle("on",i<n)}}',
  'if(flow&&rail){var fp=prog(flow,.72,.45);rail.style.transform="scaleY("+fp.toFixed(3)+")";for(var j=0;j<steps.length;j++){steps[j].classList.toggle("on",fp>=j/(steps.length-1)-.02)}}}',
  "function onScroll(){if(!ticking){ticking=true;requestAnimationFrame(frame)}}",
  'window.addEventListener("scroll",onScroll,{passive:true});window.addEventListener("resize",onScroll);frame();',
  'if(reduce.matches){words.forEach(function(w){w.classList.add("on")});steps.forEach(function(s){s.classList.add("on")})}',
  'var ways=$("#ways"),dots=$$("#dots i"),cards=ways?$$(".way",ways):[];',
  'if(ways){ways.addEventListener("scroll",function(){var c=ways.scrollLeft+ways.clientWidth/2,best=0,bd=1e9;cards.forEach(function(el,i){var d=Math.abs(el.offsetLeft+el.offsetWidth/2-c);if(d<bd){bd=d;best=i}});dots.forEach(function(d,i){d.classList.toggle("on",i===best)})},{passive:true})}',
  'var mq=$("#mq"),mb=$("#mqbtn");if(mq&&mb){mb.addEventListener("click",function(){var p=mq.classList.toggle("paused");mb.setAttribute("aria-pressed",String(p));mb.textContent=p?"動かす":"止める"})}',
  '$$("#faq .q").forEach(function(q){var b=$("button",q);if(b){b.addEventListener("click",function(){var o=q.classList.toggle("open");b.setAttribute("aria-expanded",String(o))})}});',
  '$$(".case").forEach(function(c){var b=$(".more",c);if(b){b.addEventListener("click",function(){var o=c.classList.toggle("open");b.setAttribute("aria-expanded",String(o));var s=$("span",b);if(s){s.textContent=o?"閉じる":"続きを読む"}})}});',
  '$$(".cta").forEach(function(c){c.addEventListener("touchstart",function(){c.classList.add("fill")},{passive:true});c.addEventListener("touchend",function(){setTimeout(function(){c.classList.remove("fill")},380)})});',
  "window.__lpDesignReady=1;",
  '}catch(_){root.classList.remove("rv")}})();',
].join("");

/**
 * question 案の3つの質問(見本のスクリプト+選んだ答えを今の欄 message / propertyAddress に写す・固定の文字列)。
 * 市区町村の欄で Enter を押しても送信しない(お名前・電話の欄はまだ見えていない)=次の質問へ進む。
 * 日本語入力の変換を確定する Enter(isComposing / keyCode 229)では進まない。
 */
const QUESTION_SCRIPT = [
  '(function(){var w=document.getElementById("wz");if(!w)return;try{',
  `var CP=${QUESTION_COMPOSE_SOURCE};`,
  'var s=0,A=function(l){return Array.prototype.slice.call(l)},st=A(w.querySelectorAll(".stp")),pb=document.getElementById("pgb"),pt=document.getElementById("pgt"),bk=w.querySelector(".back"),nm=["一","二","三"];',
  'var kind="",pref="",cs=false,city=w.querySelector("[data-q-city]"),note=w.querySelector("[data-q-note]");',
  'function sync(){var v=CP(kind,pref,city?city.value:"",note?note.value:"",cs);var m=w.querySelector("input[name=message]"),a=w.querySelector("input[name=propertyAddress]");if(m){m.value=v.message}if(a){a.value=v.propertyAddress}}',
  // 相談しながら進めたい(cs): 連絡方法などの欄を隠す。隠した欄は「電話・メールなし・時間帯なし」に戻す(隠れた欄で送信が止まらない)。
  'function setCs(on){cs=on;w.classList.toggle("cs",cs);if(!cs)return;var ph=w.querySelector(\'input[name="contactPref"][value="phone"]\');if(ph){ph.checked=true}' +
    'var em=w.querySelector("input[name=email]");if(em){em.value=""}var tm=w.querySelector("select[name=contactTime]");if(tm){tm.value=""}}',
  'function go(n){s=n;st.forEach(function(e,i){e.classList.toggle("on",i===n)});if(pb){pb.style.transform="scaleX("+((n+1)/3).toFixed(4)+")"}if(pt){pt.textContent="質問 "+nm[n]+"／三"}if(bk){bk.hidden=n===0}}',
  'st.forEach(function(e,i){var ts=A(e.querySelectorAll(".tile"));ts.forEach(function(t){t.addEventListener("click",function(){ts.forEach(function(o){o.setAttribute("aria-pressed",String(o===t))});',
  'if(t.hasAttribute("data-qcs")){kind="";setCs(true)}else if(t.hasAttribute("data-qk")){kind=t.getAttribute("data-qk");setCs(false)}if(t.hasAttribute("data-qp")){pref=t.getAttribute("data-qp")}sync();' +
    'if(i===0){setTimeout(function(){go(cs?st.length-1:1)},380)}})})});',
  'if(city){city.addEventListener("input",sync);city.addEventListener("keydown",function(e){if(e.isComposing||e.keyCode===229)return;if(e.key==="Enter"||e.keyCode===13){e.preventDefault();sync();go(Math.min(st.length-1,s+1))}})}',
  'if(note){note.addEventListener("input",sync)}',
  'A(w.querySelectorAll(".nx")).forEach(function(b){b.addEventListener("click",function(){sync();go(Math.min(st.length-1,s+1))})});',
  // 相談の段から戻ると質問1へ(質問2は飛ばしている)。
  'if(bk){bk.addEventListener("click",function(){go(cs&&s===st.length-1?0:Math.max(0,s-1))})}',
  '}catch(_){document.documentElement.classList.remove("rv")}})();',
].join("");

/** variant: compare 案の買取の版(lpCompareVariantForSlug)。compare 以外の見た目では使わない。 */
export function renderLpDesignPage(design: LpDesignKey, input: LpRenderInput, variant: LpCompareVariant | null = null): string {
  const phone = input.company.phone;
  const ctx: Ctx = {
    tel: phone ? { href: `tel:${escapeHtml(phone)}`, text: formatPhoneJp(phone).value } : null,
    hours: LP_BRAND.phoneHours.trim() || null,
    form: input.form && !input.form.disabled ? input.form : null,
    pub: input.mode === "public" ? (input.public ?? null) : null,
    contact: CONTACT_PREF_DESIGNS.has(design),
  };
  const logo = (style = "") =>
    `<img class="logo" src="${LP_LOGO_LIGHT.src}" alt="${LP_LOGO_LIGHT.alt}" width="${LP_LOGO_LIGHT.width}" height="${LP_LOGO_LIGHT.height}"${style ? ` style="${style}"` : ""}>`;
  const header = `<header class="top" id="top"><div class="wrap">${logo()}${ctx.tel ? `<a class="toptel" href="${ctx.tel.href}">${escapeHtml(ctx.tel.text)}</a>` : ""}</div></header>`;
  const footer = `<footer class="foot dark"><div class="wrap">${logo("height:26px;margin-bottom:14px")}` +
    (input.company.name ? `${escapeHtml(input.company.name)}<br>` : "") +
    `${escapeHtml(LP_BRAND.address)}<br>${escapeHtml(LP_BRAND.license)}` +
    // reCAPTCHA の規約の一文(キーがあるときだけ・住所・免許番号のすぐ下=案ア・2026-12-14 発注者)。
    lpRecaptchaCreditHtml(ctx.form ? ctx.pub?.recaptchaSiteKey : null, "dark") + `</div></footer>`;
  const bar = `<div class="bar" id="bar"><div${ctx.tel ? "" : ` class="one"`}><a class="p" href="#apply">${escapeHtml(LP_CTA_LABEL)}</a>` +
    // 「電話」ボタンに番号も出す(5案共通・2026-11-25 発注者)。
    (ctx.tel ? `<a class="s" href="${ctx.tel.href}"><small>電話</small>${escapeHtml(ctx.tel.text)}</a>` : "") + `</div></div>`;
  const googleTag = ctx.pub?.google ? googleTagScripts(ctx.pub.google, ctx.pub.safeQuery) : "";
  const kaitori = design === "compare" && variant ? COMPARE_COPY[variant] : null;
  // 説明文: 買取の版=最初の画面の2文(2026-12-07 発注者)。ほかは今までどおりリード文。
  const ogMeta = ctx.pub ? ogMetaTags(input, ctx.pub, kaitori ? KAITORI_DESCRIPTION : undefined) : "";
  // 検索に載せる公開LP(DMの種類でリンクの名前が入っているもの=lp-search-index.ts)だけ index,follow・canonical・「ほかの物件のご相談」。ほかは今までどおり。
  const search = ctx.pub?.search ?? null;
  const robots = search ? "index,follow" : "noindex,nofollow";
  const canonical = search?.canonicalUrl ? `<link rel="canonical" href="${escapeHtml(search.canonicalUrl)}">` : "";
  const related = search && search.related.length > 0
    ? `<section class="sec dark more" aria-label="ほかの物件のご相談"><div class="wrap"><div class="rule"></div><h2 class="h2">ほかの物件のご相談</h2><ul class="morel">` +
      search.related.map((l) => `<li><a href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a></li>`).join("") + `</ul></div></section>`
    : "";
  // 買取の版だけの CSS は後ろに足す(4区の案5の出力は変えない)。リンクの節の CSS も出すときだけ。
  // 「今の相場の動き」(lp-market.ts・2026-12-24 発注者): FAQ の前に入れる(どの並びも最後が申込・その前が FAQ)。
  // 一棟アパート・一棟マンションの版は区分の単価を当てはめないよう表を出さない。
  const market = lpMarketDesignSectionHtml(design === "compare" && (variant === "apartment" || variant === "mansion") ? "ittou" : "default", h2);
  const parts = kaitori ? compareKaitori(ctx, kaitori) : ORDER[design](ctx);
  if (market) parts.splice(Math.max(0, parts.length - 2), 0, market);
  const css = LP_DESIGN_COMMON_CSS + "\n" + LP_DESIGN_EXTRA_CSS[design] + (kaitori ? "\n" + LP_COMPARE_KAITORI_CSS : "") +
    (related ? "\n" + LP_DESIGN_RELATED_CSS : "");
  const scripts = `<script>${MOTION_SCRIPT}</script>` +
    (design === "question" ? `<script>${QUESTION_SCRIPT}</script>` : "") +
    // 広告用の公開ページだけ: 広告のクリックIDをタブの中に覚え、ほかの公開名へ移っても申込フォームに足す(lp-click-ids.ts)。
    (ctx.pub ? `<script data-lp-click-ids="1">${LP_CLICK_ID_KEEP_SCRIPT}</script>` : "") +
    (ctx.form ? `<script>${INQUIRY_SUBMIT_ALL_FORMS_SCRIPT}</script>` : "");
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<meta name="robots" content="${robots}"><meta name="referrer" content="strict-origin"><title>${escapeHtml(input.headline)}</title>${canonical}${ogMeta}` +
    `<style>body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style><style>${css}</style>${market ? `<style>${LP_MARKET_DESIGN_CSS}</style>` : ""}` +
    `<script>${RV_HEAD_SCRIPT}</script>${googleTag}${lpRecaptchaHeadHtml(ctx.form ? ctx.pub?.recaptchaSiteKey : null)}</head><body data-lp-design="${design}">` +
    header + parts.join("") + related + footer + bar + scripts + `</body></html>`;
}
