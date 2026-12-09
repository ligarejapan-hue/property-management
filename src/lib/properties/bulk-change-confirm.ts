import { CASE_STATUS_LABELS, DM_STATUS_LABELS } from "@/lib/property-types";

/**
 * 物件一覧の「まとめて変更」(担当者・案件ステータス・DM判断)で、変える前に出す確認の文(2026-12-09 発注者)。
 * 前はプルダウンで選んだ瞬間に変わり、選び間違えても気づけなかった。件数と変更後の値を出す。
 */
export type BulkChange =
  | { caseStatus: string }
  | { dmStatus: string }
  | { assignedTo: string | null };

export function bulkChangeConfirm(
  change: BulkChange,
  count: number,
  users: readonly { id: string; name: string }[],
): { title: string; message: string } {
  if ("assignedTo" in change) {
    const name = change.assignedTo === null
      ? "担当者なし"
      : users.find((u) => u.id === change.assignedTo)?.name ?? "選んだ担当者";
    return { title: "担当者をまとめて変更", message: `選んだ ${count} 件の担当者を「${name}」に変えます。` };
  }
  if ("caseStatus" in change) {
    const label = CASE_STATUS_LABELS[change.caseStatus] ?? change.caseStatus;
    return {
      title: "案件ステータスをまとめて変更",
      message: `選んだ ${count} 件の案件ステータスを「${label}」に変えます。取引がある物件は、取引の状態も変わります。`,
    };
  }
  const label = DM_STATUS_LABELS[change.dmStatus] ?? change.dmStatus;
  return { title: "DM判断をまとめて変更", message: `選んだ ${count} 件のDM判断を「${label}」に変えます。` };
}
