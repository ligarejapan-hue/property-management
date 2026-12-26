/**
 * iPhone のショートカット用: 物件の一覧(2026-12-25 発注者)。
 * GET  Authorization: Bearer <API トークン>   ?q=探す言葉(任意)
 *   → { data: [{ id, title, town }], menu: { 名前: 物件の id } }
 *
 * - トークンの持ち主が見られる物件のうち、最近更新した50件(アーカイブ中は出さない)。
 * - q があれば、住所・建物名・部屋番号のどれかに q を含む物件だけ(2026-12-25 発注者「検索窓にしたら？」)。
 *   1件も無ければ menu に「合う物件はありません」の1行だけ(値は空=送るときに止まる)。
 * - 住所は町名まで(番地・号は出さない)。所有者などの個人の情報は返さない。
 * - ⚠ログインの cookie では入れない道(門番の PUBLIC_EXACT_PATHS)。必ずトークンで確かめる。
 */
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, getUserPermissions } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { resolveApiTokenSession } from "@/lib/api-token/server";
import { propertyVisibilityScopeWhere } from "@/lib/property-list-query";
import {
  SHORTCUT_PROPERTY_LIMIT,
  normalizeShortcutSearch,
  shortcutErrorMenu,
  shortcutNoMatchLabel,
  shortcutPropertyMenu,
  shortcutSearchWhere,
  toShortcutPropertyItems,
} from "@/lib/rooms/shortcut";
import { shortcutErrorResponse } from "@/lib/rooms/shortcut-response";

export async function GET(request: NextRequest) {
  try {
    const session = await resolveApiTokenSession(request.headers);
    const perms = await getUserPermissions(session.id);
    if (!hasPermission(perms, "property", "read")) {
      throw new ApiError(403, "物件を見る権限がありません", "FORBIDDEN");
    }
    const scope = propertyVisibilityScopeWhere(session);
    const q = normalizeShortcutSearch(request.nextUrl.searchParams.get("q"));
    const and = [...(scope ? [scope] : []), ...(q ? [shortcutSearchWhere(q)] : [])];
    const rows = await prisma.property.findMany({
      where: { isArchived: false, ...(and.length > 0 ? { AND: and } : {}) },
      select: { id: true, address: true, buildingName: true, roomNo: true },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: SHORTCUT_PROPERTY_LIMIT,
    });
    const items = toShortcutPropertyItems(rows);
    // ⚠1件も無いときも menu は空にしない(「リストから選択」が空だと、ショートカットが分かりにくい形で止まる)。
    const menu =
      items.length > 0
        ? shortcutPropertyMenu(items)
        : shortcutErrorMenu(q ? shortcutNoMatchLabel(q) : "送れる物件がありません(パソコンで物件を確かめてください)");
    const res = apiResponse({ data: items, menu });
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (error) {
    // 失敗のときも menu を返す(理由の文の1行)=ショートカットの「リストから選択」に理由が出る。
    return shortcutErrorResponse(error, { withMenu: true });
  }
}
