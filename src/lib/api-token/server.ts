/**
 * 個人ごとの API トークン(サーバー側・2026-12-25 発注者)。
 *
 * - 持ち主だけが一覧・発行・名前の変更・作り直し・無効化をできる(/api/me/api-tokens)。
 * - トークンで入れるのは、iPhone のショートカット用の API だけ(resolveApiTokenSession を呼ぶ道)。
 *   ほかの API はこれまでどおりログインの cookie だけ。
 * - 持ち主の権限で動く(トークンに別の権限は持たせない)。持ち主が止められた(isActive=false)ら使えない。
 */
import { compare } from "bcryptjs";
import type { Prisma } from "@/generated/prisma";
import prisma from "@/lib/prisma";
import { ApiError, type ApiSession } from "@/lib/api-helpers";
import { clientRateKey, createRateLimiter } from "@/lib/public-rate-limit";
import { takeSelfPasswordAttempt } from "@/lib/self-password-attempts";
import {
  MAX_ACTIVE_API_TOKENS_PER_USER,
  apiTokenDisplayPrefix,
  generateApiToken,
  hashApiToken,
  parseBearerToken,
} from "./token";

export const API_TOKEN_SELECT = {
  id: true,
  name: true,
  tokenPrefix: true,
  lastUsedAt: true,
  revokedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.ApiTokenSelect;

export interface ApiTokenDto {
  id: string;
  name: string;
  tokenPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type ApiTokenRow = Prisma.ApiTokenGetPayload<{ select: typeof API_TOKEN_SELECT }>;

export function toApiTokenDto(row: ApiTokenRow): ApiTokenDto {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 新しい値と、DB に置く2つの値。 */
export function newApiTokenValue(): { value: string; tokenHash: string; tokenPrefix: string } {
  const value = generateApiToken();
  return { value, tokenHash: hashApiToken(value), tokenPrefix: apiTokenDisplayPrefix(value) };
}

/**
 * 発行・作り直しの前に、持ち主の行を押さえて**今のパスワード**を確かめる(2026-12-25 @codex #911 P2)。
 *
 * ログインの続きはパスワードが変わってもすぐには切れない(数分おきに確かめる=auth.ts)。
 * その間に古いログインでトークンを作られると、パスワードを変えても生き残る。
 * → 行を押さえてから読んだ今のパスワードと照合する。パスワードの変更(と全トークンの無効化)が
 *   先に終わっていれば、古いパスワードでは通らない。止められた人も通さない。
 * 照合の前に1回分を数える(本人ごとに30分で5回まで・パスワード変更と同じ数え)。
 */
export async function lockOwnerAndVerifyPassword(
  tx: Prisma.TransactionClient,
  userId: string,
  currentPassword: string,
): Promise<void> {
  const rows = await tx.$queryRaw<{ is_active: boolean; password_hash: string }[]>`
    SELECT is_active, password_hash FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  const user = rows[0];
  if (!user || !user.is_active) {
    throw new ApiError(401, "ログインし直してください", "UNAUTHORIZED");
  }
  if (!takeSelfPasswordAttempt(userId)) {
    throw new ApiError(
      429,
      "パスワードを試した回数が多いため、しばらく発行できません。30分ほどおいてからお試しください",
      "TOO_MANY_ATTEMPTS",
    );
  }
  if (!currentPassword || !(await compare(currentPassword, user.password_hash))) {
    throw new ApiError(400, "今のパスワードが正しくありません", "INVALID_CURRENT_PASSWORD");
  }
}

/**
 * 使えるトークンの数を確かめる(同時に2つ押されても上限を超えない)。
 * ⚠先に lockOwnerAndVerifyPassword で持ち主の行を押さえてから呼ぶ。
 * exceptId: 作り直しで、その行自身は数えない。
 */
export async function assertActiveTokenRoom(
  tx: Prisma.TransactionClient,
  userId: string,
  exceptId?: string,
): Promise<void> {
  const active = await tx.apiToken.count({
    where: { userId, revokedAt: null, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
  });
  if (active >= MAX_ACTIVE_API_TOKENS_PER_USER) {
    throw new ApiError(
      409,
      `使えるトークンは1人 ${MAX_ACTIVE_API_TOKENS_PER_USER} 個までです。使わないものを無効にしてください`,
      "API_TOKEN_LIMIT",
    );
  }
}

/** 自分のトークンを1つ引く。ほかの人のもの・無いものは 404(有無を漏らさない)。 */
export async function findOwnApiToken(
  tx: Prisma.TransactionClient,
  userId: string,
  id: string,
): Promise<ApiTokenRow> {
  const row = await tx.apiToken.findFirst({ where: { id, userId }, select: API_TOKEN_SELECT });
  if (!row) throw new ApiError(404, "トークンが見つかりません", "NOT_FOUND");
  return row;
}

// ---------- トークンで入る ----------

/** 間違ったトークンを送ってきた回数の上限(送り元ごと・10分に10回)。総当たりを遅くする。 */
const badTokenLimiter = createRateLimiter({ limit: 10, windowMs: 10 * 60 * 1000 }, { maxKeys: 10_000, onOverflow: "deny" });
/** 最後に使った日時は、1分より古いときだけ書き直す(毎回書かない)。 */
const LAST_USED_WRITE_INTERVAL_MS = 60 * 1000;

const UNAUTHORIZED_MESSAGE = "トークンが正しくありません。設定 > API トークン で確かめてください";

/**
 * `Authorization: Bearer <トークン>` から持ち主を決める。
 * - 見出しが無い・形が違う・DB に無い・無効にした・持ち主が止められた → 401(どれかは言わない)。
 * - 間違いが続いた送り元は 429(正しいトークンでも、しばらく待ってもらう)。
 */
export async function resolveApiTokenSession(headers: Headers, now: Date = new Date()): Promise<ApiSession> {
  const ipKey = clientRateKey(headers);
  if (!badTokenLimiter.wouldAllow(ipKey, now.getTime())) {
    throw new ApiError(429, "トークンの間違いが続いたため、しばらく受け付けません。10分ほど待ってから送ってください", "TOO_MANY_ATTEMPTS");
  }
  const value = parseBearerToken(headers.get("authorization"));
  const row = value
    ? await prisma.apiToken.findUnique({
        where: { tokenHash: hashApiToken(value) },
        select: {
          id: true,
          revokedAt: true,
          lastUsedAt: true,
          user: { select: { id: true, email: true, name: true, role: true, isActive: true } },
        },
      })
    : null;
  if (!row || row.revokedAt || !row.user.isActive) {
    badTokenLimiter.hit(ipKey, now.getTime());
    throw new ApiError(401, UNAUTHORIZED_MESSAGE, "UNAUTHORIZED");
  }
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_WRITE_INTERVAL_MS) {
    // 失敗しても入れることは変えない(記録だけ)。
    await prisma.apiToken.update({ where: { id: row.id }, data: { lastUsedAt: now } }).catch(() => undefined);
  }
  return { id: row.user.id, email: row.user.email, name: row.user.name, role: row.user.role };
}
