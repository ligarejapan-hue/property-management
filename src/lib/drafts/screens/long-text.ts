/**
 * 画面の動きの改善 P7(M37・2026-12-23 発注者決定=案1): 長い文章の欄の控え。
 *
 * - 置き場は今の控えと同じ sessionStorage だけ(タブを閉じると消える・ログアウトとログインで全部消す・12時間で消す)。
 *   localStorage・サーバーには残さない。中身(名前・住所が入りうる)はログ・エラー表示に出さない。
 * - 対象: 経緯のメモ(物件のコメント・返信)/依頼文/事業計画の社内メモ。
 * - 控えるのは「最初の文(保存済みの内容・ひな形の文)から変えた」ときだけ。
 */
import { z } from "zod/v4";
import { draftKey } from "../draft-store";

export interface LongTextDraft {
  rev: 1;
  text: string;
}

const schema = z.object({ rev: z.literal(1), text: z.string() }).strict();

export function parseLongTextDraft(d: unknown): LongTextDraft | null {
  const r = schema.safeParse(d);
  return r.success ? (r.data as LongTextDraft) : null;
}

/** 戻すのは、最初の文から変えてあり、空白だけでない控えだけ。 */
export function restorableText(draft: LongTextDraft | null | undefined, base: string): string | null {
  if (!draft) return null;
  if (draft.text === base || draft.text.trim() === "") return null;
  return draft.text;
}

/** 物件の経緯のメモ(返信は返す先のコメントごと)。 */
export const propertyCommentDraftKey = (propertyId: string, parentId?: string) =>
  draftKey("property-comment", parentId ? `${propertyId}:${parentId}` : propertyId);

/** 依頼文(取引・段取りの項目・ひな形・宛先ごと=ひな形や宛先を変えたら別の文)。 */
export const dealRequestDraftKey = (dealId: string, itemId: string, templateId: string, recipientId: string | null) =>
  draftKey("deal-request", `${dealId}:${itemId}:${templateId}:${recipientId ?? "-"}`);

/** 事業計画の社内メモ(取引ごと)。 */
export const businessPlanMemoDraftKey = (dealId: string) => draftKey("business-plan-memo", dealId);
