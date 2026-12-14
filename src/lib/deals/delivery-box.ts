import { z } from "zod";
import { text } from "./schema-parts";

/**
 * 宅配ボックスの欄(2026-12-15 発注者「鍵の下辺りに宅配ボックスの有無・有なら解錠方法をメモして鍵の受領書に反映」)。
 * 取引の `checklist_state.deliveryBox` に持つ(列は前からある・migration なし)。集合ポスト(mailbox.ts)と同じ形。
 * 解錠方法は暗証番号を含み得るので、変更履歴・監査には値を残さない(項目名だけ)。
 */
export const DELIVERY_BOX_LIMITS = { method: 200 } as const;

export const deliveryBoxSchema = z.object({
  /** 宅配ボックスが有るか(初めは無)。 */
  present: z.boolean(),
  /** 解錠方法(暗証番号・開け方)。「無」のときは持たない。 */
  method: text(DELIVERY_BOX_LIMITS.method),
}).strict().transform((v) => (v.present ? v : { present: false, method: null }));
export type DeliveryBox = z.output<typeof deliveryBoxSchema>;
export const DEFAULT_DELIVERY_BOX: DeliveryBox = { present: false, method: null };

const objectOf = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** `checklist_state` の JSON → 宅配ボックス(無い・壊れていれば初めの値=無)。 */
export function readDeliveryBox(checklistState: unknown): DeliveryBox {
  const r = deliveryBoxSchema.safeParse(objectOf(checklistState)?.deliveryBox);
  return r.success ? r.data : DEFAULT_DELIVERY_BOX;
}

/** `checklist_state` の deliveryBox の鍵だけを差し替える(ほかの鍵は残す)。 */
export function withDeliveryBox(checklistState: unknown, deliveryBox: DeliveryBox): Record<string, unknown> {
  return { ...(objectOf(checklistState) ?? {}), deliveryBox };
}
