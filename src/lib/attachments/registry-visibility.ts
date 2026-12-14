import type { PermissionEntry } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";

/**
 * 謄本PDF(添付の type="registry")を一覧・検索などで見せてよいか。
 *
 * ファイル本体は /uploads 側で registry_pdf:preview を見て止めている(uploads-authorization)。
 * ところが一覧を返す API が謄本の行をそのまま返していたため、権限の無い人のブラウザにも
 * 元のファイル名(所有者名が入り得る)が届いていた(2026-12-14 発注者・守りの穴)。
 * 行を返す API は、ここで同じ決まり(registry_pdf:preview)を当てる。
 */
export function canPreviewRegistry(perms: PermissionEntry[]): boolean {
  return hasPermission(perms, "registry_pdf", "preview");
}

/**
 * Prisma の attachment の where に混ぜる条件。見せてよい人には何も足さない。
 * 見せない人には謄本の行を除く(`NOT` で書く=他の type の絞り込みと AND で効く)。
 */
export function registryVisibilityWhere(
  perms: PermissionEntry[],
): Record<string, never> | { NOT: { type: "registry" } } {
  return canPreviewRegistry(perms) ? {} : { NOT: { type: "registry" } };
}

/** 送った記録など、保存済みの写しで謄本を表すときの名前(元のファイル名は出さない)。 */
export const REGISTRY_HIDDEN_FILE_LABEL = "謄本PDF";
