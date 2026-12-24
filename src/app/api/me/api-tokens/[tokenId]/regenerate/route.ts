/**
 * 自分の API トークンを作り直す(2026-12-25 発注者)。
 * POST { currentPassword } 値を新しくする(前の値はすぐ使えなくなる)。無効にしたものも、作り直すとまた使える。
 *      今のパスワードを確かめる(古いログインのままトークンを作らせない・@codex #911 P2)。
 *      **新しい値はこの応答で1回だけ**返す。
 *
 * ほかの人のトークンは 404。ログインの cookie で入る道(トークンでは入れない)。
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, getApiSession, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import {
  API_TOKEN_SELECT,
  assertActiveTokenRoom,
  findOwnApiToken,
  lockOwnerAndVerifyPassword,
  newApiTokenValue,
  toApiTokenDto,
} from "@/lib/api-token/server";
import { isUuid } from "@/lib/rooms/server";

type Ctx = { params: Promise<{ tokenId: string }> };
const NO_STORE = { "Cache-Control": "no-store" };
const bodySchema = z.object({ currentPassword: z.string().max(200) }).strict();

export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const session = await getApiSession();
    const { tokenId } = await params;
    if (!isUuid(tokenId)) throw new ApiError(404, "トークンが見つかりません", "NOT_FOUND");
    const body = bodySchema.parse(await parseJsonBody(request));
    const fresh = newApiTokenValue();
    const { row, wasRevoked } = await prisma.$transaction(async (tx) => {
      // ほかの人のトークンなら、パスワードを数える前に 404(有無を漏らさない・回数を減らさない)。
      await findOwnApiToken(tx, session.id, tokenId);
      // 持ち主の行を押さえて今のパスワードを確かめてから、上限を数える(行き違いで上限を超えない)。
      await lockOwnerAndVerifyPassword(tx, session.id, body.currentPassword);
      await assertActiveTokenRoom(tx, session.id, tokenId);
      // 押さえたあとに読み直す(押さえる前に無効にされていたかもしれない)。
      const current = await findOwnApiToken(tx, session.id, tokenId);
      const updated = await tx.apiToken.update({
        where: { id: tokenId },
        data: { tokenHash: fresh.tokenHash, tokenPrefix: fresh.tokenPrefix, revokedAt: null, lastUsedAt: null },
        select: API_TOKEN_SELECT,
      });
      return { row: updated, wasRevoked: current.revokedAt !== null };
    });
    await writeAuditLog({
      userId: session.id, action: "api_token_regenerate", targetTable: "api_tokens", targetId: row.id,
      detail: { wasRevoked },
    });
    const res = apiResponse({ data: { token: toApiTokenDto(row), value: fresh.value } });
    for (const [k, v] of Object.entries(NO_STORE)) res.headers.set(k, v);
    return res;
  } catch (error) {
    return handleApiError(error);
  }
}
