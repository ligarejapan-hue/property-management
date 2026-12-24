/**
 * パスワードが変わった・利用者を止めたときに、その人の API トークンを全部無効にする(2026-12-25)。
 *
 * ログインの続き(セッション)はパスワードが変わると切れる(auth.ts の pwv)。トークンも同じにそろえる
 * =パスワードを盗まれて変えたのに、前に作られたトークンで入れ続ける、を起こさない。
 * 止めた利用者を有効に戻しても、前のトークンは生き返らない(作り直してもらう)。
 * ⚠パスワードを書き換えるのと**同じ取引の中**で呼ぶ(片方だけ書かれる間を作らない)。
 */
import type { Prisma } from "@/generated/prisma";

export async function revokeAllApiTokensOfUser(
  tx: Prisma.TransactionClient,
  userId: string,
  now: Date = new Date(),
): Promise<number> {
  const r = await tx.apiToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
  return r.count;
}
