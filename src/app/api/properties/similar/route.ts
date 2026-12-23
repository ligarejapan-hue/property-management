import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { getApiSession, getUserPermissions, handleApiError, apiResponse } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { isPropertyScopedRole } from "@/lib/property-access";
import { containsVariants } from "@/lib/notation";
import {
  isSimilarSearchable,
  pickSimilarProperties,
  similarSearchPrefix,
  SIMILAR_PROPERTY_LIMIT,
  type SimilarPropertyCandidate,
} from "@/lib/properties/similar-properties";

/** DB から1回に取る候補の数(最終の判定は pickSimilarProperties)。 */
export const SIMILAR_CANDIDATE_PAGE_SIZE = 300;
/**
 * 何回まで続けて取るか(同じ町名の物件が多いとき・@codex #897 P2)。1回目だけで打ち切ると、
 * 新しく更新された別の番地の物件で埋まり、古い同じ住所の物件が知らせから漏れる。
 * 打つたびの問い合わせなので上限を置く(300×20=6,000件)。
 */
export const SIMILAR_CANDIDATE_MAX_PAGES = 20;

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
    const where = {
      isArchived: false,
      // ケ・ヶの書き方の違いも拾う(物件一覧の候補と同じ containsVariants)。
      AND: [...scope, { OR: containsVariants("address", prefix) }],
    };
    // 似た物件が3件そろうか、候補が尽きるまで続けて取る(並びは更新の新しい順で固定)。
    const matched: SimilarPropertyCandidate[] = [];
    for (let page = 0; page < SIMILAR_CANDIDATE_MAX_PAGES && matched.length < SIMILAR_PROPERTY_LIMIT; page++) {
      const rows = await prisma.property.findMany({
        where,
        select: { id: true, address: true, lotNumber: true, buildingName: true, roomNo: true },
        orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
        skip: page * SIMILAR_CANDIDATE_PAGE_SIZE,
        take: SIMILAR_CANDIDATE_PAGE_SIZE,
      });
      matched.push(...pickSimilarProperties(draft, rows, SIMILAR_PROPERTY_LIMIT - matched.length));
      if (rows.length < SIMILAR_CANDIDATE_PAGE_SIZE) break;
    }

    const data = matched.map((r) => ({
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
