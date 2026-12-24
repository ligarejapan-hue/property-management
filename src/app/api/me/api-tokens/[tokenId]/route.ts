/**
 * 自分の API トークン1つ(2026-12-25 発注者)。
 * PATCH  { name } 名前を変える(値は変わらない)。
 * DELETE 無効にする(行は残す=いつ使われたかを残す。もう一度使うときは「作り直す」)。
 *
 * ほかの人のトークンは 404(有無を漏らさない)。ログインの cookie で入る道(トークンでは入れない)。
 */
import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, getApiSession, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { API_TOKEN_SELECT, findOwnApiToken, toApiTokenDto } from "@/lib/api-token/server";
import { normalizeApiTokenName } from "@/lib/api-token/token";
import { isUuid } from "@/lib/rooms/server";

type Ctx = { params: Promise<{ tokenId: string }> };
const NO_STORE = { "Cache-Control": "no-store" };
const patchSchema = z.object({ name: z.unknown() }).strict();

function noStore<T extends Response>(res: T): T {
  for (const [k, v] of Object.entries(NO_STORE)) res.headers.set(k, v);
  return res;
}

function notFound(): ApiError {
  return new ApiError(404, "トークンが見つかりません", "NOT_FOUND");
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  try {
    const session = await getApiSession();
    const { tokenId } = await params;
    if (!isUuid(tokenId)) throw notFound();
    const body = patchSchema.parse(await parseJsonBody(request));
    const name = normalizeApiTokenName(body.name);
    if (!name) throw new ApiError(422, "名前を1〜40文字で入れてください", "VALIDATION_ERROR");
    const row = await prisma.$transaction(async (tx) => {
      await findOwnApiToken(tx, session.id, tokenId);
      return tx.apiToken.update({ where: { id: tokenId }, data: { name }, select: API_TOKEN_SELECT });
    });
    await writeAuditLog({ userId: session.id, action: "api_token_rename", targetTable: "api_tokens", targetId: row.id });
    return noStore(apiResponse({ data: toApiTokenDto(row) }));
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  try {
    const session = await getApiSession();
    const { tokenId } = await params;
    if (!isUuid(tokenId)) throw notFound();
    const { row, changed } = await prisma.$transaction(async (tx) => {
      const current = await findOwnApiToken(tx, session.id, tokenId);
      // 無効にしたものをもう一度無効にしても、日時は変えない(いつ止めたかを残す)。
      if (current.revokedAt) return { row: current, changed: false };
      const updated = await tx.apiToken.update({
        where: { id: tokenId },
        data: { revokedAt: new Date() },
        select: API_TOKEN_SELECT,
      });
      return { row: updated, changed: true };
    });
    if (changed) {
      await writeAuditLog({ userId: session.id, action: "api_token_revoke", targetTable: "api_tokens", targetId: row.id });
    }
    return noStore(apiResponse({ data: toApiTokenDto(row) }));
  } catch (error) {
    return handleApiError(error);
  }
}
