import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, getApiSession, getUserPermissions, handleApiError } from "@/lib/api-helpers";
import { canManageDocKinds } from "@/lib/doc-classify/doc-kind-access";

// ---------- GET /api/admin/doc-kinds  作った種類ごとの使われている件数(管理者だけ・2026-12-11 発注者) ----------
// 管理 → 添付ファイルの種類の画面が「削除」ボタンを出すかを決めるのに使う(0件の種類だけ出す)。
// 数え方は DELETE /api/admin/doc-kinds/:id と同じ: 添付はゴミ箱の分・物件以外に付いた分も数える、受け取り箱も数える。
// ⚠ここは表示の目安。消すときはサーバーがロックの下で数え直す(0件でなければ 409)。
// 返すのは種類の id ごとの件数だけ(ファイル名・物件は返さない)。

const NO_STORE = { "Cache-Control": "no-store" };

export interface DocKindUsage {
  attachments: number;
  inbox: number;
}

export async function GET() {
  try {
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);
    if (!canManageDocKinds(perms)) {
      throw new ApiError(403, "添付ファイルの種類を直すのは管理者だけです", "FORBIDDEN");
    }
    const kinds = await prisma.attachmentDocKind.findMany({ select: { id: true, code: true } });
    const codes = kinds.map((k) => k.code);
    const [attachments, inbox] =
      codes.length === 0
        ? [[], []]
        : await Promise.all([
            prisma.attachment.groupBy({ by: ["docKind"], where: { docKind: { in: codes } }, _count: { _all: true } }),
            prisma.reportInboxItem.groupBy({ by: ["docKind"], where: { docKind: { in: codes } }, _count: { _all: true } }),
          ]);
    const countOf = (rows: { docKind: string | null; _count: { _all: number } }[], code: string) =>
      rows.find((r) => r.docKind === code)?._count._all ?? 0;
    const usage: Record<string, DocKindUsage> = {};
    for (const k of kinds) {
      usage[k.id] = { attachments: countOf(attachments, k.code), inbox: countOf(inbox, k.code) };
    }
    return NextResponse.json({ usage }, { headers: NO_STORE });
  } catch (error) {
    return handleApiError(error);
  }
}
