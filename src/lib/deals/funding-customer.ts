import type { FundingInputs } from "./funding-schema";

type Mode = FundingInputs["mode"];
interface PartyLike { role: string; name: string | null; isSelf: boolean }

/** お客様名の欄の長さの上限(funding-schema の customerName と同じ)。 */
const MAX_NAME = 100;

/** 取引の当事者から、書類のお客様名を作る(購入 = 買主・売却 = 売主。自社は入れない)。いない・長すぎるときは null。 */
export function customerNameOf(parties: readonly PartyLike[], mode: Mode): string | null {
  const role = mode === "purchase" ? "buyer" : "seller";
  const name = parties
    .filter((p) => p.role === role && !p.isSelf)
    .map((p) => (p.name ?? "").trim())
    .filter(Boolean)
    .join("・");
  return name && name.length <= MAX_NAME ? name : null;
}

/**
 * 購入・売却を切り替えたときのお客様名。空か、切り替える前の当事者の名前のままなら、切り替えた先の当事者の名前にする
 * (買主の名前のまま売却の書類を出さない)。手で打った名前は変えない。
 * 先の当事者がいない(自社が買主のときの購入など)ときは、前の当事者の名前を残さず空にする
 * (売主の名前で購入の書類が出た・2027-01-02 実機確認)。
 */
export function customerNameAfterSwitch(current: string, parties: readonly PartyLike[], from: Mode, to: Mode): string {
  const typed = current.trim();
  if (typed !== "" && typed !== customerNameOf(parties, from)) return current;
  return customerNameOf(parties, to) ?? "";
}
