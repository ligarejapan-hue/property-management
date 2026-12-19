import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions, ApiError, handleApiError, apiResponse } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { assertImportJsonBodySize } from "@/lib/import-body-size";
import { getStorage } from "@/lib/storage";
import { isValidStorageKey } from "@/lib/storage/key-validation";
import { isPdfBuffer } from "@/lib/pdf-extract";
import { readRegistryHeadForSave, registryTypeFromText } from "@/lib/attachments/registry-count-classify";
import { IDENTITY_DOC_KIND } from "@/lib/attachments/identity-display-name";
import {
  ATTACHMENT_TYPE_CHANGE_ACTION,
  decideStatusRevert,
  isMovedFromGeneral,
  latestTypeChanges,
  type TypeChangeAuditReader,
} from "@/lib/attachments/registry-move";
import {
  autoMarkRegistryObtainedWithLogId,
  autoRevertRegistryObtainedAfterMoveBack,
  type AutoRegistryObtainedTx,
  type AutoRevertRegistryTx,
} from "@/lib/registry-status-auto";
import { docColumnsForNewAttachment } from "@/lib/doc-classify/assign";
import { fillBasicInfoFromRegistryPdfBestEffort } from "@/lib/registry-pdf/fill-areas";
import { registryFillNotice } from "@/lib/registry-basic-info";

// ---------- PATCH /api/properties/:id/attachments/:attachmentId/attachment-type ----------
// 「謄本に移す」(通常→謄本)と「通常に戻す」(謄本→通常)(2026-12-14 発注者・12-15 案a)。
// ⚠物件を編集できて、謄本を見られる人(registry_pdf:preview)だけ。本人確認書類は謄本に移さない。
// ⚠戻せるのは「謄本に移す」で移したものだけ(操作の記録で見分ける=同じ取引の中で書く)。
//   有料取得の謄本・最初から謄本で入れたものは戻せない。
// ⚠記録にはファイル名・本文を出さない(操作・ID・真偽だけ)。
// ⚠Google ドライブの写しは、次の見回りで「アプリが置いた写しだけ」ゴミ箱へ移る(sync-link.ts)。

const NOT_FOUND = "添付ファイルが見つかりません";
const NOT_MOVED_MESSAGE = "この謄本は「謄本に移す」で移したものではないため、通常に戻せません";
const ALREADY_MESSAGE = "ほかの操作で種類が変わっています。画面を開き直してください";

const bodySchema = z.object({ type: z.enum(["registry", "general"]) }).strict();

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
        targetType: true, targetId: true, isDeleted: true, type: true, docKind: true, fileUrl: true,
        property: { select: { createdBy: true, assignedTo: true } },
      },
    });
    if (!attachment || attachment.targetType !== "property" || attachment.targetId !== propertyId || attachment.isDeleted) {
      throw new ApiError(404, NOT_FOUND, "NOT_FOUND");
    }
    if (!attachment.property || !canAccessPropertyRecord(session, attachment.property)) {
      throw new ApiError(403, "この添付ファイルを変更する権限がありません", "FORBIDDEN");
    }

    assertImportJsonBodySize(request, 1024);
    const body = bodySchema.parse(await request.json());

    if (body.type === "registry") {
      return apiResponse(await moveToRegistry({ propertyId, attachmentId, attachment, userId: session.id, session }));
    }
    return apiResponse(await moveBackToGeneral({ propertyId, attachmentId, attachment, session }));
  } catch (error) {
    return handleApiError(error);
  }
}

type Session = Awaited<ReturnType<typeof getApiSession>>;

