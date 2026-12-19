/**
 * 「間取り・3D」タブの公開リンク(第4弾・2026-12-19 発注者)。1物件に1本だけ・期限なし・ログインなしで見られるページ。
 * GET    いまのリンク(URL はリンクを扱える人=物件の編集にだけ)
 * POST   作る・作り直す(JSON: { addressMode })=新しいリンクにする(前のリンクは使えなくなる)
 * PATCH  住所の出し方を変える(JSON: { addressMode })
 * DELETE 公開を止める
 * 権限=見る: 物件の閲覧・変える: 物件の編集(どちらも現地担当は自分の物件だけ)。
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requirePropertyPhotos, withPropertyShareLock } from "@/lib/photo-share/guard";
import { ROOM_SHARE_ADDRESS_MODES } from "@/lib/rooms/share-store";
import { loadRoomShareResponse, roomShareContext } from "@/lib/rooms/share-staff";
import { newRoomSharePublicId } from "@/lib/rooms/share-token";

type Ctx = { params: Promise<{ id: string }> };
const NO_STORE = { "Cache-Control": "no-store" };
const addressSchema = z.object({ addressMode: z.enum(ROOM_SHARE_ADDRESS_MODES) }).strict();

const respond = async (propertyId: string, canManage: boolean, status = 200) =>
  NextResponse.json({ data: await loadRoomShareResponse(propertyId, canManage) }, { status, headers: NO_STORE });

const parseAddress = async (request: Request) => {
  const parsed = addressSchema.safeParse(await parseJsonBody(request));
  if (!parsed.success) throw new ApiError(422, "住所の出し方を選んでください", "VALIDATION_ERROR");
  return parsed.data.addressMode;
};

const propertyIdOf = async (ctx: Ctx) => {
  const parsed = z.string().uuid().safeParse((await ctx.params).id);
  if (!parsed.success) throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
  return parsed.data.toLowerCase();
};

export async function GET(_req: Request, ctx: Ctx) {
  try {
    const propertyId = await propertyIdOf(ctx);
    const { canManage } = await requirePropertyPhotos(propertyId, "read");
    return await respond(propertyId, canManage);
  } catch (error) {
    return handleApiError(error);
  }
}

/** 作る・作り直す。どちらも新しいリンク(前のトークンは使えなくなる)。 */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const propertyId = await propertyIdOf(ctx);
    const { session } = await requirePropertyPhotos(propertyId, "write");
    const addressMode = await parseAddress(request);
    const { configured } = await roomShareContext();
    if (!configured) {
      throw new ApiError(503, "公開リンクの設定が済んでいないため、作れません。管理者に連絡してください。", "ROOM_SHARE_NOT_CONFIGURED");
    }
    const { row, regenerated } = await withPropertyShareLock(session, propertyId, { allowArchived: false }, async (tx) => {
      const existing = await tx.propertyRoomShare.findUnique({ where: { propertyId }, select: { id: true } });
      const data = { publicId: newRoomSharePublicId(), addressMode, revokedAt: null, viewCount: 0, createdById: session.id };
      const saved = existing
        ? await tx.propertyRoomShare.update({ where: { propertyId }, data, select: { id: true } })
        : await tx.propertyRoomShare.create({ data: { propertyId, ...data }, select: { id: true } });
      return { row: saved, regenerated: !!existing };
    });
    await writeAuditLog({
      userId: session.id, action: "room_share_create", targetTable: "property_room_shares", targetId: row.id,
      detail: { propertyId, addressMode, regenerated },
    });
    return await respond(propertyId, true, regenerated ? 200 : 201);
  } catch (error) {
    return handleApiError(error);
  }
}

/** 住所の出し方を変える(リンクはそのまま)。 */
export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const propertyId = await propertyIdOf(ctx);
    const { session } = await requirePropertyPhotos(propertyId, "write");
    const addressMode = await parseAddress(request);
    const row = await withPropertyShareLock(session, propertyId, { allowArchived: true }, async (tx) => {
      const existing = await tx.propertyRoomShare.findUnique({ where: { propertyId }, select: { id: true } });
      if (!existing) throw new ApiError(404, "公開リンクがありません", "NOT_FOUND");
      return tx.propertyRoomShare.update({ where: { propertyId }, data: { addressMode }, select: { id: true } });
    });
    await writeAuditLog({
      userId: session.id, action: "room_share_update", targetTable: "property_room_shares", targetId: row.id,
      detail: { propertyId, addressMode },
    });
    return await respond(propertyId, true);
  } catch (error) {
    return handleApiError(error);
  }
}

/** 公開を止める(もう一度公開するときは新しいリンクを作る)。 */
export async function DELETE(_req: Request, ctx: Ctx) {
  try {
    const propertyId = await propertyIdOf(ctx);
    const { session } = await requirePropertyPhotos(propertyId, "write");
    const row = await withPropertyShareLock(session, propertyId, { allowArchived: true }, async (tx) => {
      const existing = await tx.propertyRoomShare.findUnique({ where: { propertyId }, select: { id: true, revokedAt: true } });
      if (!existing) throw new ApiError(404, "公開リンクがありません", "NOT_FOUND");
      if (existing.revokedAt) return { id: existing.id, changed: false };
      await tx.propertyRoomShare.update({ where: { propertyId }, data: { revokedAt: new Date() } });
      return { id: existing.id, changed: true };
    });
    if (row.changed) {
      await writeAuditLog({
        userId: session.id, action: "room_share_stop", targetTable: "property_room_shares", targetId: row.id, detail: { propertyId },
      });
    }
    return await respond(propertyId, true);
  } catch (error) {
    return handleApiError(error);
  }
}
