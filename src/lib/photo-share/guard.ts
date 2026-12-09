/**
 * 社内の入口の権限。写真タブと同じ:
 * - 見る・ダウンロードする = 物件の閲覧(property read)+その物件を扱えること(現地担当は担当・作成した物件だけ)
 * - 共有リンクを作る・延ばす・無効にする・作り直す = 写真の登録と同じ物件の編集(property write)+同じ範囲
 */
import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";
import { ApiError, getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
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

/**
 * 共有リンクの書き込み(作る・延ばす・無効・作り直す)を、物件の行を押さえた中で行う(@codex #823 P2)。
 * 写真を読み直すあいだに担当から外された・アーカイブされた場合も、書く直前に確かめ直す
 * (外れていれば 403・アーカイブなら allowArchived=false のとき 422)。ロックの順は「物件 → 子」。
 */
export async function withPropertyShareLock<T>(
  session: { id: string; role: string },
  propertyId: string,
  opts: { allowArchived: boolean },
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockPropertyRecordForWrite(tx, propertyId, session);
    if (!opts.allowArchived) {
      const p = await tx.property.findUnique({ where: { id: propertyId }, select: { isArchived: true } });
      if (!p || p.isArchived) throw new ApiError(422, "アーカイブした物件では共有リンクを作れません", "PROPERTY_ARCHIVED");
    }
    return fn(tx);
  });
}
