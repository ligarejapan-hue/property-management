import { NextRequest } from "next/server";
import { z } from "zod";
import { hashSync } from "bcryptjs";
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
import { checkUserUpdateGuard } from "@/lib/admin-user-rules";
import { revokeAllApiTokensOfUser } from "@/lib/api-token/revoke";

// ---------- GET /api/admin/users/:id ----------

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);

    if (!hasPermission(perms, "user_management", "read")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }

    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        lastLoginAt: true,
        loginFailedCount: true,
        lockedUntil: true,
        mustChangePassword: true,
        totpEnabled: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!user) {
      throw new ApiError(404, "ユーザーが見つかりません", "NOT_FOUND");
    }

    return apiResponse(user);
  } catch (error) {
    return handleApiError(error);
  }
}

// ---------- PATCH /api/admin/users/:id ----------

const updateUserSchema = z.object({
  name: z.string().trim().min(1, "名前は必須です").optional(),
  email: z.string().trim().email("メールアドレスの形式が正しくありません").optional(),
  role: z.enum(["admin", "office_staff", "field_staff"]).optional(),
  isActive: z.boolean().optional(),
  mustChangePassword: z.boolean().optional(),
  // Unlock: reset loginFailedCount and lockedUntil
  unlock: z.boolean().optional(),
  // 有効に戻すときの初期パスワード(reset-password と同じ決まり)
  newPassword: z.string().min(8, "パスワードは8文字以上です").max(128).optional(),
});

// 有効な管理者を減らす変更を1つずつ通すための鍵(ほかの用途と重ならない固定の名前)
const ADMIN_GUARD_LOCK_KEY = "admin-users:active-admin-guard";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);

    if (!hasPermission(perms, "user_management", "write")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }

    const existing = await prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });

    if (!existing) {
      throw new ApiError(404, "ユーザーが見つかりません", "NOT_FOUND");
    }

    const body = await request.json();
    const data = updateUserSchema.parse(body);

    // 自分の無効化・自分の役割の変更を止める(一覧の「編集」で役割を変えられるようにしたため・2026-10-23)。
    // 有効な管理者が0人になる変更は、下の書き込みの中で鍵を取ってから数えて止める。
    const selfGuard = checkUserUpdateGuard({
      isSelf: id === session.id,
      existing,
      next: { role: data.role, isActive: data.isActive },
      otherActiveAdmins: 1,
    });
    if (selfGuard) throw new ApiError(selfGuard.status, selfGuard.message, selfGuard.code);
    const touchesAdmin =
      existing.role === "admin" &&
      existing.isActive &&
      ((data.role !== undefined && data.role !== "admin") || data.isActive === false);

    // Check email uniqueness if changed
    if (data.email && data.email !== existing.email) {
      const dup = await prisma.user.findUnique({
        where: { email: data.email },
        select: { id: true },
      });
      if (dup) {
        throw new ApiError(409, "このメールアドレスは既に使用されています", "CONFLICT");
      }
    }

    const updateData: Record<string, unknown> = {};
    if (data.name !== undefined) updateData.name = data.name;
    if (data.email !== undefined) updateData.email = data.email;
    if (data.role !== undefined) updateData.role = data.role;
    if (data.isActive !== undefined) updateData.isActive = data.isActive;
    if (data.mustChangePassword !== undefined)
      updateData.mustChangePassword = data.mustChangePassword;
    if (data.unlock) {
      updateData.loginFailedCount = 0;
      updateData.lockedUntil = null;
    }
    // 有効に戻すときの初期パスワード。有効化と同じ1回の書き込みで入れる
    // =古いパスワードで入れる間を作らない(@review P2)。初回ログインで変更を求める。
    if (data.newPassword !== undefined) {
      updateData.passwordHash = hashSync(data.newPassword, 10);
      updateData.mustChangePassword = true;
      updateData.loginFailedCount = 0;
      updateData.lockedUntil = null;
    }

    const select = {
      id: true,
      email: true,
      name: true,
      role: true,
      isActive: true,
      lastLoginAt: true,
      loginFailedCount: true,
      lockedUntil: true,
      mustChangePassword: true,
      createdAt: true,
      updatedAt: true,
    } as const;

    // パスワードを決め直す・利用者を止めるときは、その人の API トークンも全部無効にする
    // (同じ取引で・2026-12-25)。止めた人を有効に戻しても、前のトークンは生き返らない。
    const revokeTokens = data.newPassword !== undefined || data.isActive === false;
    const user = touchesAdmin
      ? // 有効な管理者を減らす変更は、全員共通の鍵を取ってから数えて書く
        // =2人が同時にお互いを外して0人になるのを防ぐ(@review P2)。
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ADMIN_GUARD_LOCK_KEY})::bigint)`;
          const otherActiveAdmins = await tx.user.count({
            where: { role: "admin", isActive: true, id: { not: id } },
          });
          const guard = checkUserUpdateGuard({
            isSelf: id === session.id,
            existing,
            next: { role: data.role, isActive: data.isActive },
            otherActiveAdmins,
          });
          if (guard) throw new ApiError(guard.status, guard.message, guard.code);
          const updated = await tx.user.update({ where: { id }, data: updateData, select });
          if (revokeTokens) await revokeAllApiTokensOfUser(tx, id);
          return updated;
        })
      : revokeTokens
        ? await prisma.$transaction(async (tx) => {
            const updated = await tx.user.update({ where: { id }, data: updateData, select });
            await revokeAllApiTokensOfUser(tx, id);
            return updated;
          })
        : await prisma.user.update({ where: { id }, data: updateData, select });

    // Log permission change if role changed
    if (data.role && data.role !== existing.role) {
      await prisma.permissionChangeLog.create({
        data: {
          targetUserId: id,
          changedBy: session.id,
          changeType: "role_change",
          oldValue: { role: existing.role },
          newValue: { role: data.role },
        },
      });
    }

    const changedFields = Object.keys(updateData).map((k) => (k === "passwordHash" ? "password" : k));
    await writeAuditLog({
      userId: session.id,
      action: data.isActive === false
        ? "user_deactivate"
        : data.isActive === true && !existing.isActive
          ? "user_reactivate"
          : "user_update",
      targetTable: "users",
      targetId: id,
      detail: { changedFields },
    });

    return apiResponse(user);
  } catch (error) {
    return handleApiError(error);
  }
}

// ---------- DELETE /api/admin/users/:id ----------

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);

    if (!hasPermission(perms, "user_management", "write")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }

    if (id === session.id) {
      throw new ApiError(400, "自分自身を削除できません", "SELF_DELETE");
    }

    const target = await prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });

    if (!target) {
      throw new ApiError(404, "ユーザーが見つかりません", "NOT_FOUND");
    }

    if (target.role === "admin") {
      const remainingAdmins = await prisma.user.count({
        where: { role: "admin", isActive: true, id: { not: id } },
      });
      if (remainingAdmins === 0) {
        throw new ApiError(
          400,
          "最後の管理者は削除できません",
          "LAST_ADMIN",
        );
      }
    }

    try {
      await prisma.user.delete({ where: { id } });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === "P2003" || code === "P2014") {
        throw new ApiError(
          409,
          "このユーザーは他のデータから参照されているため削除できません。無効化をご利用ください。",
          "FK_CONSTRAINT",
        );
      }
      throw err;
    }

    await writeAuditLog({
      userId: session.id,
      action: "user_delete",
      targetTable: "users",
      targetId: id,
      detail: { email: target.email, role: target.role },
    });

    return apiResponse({ message: "ユーザーを削除しました" });
  } catch (error) {
    return handleApiError(error);
  }
}
