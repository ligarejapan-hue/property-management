import type { DealCalc } from "./calc/deal-calc";
import type { DealView } from "./view";

/**
 * 仲介手数料の受け取り(2026-12-15 発注者「契約時に受け取った仲介手数料があるかのスイッチ・総額から引いた額を決済時にもらう額に」)。
 * 当社の顧客=取引態様(売主側=売主・買主側=買主・両手=両方)。仲介でない取引・取引態様が空の取引は、どちらからも受け取らない。
 */
export type BrokerageSide = "seller" | "buyer";

/** この取引で仲介手数料を受け取る相手か(当社の顧客か)。 */
export function receivesBrokerageFrom(d: Pick<DealView, "businessType" | "tradeSide">, side: BrokerageSide): boolean {
  return d.businessType === "brokerage" && (d.tradeSide === side || d.tradeSide === "both");
}

/** 契約時に受け取った額(無=null)。受け取る相手でなければ null(取引態様を変えたあとに残った値は使わない)。 */
export function brokeragePaidOf(d: Pick<DealView, "businessType" | "tradeSide" | "costs">, side: BrokerageSide): number | null {
  if (!receivesBrokerageFrom(d, side)) return null;
  const v = d.costs.brokeragePaid?.[side];
  return v === undefined || v === null ? null : v;
}

export interface BrokerageDue {
  /** 税込の総額(売買価格が無いなど、まだ出ないときは null)。 */
  total: number | null;
  /** 契約時に受け取った額(無=null)。 */
  paid: number | null;
  /** 決済時にもらう額=総額−受け取った額(0 未満にはしない)。総額が出ないときは null。 */
  due: number | null;
}

/** 受け取る相手でなければ null。 */
export function brokerageDueOf(d: DealView, calc: DealCalc | null, side: BrokerageSide): BrokerageDue | null {
  if (!receivesBrokerageFrom(d, side)) return null;
  const total = calc?.brokerage?.incl ?? null;
  const paid = brokeragePaidOf(d, side);
  return { total, paid, due: total === null ? null : Math.max(0, total - (paid ?? 0)) };
}

/** 当事者の欄の札: 当社の顧客(ours)/他社の顧客(theirs)/出さない(null)。仲介で取引態様が入っている売主・買主だけ。 */
export function customerBadgeOf(d: Pick<DealView, "businessType" | "tradeSide">, role: string): "ours" | "theirs" | null {
  if (d.businessType !== "brokerage" || !d.tradeSide || (role !== "seller" && role !== "buyer")) return null;
  return receivesBrokerageFrom(d, role) ? "ours" : "theirs";
}

/**
 * 契約時に受け取った額が仲介手数料(税込)より多い相手(最初の1つ)。保存した後の値で計算した calc と比べる(@codex P2:
 * 画面は保存前の売買価格・特例で手数料の表を引けないため、保存の道で止める)。総額が出ない取引は比べない。
 */
export function brokeragePaidOverOf(d: DealView, calc: DealCalc): { side: BrokerageSide; paid: number; total: number } | null {
  for (const side of ["seller", "buyer"] as const) {
    const paid = brokeragePaidOf(d, side);
    const total = calc.brokerage?.incl ?? null;
    if (paid !== null && total !== null && paid > total) return { side, paid, total };
  }
  return null;
}
