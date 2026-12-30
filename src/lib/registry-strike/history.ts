/**
 * 「登記の現況」のうち、抹消済みの事項（過去の名義人・消えた登記）を画面へ出すときの名前の扱い。
 *
 * ⚠ 過去の名義人の氏名・権利者の名前・登記の目的に入る名前は個人情報。
 *   **謄本を見る権限と所有者を見る権限の両方がある人にだけ**返す（判定は API 側。画面で隠すだけにしない）。
 *   名前を出せない人には、件数と、名前を伏せた目的だけを返す。
 */
import type { RegistryRightsSummary } from "./analyze";

/**
 * 登記の目的には名前が入りうる（「〇〇持分全部移転」「〇〇持分差押」など）。
 * 最後の「持分」より前を丸ごと伏せる（中黒・読点・空白を含む名前も残さない）。
 */
export const maskPurpose = (p: string) => p.replace(/^[\s\S]+持分/, "(名義人)持分");

/** 30ページを超えた謄本・読み取りの失敗で、登記の現況を判定しなかった理由。 */
export type RegistryRightsNotJudged = "page_limit" | "failed";

export const REGISTRY_PAGE_LIMIT_NOTE =
  "30ページを超える謄本のため、下線（抹消事項）の判定はしていません。謄本を見て確かめてください。";

/**
 * 抹消済みの事項から名前を外す（件数は残す）。今の所有者・残っている権利など、ほかの項目は変えない。
 * 元の値は書き換えない。
 */
export function hideHistoryNames(r: RegistryRightsSummary): RegistryRightsSummary {
  return {
    ...r,
    formerOwners: [],
    formerOwnerCount: r.formerOwnerCount,
    cancelledEntries: r.cancelledEntries.map((e) => ({ ...e, purpose: maskPurpose(e.purpose), holder: null })),
    namesHidden: true,
  };
}
