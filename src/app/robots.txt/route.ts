import { NextResponse } from "next/server";
import { loadRobotsTxt } from "@/lib/sale-dm-letter/lp-search-routes";

/**
 * robots.txt(2026-12-07 発注者・検索に載せる公開LP)。認証不要(proxy.ts の PUBLIC_EXACT_PATHS)。
 *  - 何も禁止しない(今の「robots.txt が無い=全部許可」と同じ扱い)+Sitemap の行。/t/ などは各ページの noindex のまま。
 *  - 設定が読めないときも 200 で Sitemap の行だけ省く(robots.txt の 5xx は巡回全体を止めさせるため)。
 *  - ⚠公開側のホストの nginx に `location = /robots.txt` が要る(docs/deploy.md)。
 */
// 設定(追跡用URL)を毎回読む=build のときに固めない(固めると build の時点の DB で中身が決まる)。
export const dynamic = "force-dynamic";

export async function GET() {
  const body = await loadRobotsTxt();
  return new NextResponse(body, {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" },
  });
}
