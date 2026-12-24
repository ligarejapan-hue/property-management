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
import { createDesign, listDesigns } from "@/lib/sales-sheet/design-service";
import { parseSalesSheetDocument } from "@/lib/sales-sheet/document-schema";
import { assertDocumentImagesAuthorized } from "@/lib/sales-sheet/authorize-document-images";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";

const createBodySchema = z.object({
  title: z.string().max(120).optional(),
  document: z.unknown(),
  templateId: z.string().optional(),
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
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);
    if (!hasPermission(permissions, "property", "read")) {
      throw new ApiError(403, "物件閲覧の権限がありません", "FORBIDDEN");
    }
    await getPropertyOrThrow(id, session);
    const designs = await listDesigns(id);
    return NextResponse.json(designs);
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);
    if (!hasPermission(permissions, "property", "write")) {
      throw new ApiError(403, "物件編集の権限がありません", "FORBIDDEN");
    }
    await getPropertyOrThrow(id, session);
    const body = createBodySchema.parse(await parseJsonBody(request));
    // 保存前に document 内の /uploads 画像を認可（未認可/解決不能は 422 で拒否）。
    const document = parseSalesSheetDocument(body.document);
    // 画面の動きの改善 M61(@codex #909 P2): 写真の確かめから書き込みまでを、物件行の鍵の下で行う。
    //   写真の向きを直す処理(古いファイルを消す)も同じ鍵を取る=確かめたあとで写真が替わり、消えたファイルを指す図面が
    //   保存されることがない(物件配下の書き込み規約=親 → 子)。担当者スコープも鍵の下でもう一度確かめる。
    const design = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, id, session);
      await assertDocumentImagesAuthorized(document, { session, permissions, propertyId: id, db: tx });
      return createDesign(
        {
          propertyId: id,
          title: body.title,
          document,
          templateId: body.templateId,
          userId: session.id,
        },
        tx,
      );
    });
    // 監査ログ（非PIIメタのみ: document 本文・画像 key/URL は記録しない）。
    await writeAuditLog({
      userId: session.id,
      action: "sales_sheet_design_create",
      targetTable: "sales_sheet_designs",
      targetId: design.id,
      detail: { propertyId: id },
    });
    return NextResponse.json({ id: design.id }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
