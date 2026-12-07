/**
 * 媒介契約書を出すときに一緒に出す「媒介契約の前の説明書」(2026-12-07 発注者)。
 * 依頼の内容が売却なら売却用・購入なら購入用を初めから選ぶ。交換は手放す面と得る面の両方があるので両方を選ぶ(外せる)。
 * その取引で出せない説明書(売主側だけの取引の購入用など)は選べない=available で絞る。
 */
export const MEDIATION_GUIDE_KEYS = ["sale_guide", "purchase_guide"] as const;
export type MediationGuideKey = (typeof MEDIATION_GUIDE_KEYS)[number];

export function defaultMediationGuides(requestKind: unknown, available: readonly string[]): MediationGuideKey[] {
  const want: MediationGuideKey[] = requestKind === "sale" ? ["sale_guide"]
    : requestKind === "purchase" ? ["purchase_guide"]
      : requestKind === "exchange" ? ["sale_guide", "purchase_guide"]
        : [];
  return want.filter((k) => available.includes(k));
}
