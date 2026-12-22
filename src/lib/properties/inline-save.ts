/**
 * 画面の動きの改善 P6(M66): 物件一覧の表の中で、担当者をそのまま直す。
 *
 * - 送り先は今の物件の保存の窓口(PATCH /api/properties/[id])。権限・現地担当の行の確かめ・編集中の鍵・版・
 *   変更の履歴・AuditLog(update・直した項目の名前だけ)は窓口のまま。
 * - 鍵は取らない(詳細の画面の案件状況・導入ルートのプルダウンと同じ)。画面の印だけ付けて送る=ほかの画面が
 *   鍵を持っていれば窓口が断る。
 * - 送る中身は、直した項目と版だけ。
 * - 断られたときの文は今の知らせと同じ形(編集中=composeEditLockedMessage・先に保存されていた=窓口の文+戻り方)。
 */
import { codeFromErrorBody } from "@/lib/api-client";
import { editLockHeaders } from "@/lib/edit-lock/screen-token-client";
import { composeEditLockedMessage } from "@/lib/edit-lock/locked-message";

/** その場で直せる項目(物件の編集画面で直せる項目だけ)。 */
export type InlinePropertyField = "assignedTo";

export function buildInlinePropertyPatch(field: InlinePropertyField, value: string | null, version: number): Record<string, unknown> {
  return { [field]: value, version };
}

/** 先に保存されていたときの戻り方(一覧は読み直す)。 */
export const INLINE_VERSION_CONFLICT_HINT = "一覧を読み直しました。もう一度直してください。";

export class InlineSaveError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
  }
}

/** 保存できたら新しい版を返す。断られたら InlineSaveError(画面に出す文)を投げる。 */
export async function saveInlinePropertyField(
  propertyId: string,
  field: InlinePropertyField,
  value: string | null,
  version: number,
): Promise<{ version: number | null; updatedAt: string | null }> {
  const res = await fetch(`/api/properties/${propertyId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", ...editLockHeaders() },
    body: JSON.stringify(buildInlinePropertyPatch(field, value, version)),
  });
  const body = (await res.json().catch(() => null)) as { version?: unknown; updatedAt?: unknown; error?: { message?: unknown } } | null;
  if (!res.ok) {
    const code = codeFromErrorBody(body);
    const envelope = typeof body?.error?.message === "string" ? body.error.message : `保存できませんでした(${res.status})`;
    if (code === "EDIT_LOCKED") throw new InlineSaveError(await composeEditLockedMessage("property", propertyId, envelope), code);
    if (code === "VERSION_CONFLICT") throw new InlineSaveError(`${envelope}${INLINE_VERSION_CONFLICT_HINT}`, code);
    throw new InlineSaveError(envelope, code);
  }
  // 窓口は保存した物件をそのまま返す(版と更新日を一覧の行に写す)。
  const v = body?.version;
  const u = body?.updatedAt;
  return { version: typeof v === "number" ? v : null, updatedAt: typeof u === "string" ? u : null };
}

/**
 * 担当者を直したあと、一覧を読み直すか(@codex #883 P2)。
 * 一覧の並び・絞り込み・件数が担当者や更新日に左右されるとき(担当者・更新日で絞っている/並べている)と、
 * 担当分しか見られない役割(直した行が見られる範囲から外れることがある)のときは読み直す
 * (表示・件数・選択・CSV の出力の範囲をそろえる)。それ以外は直した行だけを差し替える(光らせる)。
 */
export function inlineSaveNeedsRefetch({ assigneeFilter, updatedFrom, updatedTo, sort, scopedRole }: {
  assigneeFilter: string;
  updatedFrom: string;
  updatedTo: string;
  /** "列:向き"(例 "createdAt:desc")。 */
  sort: string;
  scopedRole: boolean;
}): boolean {
  if (assigneeFilter || updatedFrom || updatedTo || scopedRole) return true;
  const sortBy = sort.split(":")[0];
  return sortBy === "assignedTo" || sortBy === "updatedAt";
}
