import { assertNoAgentNameOwnersForDmSend, assertOwnersForDmSend } from "@/lib/dm-owner-judge/guard";
import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import {
  getApiSession,
  getUserPermissions,
  ApiError,
  handleApiError,
  apiResponse,
} from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { hasPermission } from "@/lib/permissions";
import { recordChanges, PROPERTY_TRACKED_FIELDS } from "@/lib/change-log";
import { CASE_STATUS_VALUES } from "@/lib/property-types";
import { syncDealFromCaseStatus } from "@/lib/deals/status-link";
import { syncDealScheduleAfterCaseStatus } from "@/lib/deals/schedule-sync";
import { lockPropertyRow } from "@/lib/property-record-guard";

const bulkUpdateSchema = z.object({
  propertyIds: z
    .array(z.string().uuid())
    .min(1, "物件IDを1つ以上指定してください")
    .max(100, "一度に更新できるのは100件までです"),
  updates: z.object({
    caseStatus: z.enum(CASE_STATUS_VALUES).optional(),
    registryStatus: z
      .enum(["unconfirmed", "scheduled", "obtained"])
      .optional(),
    dmStatus: z.enum(["send", "hold", "no_send"]).optional(),
    assignedTo: z.string().uuid().optional().nullable(),
  }),
});

// ---------- POST /api/properties/bulk-update ----------

export async function POST(request: NextRequest) {
  try {
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);

    if (!hasPermission(perms, "property", "write")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }

    const body = await request.json();
    const { propertyIds, updates } = bulkUpdateSchema.parse(body);

    // Validate that at least one field is being updated
    const updateFields = Object.fromEntries(
      Object.entries(updates).filter(([, v]) => v !== undefined),
    );
    if (Object.keys(updateFields).length === 0) {
      throw new ApiError(422, "更新フィールドを指定してください", "VALIDATION_ERROR");
    }

    // Build where clause — field_staff can only update their own properties
    const baseWhere: Record<string, unknown> = { id: { in: propertyIds } };
    if (session.role === "field_staff") {
      baseWhere.OR = [
        { createdBy: session.id },
        { assignedTo: session.id },
      ];
    }

    // Fetch current values for change logging.
    // ChangeLog に必要なのは id（targetId / accessibleIds）と、更新され得る
    // 追跡対象列だけ。recordChanges は newValues に含まれる tracked field の
    // oldValues[field] しか参照しないため、bulkUpdateSchema.updates で更新可能な
    // 4 列（caseStatus / registryStatus / dmStatus / assignedTo・いずれも
    // PROPERTY_TRACKED_FIELDS に含まれる）+ id のみを select する。
    // ⚠ bulkUpdateSchema.updates に列を追加した場合はこの select も同期すること
    //   （未 select の更新列は oldValue が誤って null 記録される）。
    const currentProperties = await prisma.property.findMany({
      where: baseWhere,
      select: {
        id: true,
        caseStatus: true,
        registryStatus: true,
        dmStatus: true,
        assignedTo: true,
      },
    });

    if (currentProperties.length === 0) {
      throw new ApiError(404, "対象物件が見つかりません", "NOT_FOUND");
    }

    // Perform bulk update (only on accessible properties)
    const accessibleIds = currentProperties.map((p) => p.id);
    // 所有者が入っていない物件は送付可にできない(2026-11-14 発注者)。1件でもあれば全体を断る。
    if (updateFields.dmStatus === "send") {
      await assertOwnersForDmSend(prisma, accessibleIds);
      // 業者の名簿と同じ名前の所有者がいる物件も送付可にできない(2026-11-16 発注者)。
      await assertNoAgentNameOwnersForDmSend(prisma, accessibleIds);
    }
    const result = await prisma.property.updateMany({
      where: { id: { in: accessibleIds } },
      data: {
        ...updateFields,
        // 人が DM判断を選んだら所有者待ちの印を下ろす(自動の仕分けで上書きしない・@codex #728)
        ...(updateFields.dmStatus !== undefined ? { dmOwnerPending: false } : {}),
        version: { increment: 1 },
      },
    });

    // Record change logs for each property.
    // 直列 await ループだと対象件数（最大100）分だけ changeLog 書込が逐次往復し
    // レイテンシが積み上がるため、Promise.all で並行ディスパッチする。
    // recordChanges は内部で per-property に createMany + try/catch するため、
    // 失敗粒度（1物件分が失敗しても他は記録される）・記録内容・署名・共通仕様は
    // 従来どおり不変（単一 createMany への統合は失敗粒度を変えるため行わない）。
    await Promise.all(
      currentProperties.map((current) =>
        recordChanges({
          targetTable: "properties",
          targetId: current.id,
          changedBy: session.id,
          oldValues: current as unknown as Record<string, unknown>,
          newValues: updateFields as Record<string, unknown>,
          trackedFields: PROPERTY_TRACKED_FIELDS,
          source: "manual",
        }),
      ),
    );

    // 案件ステータスを変えた物件は、取引の状態もそろえる(lib/deals/status-link.ts)。
    // 物件の更新は確定済みなので、そろえられなくても一括変更そのものは失敗にしない。
    if (updateFields.caseStatus !== undefined) {
      const changedIds = currentProperties.filter((p) => p.caseStatus !== updateFields.caseStatus).map((p) => p.id);
      const linked = changedIds.length === 0 ? [] : await prisma.deal.findMany({
        where: { propertyId: { in: changedIds } },
        select: { propertyId: true },
        distinct: ["propertyId"],
      });
      for (const { propertyId } of linked) {
        if (!propertyId) continue;
        const change = await prisma.$transaction(async (tx) => {
          await lockPropertyRow(tx, propertyId);
          return syncDealFromCaseStatus(tx, { propertyId, changedBy: session.id });
        }).catch((e) => {
          console.error("[bulk-update] 取引の状態をそろえられませんでした", propertyId, e);
          return null;
        });
        await syncDealScheduleAfterCaseStatus(change, session.id);
      }
    }

    await writeAuditLog({
      userId: session.id,
      action: "bulk_update",
      targetTable: "properties",
      detail: {
        propertyIds,
        updatedFields: Object.keys(updateFields),
        count: result.count,
        // 変更後の値(2026-12-09)。入るのは決まった選択肢の値と担当者の id だけ(氏名・住所・物件名は入れない)。
        values: updateFields,
      },
    });

    return apiResponse({
      message: `${result.count} 件の物件を更新しました`,
      updatedCount: result.count,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
