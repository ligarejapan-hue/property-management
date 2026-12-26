/**
 * iPhone のショートカット用の API の返事の共通の形(2026-12-25 発注者・実機)。
 *
 * iPhone のショートカットは、返事に無いキーを読むと「キーパスを評価できませんでした」で止まる。
 * そこで、成功でも失敗でも、ショートカットが読むキーは必ず一番上に置く:
 *   - message: 通知にそのまま出せる1行(失敗のときは理由の文)
 *   - url:     物件の「間取り・3D」タブ(失敗のときは空)
 *   - menu:    「リストから選択」に入れる辞書(一覧を返す道だけ。失敗のときは「理由の文 → 空」の1行)
 */
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { handleApiError } from "@/lib/api-helpers";
import { MAIL_CONFIG_ID } from "@/lib/mail/mail-config";
import { shortcutErrorMenu } from "./shortcut";

const FALLBACK_MESSAGE = "送れませんでした。もう一度お試しください";

/** アプリの入口(メール設定の「アプリの URL」→ NEXTAUTH_URL)。読めなければ null。 */
export async function shortcutAppBaseUrl(): Promise<string | null> {
  try {
    const row = await prisma.mailConfig.findUnique({ where: { id: MAIL_CONFIG_ID }, select: { appBaseUrl: true } });
    if (row?.appBaseUrl && row.appBaseUrl.trim() !== "") return row.appBaseUrl;
  } catch {
    // 読めなくても登録は成功させる(URL は道だけになる)
  }
  return process.env.NEXTAUTH_URL ?? null;
}

/**
 * 失敗の返事にも、一番上に message(理由の文)と url(空)を足す。status と Retry-After はそのまま。
 * withMenu=一覧を返す道: menu に「理由の文 → 空」の1行を入れる(選んでも、送るときに止まる)。
 */
export async function shortcutErrorResponse(error: unknown, opts: { withMenu?: boolean } = {}): Promise<NextResponse> {
  const res = handleApiError(error);
  const body: unknown = await res.json().catch(() => null);
  const obj = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const inner = obj.error && typeof obj.error === "object" ? (obj.error as { message?: unknown }) : undefined;
  const message = typeof inner?.message === "string" && inner.message !== "" ? inner.message : FALLBACK_MESSAGE;
  const out = NextResponse.json(
    { ...obj, message, url: "", ...(opts.withMenu ? { data: [], menu: shortcutErrorMenu(message) } : {}) },
    { status: res.status },
  );
  const retryAfter = res.headers.get("Retry-After");
  if (retryAfter) out.headers.set("Retry-After", retryAfter);
  out.headers.set("Cache-Control", "no-store");
  return out;
}
