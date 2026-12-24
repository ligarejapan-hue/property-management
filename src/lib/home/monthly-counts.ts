/**
 * 画面の動きの改善 P7(M34・M59): ホームの「月ごとの件数」の札で使う、数え方の決まり(純関数)。
 *
 * - 月の区切りは日本時間(JST)の1日 0:00。今月は今日までの分(先の日付の行は無い前提で、来月1日までで数える)。
 * - 返すのは件数だけ(誰の申込か・中身は返さない)。
 */

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 札に出す月の数(今月を含む)。 */
export const HOME_MONTHLY_MONTHS = 6;

export interface MonthBucket {
  /** "2026-12" の形(日本時間の年月)。 */
  month: string;
  /** この月の初め(JST 1日 0:00)を UTC の Date で。 */
  from: Date;
  /** 次の月の初め。 */
  to: Date;
}

export interface MonthCount {
  month: string;
  count: number;
}

function jstMonthStart(year: number, monthIndex: number): Date {
  // Date.UTC は月のはみ出し(-1 や 12)を前後の年へ繰り越す。
  return new Date(Date.UTC(year, monthIndex, 1) - JST_OFFSET_MS);
}

/** 今月を最後にした n か月分の区切り(古い順)。 */
export function jstMonthBuckets(now: Date, n: number = HOME_MONTHLY_MONTHS): MonthBucket[] {
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  const y = jst.getUTCFullYear();
  const m = jst.getUTCMonth();
  const out: MonthBucket[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const from = jstMonthStart(y, m - i);
    const to = jstMonthStart(y, m - i + 1);
    const label = new Date(from.getTime() + JST_OFFSET_MS);
    out.push({
      month: `${label.getUTCFullYear()}-${String(label.getUTCMonth() + 1).padStart(2, "0")}`,
      from,
      to,
    });
  }
  return out;
}

/** "2026-12" → "12月"。形が違えばそのまま返す。 */
export function monthLabel(month: string): string {
  const mm = /^\d{4}-(\d{2})$/.exec(month);
  return mm ? `${Number(mm[1])}月` : month;
}

export interface MonthlySummary {
  current: number;
  previous: number;
  /** 今月 − 先月。 */
  delta: number;
  direction: "up" | "down" | "same";
  /** 棒の高さの基準(いちばん多い月。0件だけなら 0)。 */
  max: number;
}

/** 今月(最後)と先月(最後から2つめ)の比べ。月が2つ未満なら先月は 0 とみなす。 */
export function summarizeMonthly(months: MonthCount[]): MonthlySummary {
  const current = months.at(-1)?.count ?? 0;
  const previous = months.length >= 2 ? (months.at(-2)?.count ?? 0) : 0;
  const delta = current - previous;
  return {
    current,
    previous,
    delta,
    direction: delta > 0 ? "up" : delta < 0 ? "down" : "same",
    max: months.reduce((s, x) => Math.max(s, x.count), 0),
  };
}

/** 窓口の返事が決まった形か(壊れた返事なら札を出さない)。 */
export function parseMonthlyCounts(body: unknown): MonthCount[] | null {
  if (!body || typeof body !== "object") return null;
  const months = (body as { months?: unknown }).months;
  if (!Array.isArray(months) || months.length === 0) return null;
  const out: MonthCount[] = [];
  for (const x of months) {
    if (!x || typeof x !== "object") return null;
    const { month, count } = x as { month?: unknown; count?: unknown };
    if (typeof month !== "string" || typeof count !== "number" || !Number.isFinite(count) || count < 0) return null;
    out.push({ month, count: Math.round(count) });
  }
  return out;
}
