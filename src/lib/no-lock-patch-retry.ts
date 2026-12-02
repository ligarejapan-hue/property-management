/**
 * 物件の詳細画面で、その場で保存する欄(案件ステータス・導入ルート・一括査定の会社・除外申請・DMの種類)が
 * 版の行き違い(VERSION_CONFLICT)で断られたときに、もう1回だけ送り直してよいかを決める(2026-12-01 発注者)。
 *
 * 作った直後の物件では、調査情報の自動取得が用途地域などの空欄を埋めて版を1つ進める。開いたままの画面の版は古くなり、
 * 何も重なっていなくても「他のユーザーが先に更新しています」で保存できなかった。
 * - 送った欄(と、その保存で一緒に変わる欄)が、画面で見ていた値と最新の値で同じ → ほかで変わったのは別の欄 → 新しい版で送り直す。
 * - 同じ欄がほかで変わっていた → 送り直さない(人が選んだ値で、ほかの人の値を黙って上書きしない)。
 */

/** 保存すると一緒に変わる欄(サーバーの決まり)。ここがほかで変わっていたら送り直さない。 */
const RELATED_KEYS: Record<string, readonly string[]> = {
  // 一括査定以外に変えると一括査定の会社が空になる。
  introductionRoute: ["bulkAssessmentSite"],
  // 会社は導入ルートが一括査定のときだけ入れられる。
  bulkAssessmentSite: ["introductionRoute"],
  // 除外申請の状態を変えると案件ステータスも変わる(caseStatusForLeadExclusionChange)。
  leadExclusionStatus: ["caseStatus", "leadExclusionRequestedAt", "leadExclusionDecidedAt"],
  leadExclusionRequestedAt: ["leadExclusionStatus"],
  leadExclusionDecidedAt: ["leadExclusionStatus"],
};

/** 知らせに出す欄の名前。 */
const FIELD_LABELS: Record<string, string> = {
  caseStatus: "案件ステータス",
  introductionRoute: "導入ルート",
  bulkAssessmentSite: "一括査定の会社",
  dmScenarioId: "DMの種類",
  leadExclusionStatus: "除外申請",
  leadExclusionRequestedAt: "除外申請",
  leadExclusionDecidedAt: "除外申請",
};

export type NoLockRetryDecision =
  | { retry: true; version: number }
  | { retry: false; changedLabels: string[] };

const norm = (v: unknown): unknown => (v === undefined ? null : v);

/** 比べる欄(送った欄+一緒に変わる欄)。 */
export function noLockWatchedKeys(patch: Record<string, unknown>): string[] {
  const keys = new Set<string>();
  for (const k of Object.keys(patch)) {
    keys.add(k);
    for (const r of RELATED_KEYS[k] ?? []) keys.add(r);
  }
  return [...keys];
}

/**
 * @param shown 画面が持っていた物件(送る前に見ていた値)
 * @param latest 断られたあとに読み直した最新の物件
 */
export function decideNoLockRetry(
  patch: Record<string, unknown>,
  shown: Record<string, unknown>,
  latest: Record<string, unknown>,
): NoLockRetryDecision {
  const changed = noLockWatchedKeys(patch).filter(
    (k) => JSON.stringify(norm(shown[k])) !== JSON.stringify(norm(latest[k])),
  );
  if (changed.length === 0 && typeof latest.version === "number") {
    return { retry: true, version: latest.version };
  }
  const labels = [...new Set(changed.map((k) => FIELD_LABELS[k] ?? k))];
  return { retry: false, changedLabels: labels };
}

/** 同じ欄がほかで変わっていて送らなかったときの知らせ。 */
export function noLockChangedMessage(changedLabels: readonly string[], chosenLabel?: string | null): string {
  const names = changedLabels.length > 0 ? changedLabels.map((l) => `「${l}」`).join("・") : "この物件";
  const chosen = chosenLabel ? `（選んだ値：${chosenLabel}）` : "";
  return `ほかで${names}が変わったため、保存していません${chosen}。画面を最新にしました。もう一度選んでください。`;
}
