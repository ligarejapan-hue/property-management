import type { Lease } from "../schemas";
import type { SettlementResult } from "./settlement";

export interface SettlementRoom {
  /** 部屋(空なら「○件目」= OC のほかの書類と同じ呼び方)。 */
  room: string;
  /** 月額(賃料・共益費・駐車場代・その他)。 */
  monthly: number;
  /** 精算書の「賃料・共益費・駐車場代等」の金額のうち、この部屋の分。合計を手で直しているとき・賃料の精算が無いときは null(分けて見せない)。 */
  share: number | null;
  /** 預り敷金。 */
  deposit: number;
}

/**
 * 精算書の賃料と敷金の、部屋ごとの内訳(OC だけ・2026-12-27)。月額も敷金も 0 の部屋は出さない。1つも無ければ空。
 * 部屋の分 = 精算書の賃料の合計 × 部屋の月額 ÷ 月額の合計(円未満切り捨て)。端数は最後の部屋に足す
 * (部屋ごとに丸めると精算書の合計と合わなくなるため、合計を先に決めて分ける)。
 */
export function settlementRooms(leases: readonly Lease[], settlement: Pick<SettlementResult, "rows">): SettlementRoom[] {
  const rooms = leases
    .map((l, i) => ({ room: l.room ?? `${i + 1}件目`, monthly: l.rent + l.commonFee + l.parking + l.other, deposit: l.deposit }))
    .filter((r) => r.monthly > 0 || r.deposit > 0);
  const rent = settlement.rows.find((r) => r.key === "rent");
  const monthlyTotal = rooms.reduce((a, r) => a + r.monthly, 0);
  if (!rent || rent.overridden || monthlyTotal <= 0) return rooms.map((r) => ({ ...r, share: null }));
  const total = rent.sellerToBuyer;
  // 掛け算が大きくなっても 1 円もずれないよう、整数(BigInt)で割る。
  const shares = rooms.map((r) => Number((BigInt(total) * BigInt(r.monthly)) / BigInt(monthlyTotal)));
  const last = rooms.reduce((a, r, i) => (r.monthly > 0 ? i : a), 0);
  shares[last] += total - shares.reduce((a, b) => a + b, 0);
  return rooms.map((r, i) => ({ ...r, share: shares[i] }));
}
