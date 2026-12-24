import { parseYmd } from "./dates";

/** 月ごとの資金繰りで表に出す月の数の上限(ひな形 2026-12-24 と同じ)。 */
export const CASH_FLOW_MAX_MONTHS = 24;
export const CASH_FLOW_OVERFLOW_NOTE = "事業期間が24か月を超えると、売却の入金と返済が表に出ません。";
export const CASH_FLOW_MISSING_NOTE = "決済日と売却予定日を入れると、月ごとの資金繰りが出ます。";
export const CASH_FLOW_SECTIONS_NOTE = "この物件の種別では、月ごとの資金繰りは出しません(仕入・販売・収支の欄を出す設定のときだけ出ます)。";
/** 月ごとの資金繰りを出すのに要るセクション(どれかを出さない種別では、資金繰りを出さない)。 */
export const CASH_FLOW_REQUIRED_SECTIONS = ["purchase", "sale", "profit"] as const;

export const CASH_FLOW_ROWS = [
  { key: "loan", label: "借入（入金）" },
  { key: "revenue", label: "売上（入金）" },
  { key: "acquisition", label: "取得の費用" },
  { key: "renovation", label: "改修の費用" },
  { key: "holding", label: "持っている間の費用" },
  { key: "sale", label: "販売の費用" },
  { key: "repayment", label: "借入の返済" },
] as const;
export type CashFlowRowKey = (typeof CASH_FLOW_ROWS)[number]["key"];

export interface CashFlowInput {
  /** 決済日(購入の月 = 1か月目)。YYYY-MM-DD。 */
  settlementDate: string | null;
  /** 売却予定日(この暦の月 = 最後の月)。YYYY-MM-DD。 */
  saleDate: string | null;
  /** 改修の期間(月)。空・0 は購入の月にまとめて入れる。 */
  renovationMonths: number | null;
  loan: number;
  revenue: number;
  /** 取得の費用(購入価格を含む)。 */
  acquisition: number;
  renovation: number;
  holding: number;
  sale: number;
}

export interface BusinessCashFlow {
  /** 事業期間の月数(暦の月・両端を含む)。表に出すのは最大 24 か月。 */
  monthCount: number;
  /** 表に出す月(1 から)と暦の年月("YYYY-MM")。 */
  months: { index: number; ym: string }[];
  /** 24 か月を超えて、最後の月(売却の入金・販売の費用・返済)が表に出ない。 */
  overflow: boolean;
  /** 改修の費用を入れる月(はじめ・おわり。両端を含む)。 */
  renovationRange: { start: number; end: number };
  /** 行ごとの、表に出す月の金額(入金は+、出金は-)。 */
  rows: Record<CashFlowRowKey, number[]>;
  /** その月の出入り・累計。 */
  net: number[];
  cumulative: number[];
}

/** -0 を 0 にそろえる(表・Excel の結果に -0 を出さない)。 */
const z = (n: number) => (n === 0 ? 0 : n);

/**
 * 金額 total を月 start〜end(両端を含む)に均等に割る。1か月分は円未満切り捨て、端数は最後の月に足す(行の合計 = total)。
 * Excel では ROUNDDOWN(total/月数,0) と「最後の月だけ total − ROUNDDOWN(total/月数,0)×月数 を足す」で同じ整数になる。
 */
export function spreadEven(total: number, start: number, end: number, month: number): number {
  if (month < start || month > end) return 0;
  const k = end - start + 1;
  const base = Math.trunc(total / k);
  return month === end ? total - base * (k - 1) : base;
}

/** 暦の月の数(両端を含む)。 */
export function calendarMonthsInclusive(from: string, to: string): number {
  const a = parseYmd(from);
  const b = parseYmd(to);
  return (b.y - a.y) * 12 + (b.m - a.m) + 1;
}

/**
 * 月ごとの資金繰り(ひな形「月ごとの資金繰り」と同じ行)。決済日か売却予定日が無い・売却予定日が決済日より前なら null。
 * - 借入は 1 か月目に入金、売上・販売の費用・借入の返済は最後の月(売却予定日の月)。
 * - 取得の費用(購入価格を含む)は 1 か月目。
 * - 改修の費用は 2 か月目から「改修の期間」の月数で割る。期間が空・0、または事業期間が 1 か月だけなら 1 か月目にまとめる。
 *   期間が事業期間の最後の月を超えるときは、最後の月までで割る(ひな形の数式では消えてしまう分を落とさない)。
 * - 持っている間の費用は 1 か月目〜最後の月で割る。
 * 割った端数は、割った最後の月に足す(行の合計 = 計画の合計)。24 か月を超えると、25 か月目より後は表に出ない。
 */
export function buildCashFlow(i: CashFlowInput): BusinessCashFlow | null {
  if (!i.settlementDate || !i.saleDate || i.saleDate < i.settlementDate) return null;
  const n = calendarMonthsInclusive(i.settlementDate, i.saleDate);
  const shown = Math.min(n, CASH_FLOW_MAX_MONTHS);
  const r = i.renovationMonths ?? 0;
  const renovationRange = r <= 0 || n === 1 ? { start: 1, end: 1 } : { start: 2, end: Math.min(1 + r, n) };
  const start = parseYmd(i.settlementDate);
  const months = Array.from({ length: shown }, (_, k) => {
    const t = start.y * 12 + (start.m - 1) + k;
    return { index: k + 1, ym: `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}` };
  });
  const at = (m: number, target: number, amount: number) => (m === target ? amount : 0);
  const rows = Object.fromEntries(CASH_FLOW_ROWS.map((row) => [row.key, [] as number[]])) as Record<CashFlowRowKey, number[]>;
  for (const { index: m } of months) {
    rows.loan.push(at(m, 1, i.loan));
    rows.revenue.push(at(m, n, i.revenue));
    rows.acquisition.push(z(-at(m, 1, i.acquisition)));
    rows.renovation.push(z(-spreadEven(i.renovation, renovationRange.start, renovationRange.end, m)));
    rows.holding.push(z(-spreadEven(i.holding, 1, n, m)));
    rows.sale.push(z(-at(m, n, i.sale)));
    rows.repayment.push(z(-at(m, n, i.loan)));
  }
  const net = months.map((_, k) => z(CASH_FLOW_ROWS.reduce((a, row) => a + rows[row.key][k], 0)));
  const cumulative: number[] = [];
  net.forEach((v, k) => cumulative.push(z((cumulative[k - 1] ?? 0) + v)));
  return { monthCount: n, months, overflow: n > CASH_FLOW_MAX_MONTHS, renovationRange, rows, net, cumulative };
}
