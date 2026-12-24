import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import {
  getApiSession,
  getUserPermissions,
  parseJsonBody,
  ApiError,
  handleApiError,
} from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { getDesign, updateDesign, deleteDesign } from "@/lib/sales-sheet/design-service";
import { parseSalesSheetDocument, type SalesSheetDocument } from "@/lib/sales-sheet/document-schema";
import { assertDocumentImagesAuthorized } from "@/lib/sales-sheet/authorize-document-images";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";

const updateBodySchema = z.object({
  title: z.string().max(120).optional(),
  document: z.unknown().optional(),
  expectedUpdatedAt: z.string().datetime(),
});

async function getPropertyOrThrow(
  id: string,
  session: { id: string; role: string },
) {
  const property = await prisma.property.findUnique({
    where: { id },
    select: { id: true, createdBy: true, assignedTo: true },
  });
  if (!property) throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
  if (!canAccessPropertyRecord(session, property)) {
    throw new ApiError(403, "この物件にアクセスできません", "FORBIDDEN");
  }
  return property;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; sheetId: string }> },
) {
  try {
    const { id, sheetId } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);
    if (!hasPermission(permissions, "property", "read")) {
      throw new ApiError(403, "物件閲覧の権限がありません", "FORBIDDEN");
    }
    await getPropertyOrThrow(id, session);
    const design = await getDesign(id, sheetId);
    if (!design) throw new ApiError(404, "販売図面が見つかりません", "NOT_FOUND");
    // read 境界でも document を検証する。古いバグ・手動修復・partial deploy 等で壊れた JSON が
    // 保存されていても raw JSON を echo しない（不正は ZodError → handleApiError で 422）。
    const document = parseSalesSheetDocument(design.document);
    return NextResponse.json({ ...design, document });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string; sheetId: string }> },
) {
  try {
    const { id, sheetId } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);
    if (!hasPermission(permissions, "property", "write")) {
      throw new ApiError(403, "物件編集の権限がありません", "FORBIDDEN");
    }
    await getPropertyOrThrow(id, session);
    const body = updateBodySchema.parse(await parseJsonBody(request));
    // document 更新時は保存前に /uploads 画像を認可（未認可/解決不能は 422 で拒否）。
    let document: SalesSheetDocument | undefined;
    if (body.document !== undefined) {
      document = parseSalesSheetDocument(body.document);
    }
    // 画面の動きの改善 M61(@codex #909 P2): 写真の確かめから書き込みまでを、物件行の鍵の下で行う。
    //   写真の向きを直す処理(古いファイルを消す)も同じ鍵を取る=確かめたあとで写真が替わり、消えたファイルを指す図面が
    //   保存されることがない(物件配下の書き込み規約=親 → 子)。担当者スコープも鍵の下でもう一度確かめる。
    const result = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      if (document !== undefined) {
        await assertDocumentImagesAuthorized(document, { session, permissions, propertyId: id, db: tx });
      }
      return updateDesign(
        id,
        sheetId,
        { title: body.title, document, expectedUpdatedAt: body.expectedUpdatedAt },
        session.id,
        tx,
      );
    });
    if (!result.ok) {
      if (result.reason === "not_found") {
        throw new ApiError(404, "販売図面が見つかりません", "NOT_FOUND");
      }
      if (result.reason === "conflict") {
        throw new ApiError(409, "他の操作と競合しています。最新データを取得してから再試行してください", "CONFLICT");
      }
    }
    // 監査ログ（成功時のみ・非PIIメタのみ: document 本文・画像 key/URL は記録しない）。
    await writeAuditLog({
      userId: session.id,
      action: "sales_sheet_design_update",
      targetTable: "sales_sheet_designs",
      targetId: sheetId,
      detail: { propertyId: id },
    });
    return NextResponse.json({ updatedAt: result.design.updatedAt });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; sheetId: string }> },
) {
  try {
    const { id, sheetId } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);
    if (!hasPermission(permissions, "property", "write")) {
      throw new ApiError(403, "物件編集の権限がありません", "FORBIDDEN");
    }
    await getPropertyOrThrow(id, session);
    const deleted = await deleteDesign(id, sheetId);
    if (!deleted) throw new ApiError(404, "販売図面が見つかりません", "NOT_FOUND");
    // 監査ログ（削除成功時のみ・非PIIメタのみ）。対象なし(404)では記録せず存在情報を出さない。
    await writeAuditLog({
      userId: session.id,
      action: "sales_sheet_design_delete",
      targetTable: "sales_sheet_designs",
      targetId: sheetId,
      detail: { propertyId: id },
    });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return handleApiError(error);
  }
}
