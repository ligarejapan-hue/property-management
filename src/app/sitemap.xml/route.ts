import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { clientRateKey, createRateLimiter } from "@/lib/public-rate-limit";
import { loadLpSitemap } from "@/lib/sale-dm-letter/lp-search-routes";

/**
 * 検索に載せる公開LPのサイトマップ(2026-12-07 発注者・lp-search-index.ts)。認証不要(proxy.ts の PUBLIC_EXACT_PATHS)。
 *  - DMの種類で「検索に載せるときのリンクの名前」が入っているもののうち、公開の条件(公開ゲート・「使う」・文章あり)を満たすものだけ。
 *  - 社内用のホスト(tailnet)でも同じ中身(公開してよい URL だけ・検索の巡回は tailnet に届かない)。
 *  - ⚠公開側のホストの nginx に `location = /sitemap.xml` が要る(docs/deploy.md)。
 */
// 毎回 DB を読む(build のときに固めない)。
export const dynamic = "force-dynamic";

const limiter = createRateLimiter({ limit: 60, windowMs: 60_000 }, { onOverflow: "allow" });

export async function GET(req: NextRequest) {
  if (!limiter.hit(`lp-sitemap:${clientRateKey(req.headers)}`)) {
    return new NextResponse(null, { status: 429, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const xml = await loadLpSitemap(prisma);
    return new NextResponse(xml, {
      status: 200,
      headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" },
    });
  } catch (err) {
    console.error("[lp_sitemap] load failed", { name: err instanceof Error ? err.name : "Unknown" });
    return new NextResponse(null, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }
}
