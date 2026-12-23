/**
 * LP の「今の相場の動き」の欄(2026-12-24 発注者: LP を最新のデータ・市況に書き換え)。
 *
 * - 数字・時点・出典はこのファイルの LP_MARKET だけに置く。全ての LP(renderLpPage と見た目ごとのページ)がここから読む。
 * - 数字は東日本レインズ「月例速報 Market Watch サマリーレポート 2026年11月度」(2026-12-10 公表)の P2・P3 と
 *   照合済み(2026-12-24)。日本銀行の政策金利は 2026-12-18 の決定会合の結果。
 * - 公表から4か月を過ぎたら欄を出さない(古い数字を出し続けないため)。更新するときは LP_MARKET を書き換える。
 * - 急がせる言い回し(「今のうちに」など)・将来の価格の予想は書かない。
 * - 一棟アパート・一棟マンションのページでは、区分の中古マンションの単価を当てはめないよう単価の表を出さない。
 */
import { escapeHtml } from "./templates/index";
import { jaChunks } from "./ja-line-break";

export interface LpMarketRow { area: string; label: string; value: string; change: string }

export const LP_MARKET = {
  /** データの月(表示用)。 */
  dataMonth: "2026年11月",
  /** 公表日(この日から4か月で欄を隠す)。 */
  publishedOn: "2026-12-10",
  rows: [
    { area: "首都圏", label: "中古マンションの成約㎡単価", value: "75.08万円", change: "前年同月比 -8.7%" },
    { area: "東京都区部", label: "中古マンションの成約㎡単価", value: "121.61万円", change: "前年同月比 -7.1%" },
    { area: "首都圏", label: "中古マンションの成約件数", value: "3,386件", change: "前年同月比 -23.7%" },
    { area: "首都圏", label: "中古マンションの在庫件数", value: "56,074件", change: "前年同月比 +29.9%" },
  ] as LpMarketRow[],
  rate: "日本銀行は2026年12月18日に、政策金利を1.5%程度に引き上げました。",
  ittouLead: "首都圏では、売りに出ている中古マンションが前年より約3割増えています(2026年11月)。",
  lead: "首都圏の中古マンションは、売りに出ている物件が増え、成約の単価は7か月続けて前年を下回っています。",
  stance: "売りに出ている物件が増え、買い手は比べて選べる状況になっています。当社は、相場より高い金額ではなく、近くで実際に売れた事例をもとに「いくらなら買い手がつくか」をお伝えします。",
  source: "出典:東日本不動産流通機構「月例速報 Market Watch 2026年11月度」、日本銀行。数字は平均値で、物件ごとの価格とは異なります。2026年12月時点",
} as const;

/** 公表から何か月で隠すか。 */
export const LP_MARKET_SHOW_MONTHS = 4;

/** 欄を出してよいか(公表日 + 4か月の前日まで)。 */
export function lpMarketVisible(now: Date = new Date()): boolean {
  const [y, m, d] = LP_MARKET.publishedOn.split("-").map(Number);
  const until = new Date(Date.UTC(y, m - 1 + LP_MARKET_SHOW_MONTHS, d));
  return now.getTime() < until.getTime();
}

export type LpMarketKind = "default" | "ittou";

function rowsHtml(): string {
  return `<dl class="mkt">` + LP_MARKET.rows.map((r) =>
    `<div class="mkt-row"><dt>${escapeHtml(r.area)}<span>${escapeHtml(r.label)}</span></dt><dd><b>${escapeHtml(r.value)}</b><span>${escapeHtml(r.change)}</span></dd></div>`,
  ).join("") + `</dl>`;
}

/**
 * 段落の HTML。最後の文節(ja-line-break の切れ目)だけは途中で折らない(.mkt-tail=white-space:nowrap)。
 * スマホ幅で「た。」のように文末の1文字だけが次の行に落ちるのを防ぐ(2026-12-24 375px で一棟の版の1段落目に出た)。
 */
function paraHtml(text: string): string {
  const chunks = jaChunks(text);
  const tail = chunks.pop() ?? "";
  return chunks.map(escapeHtml).join("") + (tail ? `<span class="mkt-tail">${escapeHtml(tail)}</span>` : "");
}

/** 欄の中身(見出しを除く)。 */
function bodyHtml(kind: LpMarketKind, pCls: string, noteCls: string): string {
  const lead = kind === "ittou" ? LP_MARKET.ittouLead : LP_MARKET.lead;
  return `<p class="${pCls}">${paraHtml(lead + LP_MARKET.rate)}</p>` +
    (kind === "ittou" ? "" : rowsHtml()) +
    `<p class="${pCls}">${paraHtml(LP_MARKET.stance)}</p>` +
    `<p class="${noteCls}">${paraHtml(LP_MARKET.source)}</p>`;
}

/** 今までの見た目(renderLpPage)用。 */
export const LP_MARKET_CSS = [
  ".mkt{margin:14px 0;display:grid;gap:8px}",
  ".mkt-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;padding:10px 14px;background:#fffdf8;border:1px solid #ddd3bf;border-radius:12px}",
  ".mkt dt{font-weight:700;color:#0a5246}",
  ".mkt dt span{display:block;font-weight:400;font-size:13px;color:#5d594f}",
  ".mkt dd{margin:0;text-align:right}",
  ".mkt dd b{display:block;font-size:18px;font-variant-numeric:tabular-nums}",
  ".mkt dd span{font-size:13px;color:#5d594f}",
  ".mkt-tail{white-space:nowrap}",
].join("\n");

export function lpMarketSectionHtml(kind: LpMarketKind, now: Date = new Date()): string {
  if (!lpMarketVisible(now)) return "";
  return `<section class="market"><h2>今の相場の動き</h2>${bodyHtml(kind, "", "small-note")}</section>`;
}

/** 見た目ごとのページ(lp-design-pages.ts)用。色は見た目の変数に合わせる。 */
export const LP_MARKET_DESIGN_CSS = [
  ".mkt{margin:26px 0 0;display:grid;gap:10px}",
  ".mkt-row{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;padding:14px 16px;border:1px solid currentColor;border-color:color-mix(in srgb,currentColor 22%,transparent);border-radius:10px}",
  ".mkt dt{font-weight:700}",
  ".mkt dt span{display:block;font-weight:400;font-size:13px;opacity:.75}",
  ".mkt dd{margin:0;text-align:right}",
  ".mkt dd b{display:block;font-size:19px;font-variant-numeric:tabular-nums}",
  ".mkt dd span{font-size:13px;opacity:.75}",
  ".mktnote{text-align:left}",
  ".mkt-tail{white-space:nowrap}",
].join("\n");

export function lpMarketDesignSectionHtml(kind: LpMarketKind, h2: (parts: string[]) => string, now: Date = new Date()): string {
  if (!lpMarketVisible(now)) return "";
  return `<section class="sec light market"><div class="wrap"><div data-rv><div class="rule"></div>` + h2(["今の相場の動き"]) + `</div>` +
    bodyHtml(kind, "lede", "note mktnote") + `</div></section>`;
}
