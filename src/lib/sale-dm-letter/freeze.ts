/**
 * 型（variant）の凍結（設計 2026-08-08-sale-dm-external-paste-design.md §2.4）。
 *
 * 送付実績のある型の文面を後から差し替えると、同じ型の中に旧文面と新文面が混ざり、
 * **A/B比較が壊れ、送付済み文面の出所も失われる**。1件でも確定/送付済みができたら
 * その型の prompt_text / body_template は変更禁止にする（文面を変えたいときは新しい型）。
 *
 * ⚠判定は**二重**（@codex R13→R22）:
 *   ①列 `template_frozen_at` が立っている（永続の根拠。割当で確定 draft が型から
 *     離れても残る）
 *   ②配下に confirmed/sent の draft がある（即効の根拠。列がまだ立っていない窓＝
 *     照合スクリプト完了前を塞ぐ）
 * 互いの穴を補完するので、**どちらか一方だけにしない**。
 *
 * DB を触らない純関数のみ。クエリとロックは呼び出し側 route の責務。
 */

/** 確定/送付済みとみなす draft の状態（＝文面を凍結すべき証拠）。 */
export const SETTLED_DRAFT_STATUSES = ["confirmed", "sent"] as const;

export interface VariantFreezeState {
  /** 凍結印（null=未設定）。一度立てたら解除しない。 */
  templateFrozenAt: Date | null;
  /** 配下の confirmed/sent な draft 件数。 */
  settledCount: number;
}

export function isVariantFrozen(state: VariantFreezeState): boolean {
  return state.templateFrozenAt != null || state.settledCount > 0;
}

/**
 * 凍結の理由(利用者に出す文を選ぶためだけに使う・止めるかどうかは isVariantFrozen で決める)。
 *   "settled" = 確定・送付済みの宛先が今ある
 *   "marked"  = 宛先は無いが、一度確定した印(template_frozen_at)だけで止まっている
 *               (確定を全部取り消した・割当で確定が型から離れた、など)
 * 両方当てはまるときは "settled"(今ある宛先のほうが分かりやすい)。止まらないときは null。
 * 2026-12-14 発注者: 宛先0通なのに「確定・送付済みの宛先があるため」と出ていた。
 */
export type VariantFrozenReason = "settled" | "marked";

export function variantFrozenReason(state: VariantFreezeState): VariantFrozenReason | null {
  if (state.settledCount > 0) return "settled";
  if (state.templateFrozenAt != null) return "marked";
  return null;
}

/**
 * 確定済みの宛先(送付済みは無い)があるLP型で、文体の設定(トーン・長さ・訴求・押しの強さ)を変えられない理由。
 * サーバー(lp-variants/[lpId] の PATCH)は送付済みの判定を先にするので、この文が出るときは送付済みが無い=ラベルは変えられる。
 */
export const LP_VARIANT_OPTIONS_LOCKED_MESSAGE =
  "確定済みの宛先があるLP型は、文体の設定(トーン・長さ・訴求・押しの強さ)を変えられません。ラベルは変えられます。文面を変えるときは新しいLP型を追加してください";

/** 上と同じ場面で、宛先は無く一度確定した印だけで止まるとき(variantFrozenReason が "marked")。 */
export const LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE =
  "一度確定したLP型は、文体の設定(トーン・長さ・訴求・押しの強さ)を変えられません。ラベルは変えられます。文面を変えるときは新しいLP型を追加してください";

/** 文体の設定を変えられない理由の文を、凍結の理由で選ぶ(画面とサーバーで同じ文)。 */
export function lpVariantOptionsLockedMessage(reason: VariantFrozenReason): string {
  return reason === "marked" ? LP_VARIANT_OPTIONS_LOCKED_MARKED_MESSAGE : LP_VARIANT_OPTIONS_LOCKED_MESSAGE;
}

/**
 * 送付済みの宛先があるLP型は、ラベルも含めて変えられない理由(ラベルは A/B の集計と送付の記録に載るため)。
 * 画面とサーバーで同じ文を使う(2026-12-12 @codex: 送付済みにも「ラベルは変えられます」と出ていた)。
 */
export const LP_VARIANT_SENT_LOCKED_MESSAGE =
  "送付済みの宛先があるLP型は、ラベルも含めて変えられません(A/B の集計と送付の記録をそろえるため)。文面を変えるときは新しいLP型を追加してください";

/**
 * 画面用: LP型の編集を保存しようとしたときに止める理由(止めないときは null)。
 * サーバー(lp-variants/[lpId] の PATCH)と同じ順で判定する:
 *   ①送付済みの宛先がある → ラベルだけの変更でも止める(LP_VARIANT_SENT_LOCKED_MESSAGE)
 *   ②文体の設定を変える かつ 凍結印があるか確定・送付済みの宛先がある → 止める(LP_VARIANT_OPTIONS_LOCKED_MESSAGE)
 * 確認文(「保存済みの文章は消えます。続けますか？」)より先に出す(続けてもサーバーが止めるため・2026-12-12 実機確認)。
 */
export function lpVariantEditLockedReason(input: {
  templateFrozenAt: string | Date | null;
  recipientStatuses: readonly string[];
  optionChanged: boolean;
}): string | null {
  if (input.recipientStatuses.includes("sent")) return LP_VARIANT_SENT_LOCKED_MESSAGE;
  if (!input.optionChanged) return null;
  const settledCount = input.recipientStatuses.filter((s) =>
    (SETTLED_DRAFT_STATUSES as readonly string[]).includes(s),
  ).length;
  const reason = variantFrozenReason({
    templateFrozenAt: input.templateFrozenAt == null ? null : new Date(input.templateFrozenAt),
    settledCount,
  });
  return reason ? lpVariantOptionsLockedMessage(reason) : null;
}

/**
 * 凍結印を立てる（未設定のときだけ・一度立てたら解除しない）。
 *
 * ⚠**確定を作る／別の型へ動かす／確定を戻す**、そのどれもが「凍結の証拠」を
 * 消し得るので、実行の**前に**呼ぶ（設計 §2.4 @codex R24→R31→R35）。
 * 呼び出し側は variant 行をロック済みであること。
 */
export async function markVariantsFrozen(
  tx: {
    dmVariant: {
      updateMany: (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => Promise<{ count: number }>;
    };
  },
  variantIds: string[],
  at: Date = new Date(),
): Promise<number> {
  const ids = [...new Set(variantIds)].sort();
  if (ids.length === 0) return 0;
  const r = await tx.dmVariant.updateMany({
    where: { id: { in: ids }, templateFrozenAt: null },
    data: { templateFrozenAt: at },
  });
  return r.count;
}

/** LP型の凍結印(DM型の markVariantsFrozen と同じ規則)。呼び出し側は dm_lp_variants 行をロック済みであること。 */
export async function markLpVariantsFrozen(
  tx: {
    dmLpVariant: {
      updateMany: (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => Promise<{ count: number }>;
    };
  },
  lpVariantIds: Array<string | null | undefined>,
  at: Date = new Date(),
): Promise<number> {
  const ids = [...new Set(lpVariantIds.filter((x): x is string => typeof x === "string" && x.length > 0))].sort();
  if (ids.length === 0) return 0;
  const r = await tx.dmLpVariant.updateMany({
    where: { id: { in: ids }, templateFrozenAt: null },
    data: { templateFrozenAt: at },
  });
  return r.count;
}