async function moveToRegistry(args: {
  propertyId: string;
  attachmentId: string;
  attachment: { type: string; docKind: string | null; fileUrl: string };
  userId: string;
  session: Session;
}) {
  const { propertyId, attachmentId, attachment, session } = args;
  if (attachment.type === "registry") throw new ApiError(409, ALREADY_MESSAGE, "TYPE_ALREADY_SET");
  if (attachment.type !== "general") {
    throw new ApiError(422, "この添付は謄本に移せません", "VALIDATION_ERROR");
  }
  if (attachment.docKind === IDENTITY_DOC_KIND) {
    throw new ApiError(422, "本人確認書類は謄本に移せません", "VALIDATION_ERROR");
  }

  // ファイルは取引の外で読む(ロックを持ったまま読み込みを待たない)。
  // ⚠この物件の保存場所のファイルだけ(「この謄本から基本情報に反映」と同じ守り)。
  const storage = getStorage();
  const key = storage.keyFromUrl(attachment.fileUrl);
  const file = isValidStorageKey(key) && key.startsWith(`properties/${propertyId}/`) ? await storage.read(key) : null;
  if (!file) throw new ApiError(404, "添付ファイルの実体が見つかりません", "FILE_MISSING");
  if (!isPdfBuffer(file.body)) {
    throw new ApiError(422, "PDF ではないファイルは謄本に移せません", "VALIDATION_ERROR");
  }
  const headText = await readRegistryHeadForSave(file.body);
  const registryCertificateType = registryTypeFromText(headText);

  const result = await prisma.$transaction(async (tx) => {
    // 物件配下の書き換えは親を先にロック(添付の作成・有料取得の二重取得よけと同じ順)。
    await lockPropertyRecordForWrite(tx, propertyId, session);
    const fresh = await tx.attachment.findUnique({
      where: { id: attachmentId },
      select: { isDeleted: true, type: true, targetId: true, docKind: true },
    });
    if (!fresh || fresh.isDeleted || fresh.targetId !== propertyId) throw new ApiError(404, NOT_FOUND, "NOT_FOUND");
    if (fresh.type !== "general") throw new ApiError(409, ALREADY_MESSAGE, "TYPE_ALREADY_SET");
    if (fresh.docKind === IDENTITY_DOC_KIND) {
      throw new ApiError(422, "本人確認書類は謄本に移せません", "VALIDATION_ERROR");
    }
    // 謄本の行には書類の整理の4列を持たせない(最初から謄本で入れたものと同じ形)。取引の紐づけはそのまま。
    const updated = await tx.attachment.update({
      where: { id: attachmentId },
      data: {
        type: "registry",
        registryCertificateType,
        docStage: null,
        docKind: null,
        docTitle: null,
        docConfidence: null,
      },
      select: { id: true, type: true, registryCertificateType: true },
    });
    // 謄本を入れたときと同じく、未確認なら取得済に(取得中からは上げない)。
    const status = await autoMarkRegistryObtainedWithLogId(tx as unknown as AutoRegistryObtainedTx, {
      propertyId,
      changedBy: session.id,
    });
    await tx.auditLog.create({
      data: {
        userId: session.id,
        action: ATTACHMENT_TYPE_CHANGE_ACTION,
        targetTable: "attachments",
        targetId: attachmentId,
        detail: {
          propertyId,
          from: "general",
          to: "registry",
          statusRaised: status.raised,
          statusChangeLogId: status.changeLogId,
        },
      },
    });
    return { updated, statusRaised: status.raised };
  });

  // 謄本を入れたときと同じく、空の基本情報を埋める(失敗しても移したことは成功のまま)。
  const registryNotice = registryFillNotice(
    await fillBasicInfoFromRegistryPdfBestEffort({ propertyId, pdf: file.body, changedBy: session.id, headText }),
  );

  return {
    ...result.updated,
    movedFromGeneral: true,
    statusRaised: result.statusRaised,
    statusReverted: false,
    registryNotice,
  };
}

