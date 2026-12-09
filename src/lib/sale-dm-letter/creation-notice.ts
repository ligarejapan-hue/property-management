import { saleDmPartialNoticeLines } from "./list-ui";

/**
 * 売却DMの発送を作ったときの「自動で外した・送付不可にした」知らせを、発送の画面でも読めるようにする(2026-12-09 発注者)。
 * 作成の知らせは小窓のあとすぐ発送の画面へ移るため、読む前に消えることがあった。
 * 件数は作成時に発送の記録(filterSnapshot の __result・件数だけ・氏名や住所は入らない)へ保存してあるので、そこから出す。
 * ⚠「生成に失敗」「本文が空」などは作業画面で直されると古くなるので、ここには出さない(作ったときに決まる除外の件数だけ)。
 */
export const CAMPAIGN_RESULT_META_KEY = "__result";

const EXCLUSION_KEYS = [
  "skippedByUnlink", "excludedTerminal", "excludedAgentName", "excludedPublicName", "excludedGaijiName",
  "excludedSecondLetter", "demotedSecondLetter",
] as const;
export type CampaignCreationExclusions = Partial<Record<(typeof EXCLUSION_KEYS)[number], number>>;

/** 発送の記録の filterSnapshot から、除外の件数(1以上の整数)だけを取り出す。1つも無ければ null。 */
export function pickCreationExclusions(filterSnapshot: unknown): CampaignCreationExclusions | null {
  if (!filterSnapshot || typeof filterSnapshot !== "object" || Array.isArray(filterSnapshot)) return null;
  const meta = (filterSnapshot as Record<string, unknown>)[CAMPAIGN_RESULT_META_KEY];
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const out: CampaignCreationExclusions = {};
  for (const k of EXCLUSION_KEYS) {
    const v = (meta as Record<string, unknown>)[k];
    if (typeof v === "number" && Number.isInteger(v) && v > 0) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** 発送の画面の上に出す行(作成の知らせと同じ文)。無ければ空。 */
export function creationExclusionLines(x: CampaignCreationExclusions | null | undefined): string[] {
  return x ? saleDmPartialNoticeLines(x) : [];
}
