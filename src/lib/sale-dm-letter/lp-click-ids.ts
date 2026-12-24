/**
 * 広告のクリックID(広告の成約データを送り返す準備 Phase 1・2026-12-20 発注者)。
 *  - gclid / gbraid / wbraid = Google 広告、yclid = Yahoo!広告、oppref = ChatGPT の広告。
 *  - LP を開いた URL から読み、フォームの隠し欄で申込と一緒に送る。ページ内の移動(ほかの公開名へのリンク)で
 *    消えないよう、ブラウザのタブの中(sessionStorage)にだけ覚える。クッキー・長期保存はしない(発注者決定)。
 *  - 値は広告の会社が発行する乱数の印。許可リスト(英数字と . _ - だけ・英字を1つ以上・256字まで)に合わないものは
 *    保存しない(切り詰めない=形の崩れた印を送り返すと別の人の成果になり得る)。電話番号(数字と - だけ)・
 *    メール(@)・空白を含む値はここで落ちる。
 * ⚠このファイルは何も import しない(lp-page.ts と lp-public.ts の両方から読む=循環させない)。
 */

/** フォームの隠し欄の名前 = URL の query の鍵 = 保存する列名。並びは画面・CSV に出す順。 */
export const LP_CLICK_ID_KEYS = ["gclid", "gbraid", "wbraid", "yclid", "oppref"] as const;
export type LpClickIdKey = (typeof LP_CLICK_ID_KEYS)[number];

/** Google 広告のクリックID(送り返す CSV の対象・Google のタグの page_location に付け直す対象)。 */
export const GOOGLE_CLICK_ID_KEYS: readonly LpClickIdKey[] = ["gclid", "gbraid", "wbraid"];

export const LP_CLICK_ID_MAX = 256;
/** 英数字と . _ - だけ・英字を1つ以上・1〜256字。ブラウザ側の覚える処理(LP_CLICK_ID_KEEP_SCRIPT)も同じ規則。 */
export const LP_CLICK_ID_RE = /^(?=[A-Za-z0-9._-]*[A-Za-z])[A-Za-z0-9._-]{1,256}$/;

/** 前後の空白を除いて、規則に合えばその値・合わなければ null。 */
export function normalizeLpClickId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  return LP_CLICK_ID_RE.test(v) ? v : null;
}

/** sessionStorage の鍵(タブを閉じると消える)。 */
export const LP_CLICK_ID_STORAGE_KEY = "lp_click_ids";

/** タブの中に一緒に覚える utm の鍵(フォームの隠し欄の名前 = URL の query の鍵・2026-12-24 発注者承認)。 */
export const LP_UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;
/** utm の値の長さの上限(受け口の readAdParams の AD_PARAM_MAX と同じ=文字数)。 */
export const LP_UTM_MAX = 200;

/**
 * 公開ページに置く固定文字列のスクリプト(外部由来の文字は埋め込まない)。
 *  1. 同じタブの中で最初に来た広告を残す(2026-12-24 発注者決定・1か月ほど「不明」の多さを見て決め直す)。
 *     タブの中にもう印を覚えていれば、それを使う(あとから別の広告の印つき URL を開いても上書きしない)。
 *     まだ何も覚えていないときだけ、URL の広告の印(規則どおりのクリックID か、空でない utm)を覚える。
 *     広告から来てページを移り、印の無い URL で申し込んでも、どこから来たかが残る。
 *  2. 申込フォーム(form[data-inquiry])の印の隠し欄を、使う印とそろえる: 欄が無ければ足し、
 *     サーバーが今の URL から書いた欄は、使う印の値に書き換える(使う印に無い鍵は空にする=最初の広告と混ぜない)。
 *  - sessionStorage が使えない(プライベートモード等)・古いブラウザは何もしない(URL にあればサーバーの隠し欄で届く)。
 *  - 覚えた値も同じ規則で読み直す(手で書き換えられても規則外は使わない。受け口でも同じ規則で確かめる)。
 *    クリックID=許可リスト / utm=制御文字を除いて前後の空白を取り、200字まで。
 *  - クッキー・長期保存(localStorage)はしない(タブを閉じると消える・発注者決定)。
 */
export const LP_CLICK_ID_KEEP_SCRIPT = [
  "(function(){try{",
  "var S=window.sessionStorage;if(!S||!window.URLSearchParams)return;",
  `var K=${JSON.stringify(LP_CLICK_ID_STORAGE_KEY)},N=${JSON.stringify(LP_CLICK_ID_KEYS)},U=${JSON.stringify(LP_UTM_KEYS)},R=${LP_CLICK_ID_RE.toString()},M=${LP_UTM_MAX};`,
  "function cid(v){if(typeof v!==\"string\")return\"\";v=v.trim();return R.test(v)?v:\"\"}",
  "function utm(v){if(typeof v!==\"string\")return\"\";v=v.replace(/[\\u0000-\\u001f\\u007f]/g,\"\").trim();return Array.from(v).slice(0,M).join(\"\")}",
  "var A=N.concat(U);function ok(k,v){return N.indexOf(k)>=0?cid(v):utm(v)}",
  "var q=new URLSearchParams(location.search),u={},hit=false,i,v;",
  "for(i=0;i<A.length;i++){v=ok(A[i],q.get(A[i]));if(v){u[A[i]]=v;hit=true}}",
  "var d={},kept=false;",
  "try{var o=JSON.parse(S.getItem(K)||\"{}\");",
  "if(o&&typeof o===\"object\"){for(i=0;i<A.length;i++){v=ok(A[i],o[A[i]]);if(v){d[A[i]]=v;kept=true}}}}catch(_){d={};kept=false}",
  "if(!kept){d={};if(hit){d=u;S.setItem(K,JSON.stringify(d))}}",
  "if(!kept&&!hit)return;",
  "var fs=document.querySelectorAll(\"form[data-inquiry]\");",
  "for(var j=0;j<fs.length;j++){for(i=0;i<A.length;i++){",
  "var e=fs[j].querySelector('input[name=\"'+A[i]+'\"]');",
  "if(e){e.value=d[A[i]]||\"\";continue}if(!d[A[i]])continue;",
  "var h=document.createElement(\"input\");h.type=\"hidden\";h.name=A[i];h.value=d[A[i]];fs[j].appendChild(h)}}",
  "}catch(_){}})();",
].join("");

/**
 * Google 広告用の CSV に出せるか(規則どおりの gclid があるか)。gbraid / wbraid は保存だけで CSV には出さない
 * (conversion-csv.ts と同じ条件・@codex #859 P2: 画面の「CSV に出ます」を Google の印の有無で決めると食い違う)。
 */
export function hasCsvEligibleGclid(row: { gclid?: string | null }): boolean {
  return normalizeLpClickId(row.gclid) !== null;
}

/** 申込の行から「どの広告のクリックIDがあるか」だけを返す(値は返さない・画面の札と CSV の対象の判定に使う)。 */
export type LpClickIdKind = "google" | "yahoo" | "chatgpt";
export function lpClickIdKinds(row: Partial<Record<LpClickIdKey, string | null>>): LpClickIdKind[] {
  const out: LpClickIdKind[] = [];
  if (GOOGLE_CLICK_ID_KEYS.some((k) => normalizeLpClickId(row[k]) !== null)) out.push("google");
  if (normalizeLpClickId(row.yclid) !== null) out.push("yahoo");
  if (normalizeLpClickId(row.oppref) !== null) out.push("chatgpt");
  return out;
}
