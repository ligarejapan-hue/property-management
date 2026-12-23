import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions, handleApiError, apiResponse } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { isPropertyScopedRole } from "@/lib/property-access";
import { containsVariants } from "@/lib/notation";
import { isSimilarSearchable, pickSimilarProperties, similarSearchPrefix } from "@/lib/properties/similar-properties";

/** DB から広めに取る候補の数(最終の判定は pickSimilarProperties)。貼り付けて物件化の住所の候補と同じ。 */
const SIMILAR_CANDIDATE_FETCH_LIMIT = 300;

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");

// ---------- POST /api/properties/similar ----------
// 物件の新規登録の小窓で「似た物件がすでにあります」と知らせる(画面の動きの改善 M65・2026-12-24)。
// - 打った住所が URL・ログに残らないよう POST + body。
// - 物件を見る権限(property:read)が無い人には何も返さない(物件一覧の候補と同じ)。
// - 現地担当は、自分が作った・担当の物件の中だけで探す(候補を取る時点で絞る=担当外の物件で上限が埋まらない)。
//   見られない物件は似ていても出さず、「ほかにある」ことも知らせない。アーカイブした物件は出さない。
// - 返すのは 物件の番号・住所・地番・建物名・部屋番号 だけ(所有者は読まない・探さない)。
// - 打つたびの読み取りなので操作の記録(AuditLog)は残さない(物件一覧の候補と同じ)。
export async function POST(request: NextRequest) {
  try {
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);
    if (!hasPermission(perms, "property", "read")) {
      return apiResponse({ data: [] });
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const draft = {
      address: str(body.address, 300).trim(),
      lotNumber: str(body.lotNumber, 100) || null,
      roomNo: str(body.roomNo, 50) || null,
    };
    // 町名まで(都道府県・番地を除く)で広めに取る。取れなければ探さない(@codex #897 P2)。
    const prefix = isSimilarSearchable(draft.address) ? similarSearchPrefix(draft.address) : null;
    if (prefix === null) {
      return apiResponse({ data: [] });
    }

    const scope = isPropertyScopedRole(session.role)
      ? [{ OR: [{ createdBy: session.id }, { assignedTo: session.id }] }]
      : [];
    const rows = await prisma.property.findMany({
      where: {
        isArchived: false,
        // ケ・ヶの書き方の違いも拾う(物件一覧の候補と同じ containsVariants)。
        AND: [...scope, { OR: containsVariants("address", prefix) }],
      },
      select: { id: true, address: true, lotNumber: true, buildingName: true, roomNo: true },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      take: SIMILAR_CANDIDATE_FETCH_LIMIT,
    });

    const data = pickSimilarProperties(draft, rows).map((r) => ({
      id: r.id,
      address: r.address,
      lotNumber: r.lotNumber,
      buildingName: r.buildingName,
      roomNo: r.roomNo,
    }));
    return apiResponse({ data });
  } catch (error) {
    return handleApiError(error);
  }
}
