import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, getApiSession, getUserPermissions, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { hasPermission } from "@/lib/permissions";
import { DUPLICATE_KIND_MESSAGE, canCreateDocKind, canManageDocKinds } from "@/lib/doc-classify/doc-kind-access";
import { loadCustomKinds } from "@/lib/doc-classify/custom-kinds-db";
import {
  CUSTOM_KIND_PREFIX,
  checkCustomKindName,
  conflictsWithCustomKind,
  conflictsWithFixedKind,
  isCustomKindStage,
} from "@/lib/doc-classify/custom-kinds";

// ---------- 添付ファイルの種類のうち、人が作った種類(2026-11-30 発注者) ----------
// GET  = 作った種類の一覧(使わない種類も返す=付いている添付の名前を出し続けるため)と、この人が作れるか・直せるか。
// POST = 種類を作る { name, stage }。
//   作れるのは添付の種類を変えられる人(property:write)。⚠担当の物件だけを編集する役割(現地担当)は作れない
//   (作った種類は会社全体の一覧に出るため・発注者決定 2026-11-30)。直す・使わないにするのは管理者だけ(admin/doc-kinds)。

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);
    if (!hasPermission(perms, "property", "read")) throw new ApiError(403, "権限がありません", "FORBIDDEN");
    const kinds = await loadCustomKinds(prisma);
    return NextResponse.json(
      { kinds, canCreate: canCreateDocKind(session, perms), canManage: canManageDocKinds(perms) },
      { headers: NO_STORE },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

export async function POST(request: Request) {
  try {
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);
    if (!canCreateDocKind(session, perms)) {
      throw new ApiError(403, "種類を新しく作る権限がありません", "FORBIDDEN");
    }
    const body = (await parseJsonBody(request)) as { name?: unknown; stage?: unknown };
    // 本人確認の段階には作れない(本人確認は code で開ける人を絞っている=作った種類では守れない)。
    if (!isCustomKindStage(body.stage)) {
      throw new ApiError(422, "段階は ①調査資料等〜⑤賃貸関係 から選んでください", "VALIDATION_ERROR");
    }
    const stage = body.stage;
    const checked = checkCustomKindName(body.name);
    if (!checked.ok) throw new ApiError(422, checked.reason, "VALIDATION_ERROR");
    const name = checked.name;
    if (conflictsWithFixedKind(stage, name)) throw new ApiError(409, DUPLICATE_KIND_MESSAGE, "DUPLICATE");
    const sameStage = await prisma.attachmentDocKind.findMany({
      where: { stage },
      select: { id: true, stage: true, name: true, sortOrder: true },
    });
    if (conflictsWithCustomKind(sameStage, stage, name)) throw new ApiError(409, DUPLICATE_KIND_MESSAGE, "DUPLICATE");
    const sortOrder = sameStage.reduce((max, k) => Math.max(max, k.sortOrder), 0) + 1;

    let created;
    try {
      created = await prisma.attachmentDocKind.create({
        data: {
          code: `${CUSTOM_KIND_PREFIX}${randomBytes(8).toString("hex")}`,
          name,
          stage,
          sortOrder,
          createdById: session.id,
        },
        select: { id: true, code: true, name: true, stage: true, sortOrder: true, isActive: true },
      });
    } catch (e) {
      // 同時に同じ名前を作った(段階+名前の一意)。
      if (isUniqueViolation(e)) throw new ApiError(409, DUPLICATE_KIND_MESSAGE, "DUPLICATE");
      throw e;
    }

    // 名前は個人情報ではない(種類の名前)。
    await writeAuditLog({
      userId: session.id,
      action: "doc_kind_create",
      targetTable: "attachment_doc_kinds",
      targetId: created.id,
      detail: { code: created.code, stage: created.stage, name: created.name, result: "created" },
    });
    return NextResponse.json({ kind: created }, { status: 201, headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}
