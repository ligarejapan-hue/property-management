import type { Lease } from "../schemas";

/** 月額の合計(賃料・共益費・駐車場代・その他)。 */
export const leaseMonthly = (l: Lease) => l.rent + l.commonFee + l.parking + l.other;

/**
 * レントロールの集計(2026-12-27)。賃借人のいる部屋=入居中。
 * - 現況の年収 = 入居中の部屋の月額×12(空室に入れた金額は数えない)
 * - 満室時の年収 = 入居中の部屋の月額 + 空室の見込みの月額(想定賃料。空なら入っている月額)の×12
 * - 見込みの月額が分からない空室は満室時に数えず、部屋の数を noEstimate で返す(書類に注意を出す)
 */
export function rentRollTotals(leases: readonly Lease[]) {
  const occupied = leases.filter((l) => l.tenant);
  const vacant = leases.filter((l) => !l.tenant);
  const current = occupied.reduce((a, l) => a + leaseMonthly(l), 0);
  const expected = vacant.map(vacantMonthly);
  const full = current + expected.reduce<number>((a, v) => a + (v ?? 0), 0);
  return {
    rooms: leases.length, occupied: occupied.length,
    currentMonthly: current, currentAnnual: current * 12, fullMonthly: full, fullAnnual: full * 12,
    /** 入居率(1/100 % の整数・切り捨て)。部屋が無ければ null。 */
    occupancyBp: leases.length ? Math.trunc((occupied.length * 10000) / leases.length) : null,
    noEstimate: expected.filter((v) => v === null).length,
  };
}

/** 空室の見込みの月額。想定賃料 → 入っている月額 → どちらも無ければ null。 */
export function vacantMonthly(l: Lease): number | null {
  return l.assumedRent ?? (leaseMonthly(l) > 0 ? leaseMonthly(l) : null);
}
