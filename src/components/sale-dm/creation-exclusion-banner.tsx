import { creationExclusionLines, type CampaignCreationExclusions } from "@/lib/sale-dm-letter/creation-notice";

/**
 * 発送を作ったときに自動で外した宛先・「送付不可」にした物件の知らせ(作成のときと同じ文・2026-12-09 発注者)。
 * 作成の知らせは小窓のあとすぐこの画面へ移るため、読めなかったときのためにここにも残す。除外が無ければ出さない。
 */
export function CreationExclusionBanner({ exclusions }: { exclusions: CampaignCreationExclusions | null | undefined }) {
  const lines = creationExclusionLines(exclusions);
  if (lines.length === 0) return null;
  return (
    <div
      className="space-y-0.5 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200"
      data-creation-exclusions
    >
      <p className="font-medium">この発送を作ったときのお知らせ</p>
      {lines.map((l) => <p key={l}>{l}</p>)}
    </div>
  );
}
