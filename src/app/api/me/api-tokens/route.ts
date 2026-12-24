/**
 * 自分の API トークン(2026-12-25 発注者・iPhone のショートカットから間取り図を送る)。
 * GET  一覧(値そのものは返さない=頭の数文字だけ)。
 * POST { name, currentPassword } 発行。**値はこの応答で1回だけ**返す(二度と出せない)。
 *      今のパスワードを確かめる(古いログインのままトークンを作らせない・@codex #911 P2)。
 *
 * 権限は「ログインしていること」だけ(自分のトークンなので)。トークンは持ち主の権限で動く。
 * ⚠ここはログインの cookie で入る道。トークンでは入れない(トークンでトークンを増やさせない)。
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, getApiSession, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import {
  API_TOKEN_SELECT,
  assertActiveTokenRoom,
  lockOwnerAndVerifyPassword,
  newApiTokenValue,
  toApiTokenDto,
} from "@/lib/api-token/server";
import { normalizeApiTokenName } from "@/lib/api-token/token";

const NO_STORE = { "Cache-Control": "no-store" };
const createSchema = z.object({ name: z.unknown(), currentPassword: z.string().max(200) }).strict();

function noStore<T extends Response>(res: T): T {
  for (const [k, v] of Object.entries(NO_STORE)) res.headers.set(k, v);
  return res;
}

export async function GET() {
  try {
    const session = await getApiSession();
    const rows = await prisma.apiToken.findMany({
      where: { userId: session.id },
      select: API_TOKEN_SELECT,
      orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }],
    });
    return noStore(apiResponse({ data: rows.map(toApiTokenDto) }));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getApiSession();
    const body = createSchema.parse(await parseJsonBody(request));
    const name = normalizeApiTokenName(body.name);
    if (!name) throw new ApiError(422, "名前を1〜40文字で入れてください", "VALIDATION_ERROR");
    const fresh = newApiTokenValue();
    const row = await prisma.$transaction(async (tx) => {
      await lockOwnerAndVerifyPassword(tx, session.id, body.currentPassword);
      await assertActiveTokenRoom(tx, session.id);
      return tx.apiToken.create({
        data: { userId: session.id, name, tokenHash: fresh.tokenHash, tokenPrefix: fresh.tokenPrefix },
        select: API_TOKEN_SELECT,
      });
    });
    await writeAuditLog({ userId: session.id, action: "api_token_create", targetTable: "api_tokens", targetId: row.id });
    return noStore(apiResponse({ data: { token: toApiTokenDto(row), value: fresh.value } }, 201));
  } catch (error) {
    return handleApiError(error);
  }
}
