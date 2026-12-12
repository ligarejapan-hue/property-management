import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions, ApiError, handleApiError, apiResponse } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { assertImportJsonBodySize } from "@/lib/import-body-size";

// ---------- PATCH /api/properties/:id/attachments/:attachmentId/registry-type ----------
// 種類が空の謄本に、人が種類(全部事項・所有者事項)を付ける(2026-12-12 発注者決定)。
// ⚠付けられるのは種類が空のときだけ(付いている種類は直さない=有料取得の記録・自動の見分けを人が上書きしない)。
// ⚠謄本を見られる人(registry_pdf:preview)で、物件を編集できる人だけ。監査にはファイル名・本文を出さない。

const REGISTRY_TYPE_ALREADY_SET_MESSAGE = "この謄本にはもう種類が付いています。画面を開き直してください";

const bodySchema = z.object({ registryCertificateType: z.enum(["owner", "all"]) });

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; attachmentId: string }> },
) {
  try {
    const { id: propertyId, attachmentId } = await params;
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);
    if (!hasPermission(perms, "property", "write") || !hasPermission(perms, "registry_pdf", "preview")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }

    const attachment = await prisma.attachment.findUnique({
      where: { id: attachmentId },
      select: {
        targetType: true, targetId: true, isDeleted: true, type: true,
        property: { select: { createdBy: true, assignedTo: true } },
      },
    });
    if (!attachment || attachment.targetType !== "property" || attachment.targetId !== propertyId || attachment.isDeleted) {
      throw new ApiError(404, "添付ファイルが見つかりません", "NOT_FOUND");
    }
    if (!attachment.property || !canAccessPropertyRecord(session, attachment.property)) {
      throw new ApiError(403, "この添付ファイルを変更する権限がありません", "FORBIDDEN");
    }
    if (attachment.type !== "registry") {
      throw new ApiError(422, "謄本ではない添付には、謄本の種類を付けられません", "VALIDATION_ERROR");
    }

    assertImportJsonBodySize(request, 1024);
    const body = bodySchema.parse(await request.json());

    const updated = await prisma.$transaction(async (tx) => {
      // 物件配下の書き換えは親を先にロックし、担当の範囲もロックを取った物件行で確かめ直す(添付の PATCH と同じ)。
      await lockPropertyRecordForWrite(tx, propertyId, session);
      // ⚠ロックの中で読み直す: 読んでからロックまでの間に、ほかの人が種類を付けた・消したなら上書きしない。
      const fresh = await tx.attachment.findUnique({
        where: { id: attachmentId },
        select: { isDeleted: true, type: true, targetId: true, registryCertificateType: true },
      });
      if (!fresh || fresh.isDeleted || fresh.targetId !== propertyId) throw new ApiError(404, "添付ファイルが見つかりません", "NOT_FOUND");
      if (fresh.type !== "registry") throw new ApiError(422, "謄本ではない添付には、謄本の種類を付けられません", "VALIDATION_ERROR");
      if (fresh.registryCertificateType !== null) {
        throw new ApiError(409, REGISTRY_TYPE_ALREADY_SET_MESSAGE, "REGISTRY_TYPE_ALREADY_SET");
      }
      return tx.attachment.update({
        where: { id: attachmentId },
        data: { registryCertificateType: body.registryCertificateType },
        select: { id: true, registryCertificateType: true },
      });
    });

    await writeAuditLog({
      userId: session.id,
      action: "attachment_registry_type_set",
      targetTable: "attachments",
      targetId: attachmentId,
      detail: { propertyId, certificateType: body.registryCertificateType },
    });

    return apiResponse(updated);
  } catch (error) {
    return handleApiError(error);
  }
}
