/**
 * 社内の入口の権限。写真タブと同じ:
 * - 見る・ダウンロードする = 物件の閲覧(property read)+その物件を扱えること(現地担当は担当・作成した物件だけ)
 * - 共有リンクを作る・延ばす・無効にする・作り直す = 写真の登録と同じ物件の編集(property write)+同じ範囲
 */
import prisma from "@/lib/prisma";
import { ApiError, getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";

export async function requirePropertyPhotos(propertyId: string, action: "read" | "write") {
  const session = await getApiSession();
  const permissions = await getUserPermissions(session.id);
  if (!hasPermission(permissions, "property", action)) {
    throw new ApiError(403, action === "write" ? "物件編集の権限がありません" : "物件閲覧の権限がありません", "FORBIDDEN");
  }
  const property = await prisma.property.findUnique({
    where: { id: propertyId },
    select: { id: true, createdBy: true, assignedTo: true, isArchived: true, buildingName: true, roomNo: true, address: true },
  });
  if (!property) throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
  if (!canAccessPropertyRecord(session, property)) {
    throw new ApiError(403, "この物件を扱う権限がありません", "FORBIDDEN");
  }
  return { session, permissions, property, canManage: hasPermission(permissions, "property", "write") };
}
