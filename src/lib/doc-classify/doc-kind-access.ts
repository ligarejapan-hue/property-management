/**
 * 作った種類の権限(2026-11-30 発注者決定)。
 * - 作る: 添付の種類を変えられる人(property:write)。⚠担当の物件だけを編集する役割(現地担当)は作れない
 *   (作った種類は会社全体の一覧に出るため)。
 * - 直す・使わないにする: 管理者(user_management:write。取引の設定・ドライブ連携と同じ判定)。
 */
import type { PermissionEntry } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { isPropertyScopedRole } from "@/lib/property-access";

export function canCreateDocKind(session: { role: string }, perms: PermissionEntry[]): boolean {
  return hasPermission(perms, "property", "write") && !isPropertyScopedRole(session.role);
}

export function canManageDocKinds(perms: PermissionEntry[]): boolean {
  return hasPermission(perms, "user_management", "write");
}

export const DUPLICATE_KIND_MESSAGE = "同じ段階に同じ名前の種類があります(使わないにした種類も含みます)";
