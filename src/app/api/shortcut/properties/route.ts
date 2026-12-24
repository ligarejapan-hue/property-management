/**
 * iPhone のショートカット用: 物件の一覧(2026-12-25 発注者)。
 * GET  Authorization: Bearer <API トークン>
 *   → { data: [{ id, title, town }], menu: { 名前: 物件の id } }
 *
 * - トークンの持ち主が見られる物件のうち、最近更新した50件(アーカイブ中は出さない)。
 * - 住所は町名まで(番地・号は出さない)。所有者などの個人の情報は返さない。
 * - ⚠ログインの cookie では入れない道(門番の PUBLIC_EXACT_PATHS)。必ずトークンで確かめる。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, getUserPermissions, handleApiError } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { resolveApiTokenSession } from "@/lib/api-token/server";
import { propertyVisibilityScopeWhere } from "@/lib/property-list-query";
import { SHORTCUT_PROPERTY_LIMIT, shortcutPropertyMenu, toShortcutPropertyItems } from "@/lib/rooms/shortcut";

export async function GET(request: NextRequest) {
  try {
    const session = await resolveApiTokenSession(request.headers);
    const perms = await getUserPermissions(session.id);
    if (!hasPermission(perms, "property", "read")) {
      throw new ApiError(403, "物件を見る権限がありません", "FORBIDDEN");
    }
    const scope = propertyVisibilityScopeWhere(session);
    const rows = await prisma.property.findMany({
      where: { isArchived: false, ...(scope ? { AND: [scope] } : {}) },
      select: { id: true, address: true, buildingName: true, roomNo: true },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: SHORTCUT_PROPERTY_LIMIT,
    });
    const items = toShortcutPropertyItems(rows);
    const res = apiResponse({ data: items, menu: shortcutPropertyMenu(items) });
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (error) {
    return handleApiError(error);
  }
}
