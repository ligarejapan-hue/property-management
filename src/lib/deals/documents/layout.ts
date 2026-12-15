import type { CompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { html, raw, type HtmlValue, type SafeHtml } from "./html";

/** 書類の書体。表と数字はゴシック、領収書・委任状・お知らせは明朝(設計 §4.2)。サーバーに入っている書体を名前で使う。 */
export const GOTHIC = `"BIZ UDGothic","BIZ UDゴシック","Yu Gothic","Meiryo",sans-serif`;
export const MINCHO = `"BIZ UDMincho","BIZ UD明朝","Yu Mincho",serif`;

const BASE_CSS = `
@page { size: A4 portrait; margin: 14mm 14mm 16mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; color: #111; }
body { font-size: 10pt; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.doc { width: 182mm; margin: 0 auto; }
@media screen { body { background: #e5e7eb; padding: 8mm 0; } .doc { background: #fff; padding: 14mm; width: 210mm; min-height: 297mm; box-shadow: 0 1px 4px rgba(0,0,0,.15); } }
h1 { font-size: 16pt; text-align: center; letter-spacing: .2em; margin: 0 0 4mm; }
h2 { font-size: 11pt; margin: 5mm 0 1.5mm; padding-left: 2mm; border-left: 3px solid #333; }
table { width: 100%; border-collapse: collapse; page-break-inside: auto; }
tr { page-break-inside: avoid; }
th, td { border: 1px solid #999; padding: 1.2mm 2mm; vertical-align: top; }
th { background: #f3f4f6; font-weight: normal; text-align: left; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
tr.total th, tr.total td { font-weight: bold; background: #f9fafb; }
.meta { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 3mm; }
.customer { font-size: 13pt; border-bottom: 1px solid #333; padding: 0 2mm 1mm; min-width: 70mm; }
.right { text-align: right; }
.notes { margin: 2mm 0 0; padding-left: 5mm; font-size: 8.5pt; color: #333; }
.company { margin-top: 8mm; text-align: right; font-size: 9pt; line-height: 1.6; }
.company .name { font-size: 11pt; }
.company .logo { display: block; margin: 0 0 1.5mm auto; max-height: 14mm; max-width: 50mm; height: auto; width: auto; }
.greeting, .remarks { white-space: pre-wrap; margin: 3mm 0; }
.remarks { font-size: 8.5pt; color: #333; }
.doc.fit1 { font-size: 9pt; line-height: 1.35; }
.doc.fit1 h1 { font-size: 14pt; margin-bottom: 2mm; }
.doc.fit1 h2 { font-size: 10pt; margin: 2mm 0 0.8mm; }
.doc.fit1 th, .doc.fit1 td { padding: 0.5mm 1.5mm; }
.doc.fit1 .company { margin-top: 3mm; }
.doc.fit2 { font-size: 8.5pt; line-height: 1.25; }
.doc.fit2 h1 { font-size: 13pt; margin-bottom: 1.5mm; }
.doc.fit2 h2 { font-size: 9.5pt; margin: 1.5mm 0 0.5mm; }
.doc.fit2 th, .doc.fit2 td { padding: 0.3mm 1.5mm; }
.doc.fit2 .company { margin-top: 2mm; }
`;

/**
 * 1ページに収めるための詰め方の段(2026-12-15 発注者「すべての書類に共通して2ページになるときだけ文字を小さく」)。
 * 0=普通(字の大きさは変えない)・1=9pt・2=8.5pt(社内用の書類だけ)。発行の道が普通の形で PDF を作り、2ページなら段を上げて作り直す。
 */
export type FitLevel = 0 | 1 | 2;
/** 1ページだけの書類で試す段(お客様に渡す書類は 9pt まで・社内用は 8.5pt まで・2026-12-15 発注者)。 */
export const fitLevelsOf = (internal: boolean): FitLevel[] => (internal ? [0, 1, 2] : [0, 1]);
/** documentHtml の HTML を、段 level の詰め方にする(.doc に class を足すだけ・中身は変えない)。 */
export function fitDocumentHtml(doc: string, level: FitLevel): string {
  if (level === 0) return doc;
  const from = '<body><div class="doc">';
  if (!doc.includes(from)) return doc;
  return doc.replace(from, `<body><div class="doc fit${level}">`);
}

/** 発行の道が試す順(A4 の段 → A3 を使える書類は A3 の段)。 */
export function onePageStepsOf(o: { internal?: boolean; a3?: boolean }): { level: FitLevel; paper: Paper }[] {
  const levels = fitLevelsOf(!!o.internal);
  return [...levels.map((level) => ({ level, paper: "a4" as Paper })), ...(o.a3 ? levels.map((level) => ({ level, paper: "a3" as Paper })) : [])];
}

/** 用紙。A3 は A4 で入らないときだけ使う書類(準備チェックリスト・2026-12-15 発注者「できない場合A3１枚に」)。 */
export type Paper = "a4" | "a3";
/** 用紙ごとの、本文が入る高さ(mm)。余白は上14mm・下16mm(BASE_CSS の @page)。 */
export const PAGE_BODY_MM: Record<Paper, number> = { a4: 297 - 30, a3: 420 - 30 };
const A3_CSS = `@page { size: A3 portrait; margin: 14mm 14mm 16mm; } .doc { width: 269mm; } @media screen { .doc { width: 297mm; min-height: 420mm; } }`;

/**
 * 余白があるときに自動でバランスを取る(2026-12-15 発注者「余白がある場合自動でバランスを調整できない？」
 * 「余裕がある場合お持ちいただくものを２列に分ける必要もない」)。PDF を作るブラウザの中で1回だけ動く。
 * ① 2列の箇条(ul.items)は、1列にしても1ページに入るなら1列にする。
 * ② それでも下が空くなら、表の行の上下と見出しの上を同じだけ広げて、ページの下まで使う(1行あたり最大2mm・字の大きさは変えない)。
 * 入りきらない書類(2ページ以上)では何もしない。表も見出しも無い書類(領収書)も何もしない。
 */
const BALANCE_JS = `(function(){
var d=document.querySelector('.doc');if(!d)return;
var mm=96/25.4,limit=(Number(d.getAttribute('data-page-h'))||${PAGE_BODY_MM.a4})*mm-8*mm,cs=getComputedStyle(d);
function H(){var m=d.style.minHeight;d.style.minHeight='0px';var h=d.scrollHeight-parseFloat(cs.paddingTop)-parseFloat(cs.paddingBottom);d.style.minHeight=m;return h;}
var lists=[].slice.call(d.querySelectorAll('ul.items:not(.one)'));
if(lists.length){lists.forEach(function(u){u.classList.add('one');});if(H()>limit)lists.forEach(function(u){u.classList.remove('one');});}
var h=H();if(h>=limit)return;
var cells=[].slice.call(d.querySelectorAll('th,td')).map(function(c){var s=getComputedStyle(c);return [c,parseFloat(s.paddingTop),parseFloat(s.paddingBottom)];});
var heads=[].slice.call(d.querySelectorAll('h2')).map(function(e){return [e,parseFloat(getComputedStyle(e).marginTop)];});
var n=2*d.querySelectorAll('tr').length+2*heads.length;if(!n)return;
function apply(g){cells.forEach(function(x){x[0].style.paddingTop=(x[1]+g)+'px';x[0].style.paddingBottom=(x[2]+g)+'px';});heads.forEach(function(x){x[0].style.marginTop=(x[1]+2*g)+'px';});}
var g=Math.min((limit-h)/n,2*mm);
for(var i=0;i<12;i++){apply(g);if(H()<=limit){d.setAttribute('data-balanced',String(Math.round(g*100)/100));return;}g*=0.75;}
apply(0);
})();`;

/**
 * 1ページだけの書類の、発行の道が作る形: 詰め方の段 level・用紙 paper・余白のバランス取り(balance)。
 * documentHtml の HTML でなければそのまま返す。
 */
export function onePageDocumentHtml(doc: string, opts: { level: FitLevel; paper?: Paper; balance?: boolean }): string {
  const paper = opts.paper ?? "a4";
  const from = '<body><div class="doc">';
  if (!doc.includes(from)) return doc;
  let out = fitDocumentHtml(doc, opts.level).replace(/<body><div class="doc( fit[12])?">/, (m) => m.replace('<div class="doc', `<div data-page-h="${PAGE_BODY_MM[paper]}" class="doc`));
  if (paper === "a3") out = out.replace("</head>", `<style>${A3_CSS}</style></head>`);
  if (opts.balance !== false) out = out.replace("</body></html>", `<script>${BALANCE_JS}</script></body></html>`);
  return out;
}

/** 書類に埋め込めるロゴの形(PNG・JPEG の data: の URL)。それ以外は出さない(外の URL を読ませない)。 */
const LOGO_DATA_URI = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+=*$/;

/**
 * 会社欄。ロゴは取引の設定で登録したもの(縦横比は保ったまま、枠の中に収める)。
 * joinContact=住所と TEL・FAX を1行に(残金決済のご案内を1ページに収める・2026-12-15。ほかの書類は今のまま)。
 */
export function companyBlock(c: CompanyProfile, logo?: string | null, opts: { joinContact?: boolean } = {}): SafeHtml {
  const tel = [c.tel && `TEL ${c.tel}`, c.fax && `FAX ${c.fax}`].filter(Boolean).join(" / ");
  const contact = opts.joinContact
    ? html`${[c.address, tel].some(Boolean) ? html`<div>${[c.address, tel].filter(Boolean).join(" / ")}</div>` : null}`
    : html`${c.address ? html`<div>${c.address}</div>` : null}
${tel ? html`<div>${tel}</div>` : null}`;
  return html`<div class="company">
${logo && LOGO_DATA_URI.test(logo) ? html`<img class="logo" src="${logo}" alt="">` : null}
<div class="name">${c.nameJa}</div>
${c.license ? html`<div>${c.license}</div>` : null}
${contact}
</div>`;
}

/** A4 縦の書類1つ分の完全な HTML。外の URL は読まない(PDF を作るブラウザも外を読まない設定)。 */
export function documentHtml(opts: { title: string; font?: "gothic" | "mincho"; body: HtmlValue; /** この書類だけの CSS(固定の文字だけを渡す)。 */ css?: string }): string {
  const font = opts.font === "mincho" ? MINCHO : GOTHIC;
  return `<!DOCTYPE html>${html`<html lang="ja"><head><meta charset="utf-8"><title>${opts.title}</title>
<style>${raw(BASE_CSS)} body { font-family: ${raw(font)}; }${opts.css ? raw(opts.css) : null}</style></head>
<body><div class="doc">${opts.body}</div></body></html>`.__html}`;
}
