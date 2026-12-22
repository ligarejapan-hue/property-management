/**
 * 画面の動きの改善 P6(M66): 物件一覧で、その行の担当者をその場で直せるか(鉛筆を出すか)。
 *
 * - 物件を直す権限(property:write)があり、担当者の選択肢(物件の編集画面と同じ /api/users)が読めていること。
 * - 役割だけでなく行ごとに決める: 担当分しか見られない役割(現地担当)は、自分が作った物件・自分が担当の物件の行だけ
 *   (canAccessPropertyRecord=物件の詳細・保存の窓口と同じ決まり)。
 * - 自分・版・作った人が分からないときは出さない(押しても断られる鉛筆を出さない)。
 * ⚠これは見せ方だけ。保存の窓口は今のまま権限と行を確かめる。
 */
import { canAccessPropertyRecord } from "@/lib/property-access";

export function canInlineEditPropertyRow({ canWriteProperty, usersReady, me, row }: {
  canWriteProperty: boolean;
  usersReady: boolean;
  me: { id?: string; role?: string } | undefined;
  row: { createdBy?: string; assignedTo: string | null; version?: number };
}): boolean {
  if (!canWriteProperty || !usersReady) return false;
  if (!me?.id || !me.role) return false;
  if (typeof row.version !== "number" || typeof row.createdBy !== "string") return false;
  return canAccessPropertyRecord({ id: me.id, role: me.role }, { createdBy: row.createdBy, assignedTo: row.assignedTo });
}
