import type { Prisma } from "@/generated/prisma";

/**
 * field_staff から見て担当外の物件(作った人でも担当でもない)。⚠担当が空(未割当)の物件も担当外に数える。
 * `NOT (created_by = me OR assigned_to = me)` は assigned_to が NULL だと SQL で NULL になり、担当外から
 * 漏れる(@codex #830 P1)。そのため「作った人が自分でない かつ (担当が空 または 担当が自分でない)」と明示する。
 * created_by は必須の列なので NULL を考えなくてよい。
 */
export function outOfScopePropertyWhere(userId: string): Prisma.PropertyWhereInput {
  return { createdBy: { not: userId }, OR: [{ assignedTo: null }, { assignedTo: { not: userId } }] };
}