async function moveBackToGeneral(args: {
  propertyId: string;
  attachmentId: string;
  attachment: { type: string };
  session: Session;
}) {
  const { propertyId, attachmentId, attachment, session } = args;
  if (attachment.type === "general") throw new ApiError(409, ALREADY_MESSAGE, "TYPE_ALREADY_SET");
  if (attachment.type !== "registry") throw new ApiError(422, "この添付は通常に戻せません", "VALIDATION_ERROR");

  return prisma.$transaction(async (tx) => {
    await lockPropertyRecordForWrite(tx, propertyId, session);
    const fresh = await tx.attachment.findUnique({
      where: { id: attachmentId },
      select: { isDeleted: true, type: true, targetId: true, fileName: true, driveFileId: true },
    });
    if (!fresh || fresh.isDeleted || fresh.targetId !== propertyId) throw new ApiError(404, NOT_FOUND, "NOT_FOUND");
    if (fresh.type !== "registry") throw new ApiError(409, ALREADY_MESSAGE, "TYPE_ALREADY_SET");

    const reader = tx as unknown as TypeChangeAuditReader;
    const latest = (await latestTypeChanges(reader, [attachmentId])).get(attachmentId);
    if (!isMovedFromGeneral(latest)) throw new ApiError(409, NOT_MOVED_MESSAGE, "NOT_MOVED_TO_REGISTRY");

    // 書類の整理の4列は、入れたときと同じ決め方で付け直す(同じ名前には連番)。
    const [property, existing] = await Promise.all([
      tx.property.findUnique({
        where: { id: propertyId },
        select: { buildingName: true, roomNo: true, address: true, registryStatus: true },
      }),
      tx.attachment.findMany({
        where: { targetType: "property", targetId: propertyId, isDeleted: false, docTitle: { not: null } },
        select: { docTitle: true },
      }),
    ]);
    if (!property) throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
    const docColumns = docColumnsForNewAttachment(
      { fileName: fresh.fileName, text: null },
      {
        property: { buildingName: property.buildingName, roomNo: property.roomNo, address: property.address },
        takenTitles: new Set(existing.map((e) => e.docTitle).filter((t): t is string => t !== null)),
      },
    );

    // 謄本に移したあとでドライブの写しをゴミ箱へ移していたら(withdrawn)、紐づけを外して次の見回りでまた写す。
    let clearDrive = false;
    if (fresh.driveFileId) {
      const ledger = await tx.driveSyncFile.findFirst({
        where: { driveFileId: fresh.driveFileId },
        select: { status: true },
      });
      clearDrive = ledger?.status === "withdrawn";
    }

    const updated = await tx.attachment.update({
      where: { id: attachmentId },
      data: {
        type: "general",
        registryCertificateType: null,
        ...docColumns,
        ...(clearDrive ? { driveFileId: null } : {}),
      },
      select: { id: true, type: true, registryCertificateType: true },
    });

    // 登記状況(案a): 謄本が0件になり、移したときに自動で上げたあとだれも変えていないときだけ未確認へ。
    const registryCountAfter = await tx.attachment.count({
      where: { targetType: "property", targetId: propertyId, type: "registry", isDeleted: false },
    });
    let statusReverted = false;
    if (property.registryStatus === "obtained" && registryCountAfter === 0) {
      const [latestStatusLog, raisedRows] = await Promise.all([
        tx.changeLog.findFirst({
          where: { targetTable: "properties", targetId: propertyId, fieldName: "registryStatus" },
          orderBy: [{ changedAt: "desc" }, { id: "desc" }],
          select: { id: true, source: true, newValue: true },
        }),
        tx.auditLog.findMany({
          where: {
            action: ATTACHMENT_TYPE_CHANGE_ACTION,
            targetTable: "attachments",
            detail: { path: ["propertyId"], equals: propertyId },
          },
          select: { detail: true },
        }),
      ]);
      const raisedLogIds = new Set<string>();
      for (const r of raisedRows) {
        const d = r.detail as Record<string, unknown> | null;
        if (d && d.statusRaised === true && typeof d.statusChangeLogId === "string") raisedLogIds.add(d.statusChangeLogId);
      }
      if (
        decideStatusRevert({
          registryStatus: property.registryStatus,
          registryCountAfter,
          latestStatusLog: latestStatusLog ? { ...latestStatusLog, source: String(latestStatusLog.source) } : null,
          raisedLogIds,
        })
      ) {
        statusReverted = await autoRevertRegistryObtainedAfterMoveBack(tx as unknown as AutoRevertRegistryTx, {
          propertyId,
          changedBy: session.id,
        });
      }
    }

    await tx.auditLog.create({
      data: {
        userId: session.id,
        action: ATTACHMENT_TYPE_CHANGE_ACTION,
        targetTable: "attachments",
        targetId: attachmentId,
        detail: { propertyId, from: "registry", to: "general", statusReverted },
      },
    });

    return { ...updated, movedFromGeneral: false, statusRaised: false, statusReverted, registryNotice: null };
  });
}
