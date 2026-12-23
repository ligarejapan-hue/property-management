import type { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { adChannelOf } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import { writeAuditLog } from "@/lib/audit";
import { clientRateKey, createRateLimiter } from "@/lib/public-rate-limit";
import { JSON_HEADERS } from "@/lib/sale-dm-letter/inquiry-http";
import { startInquiryNotify } from "@/lib/sale-dm-letter/inquiry-notify";
import {
  HP_INQUIRY_SIGNATURE_HEADER,
  HP_INQUIRY_TIMESTAMP_HEADER,
  readHpInquirySecret,
  verifyHpInquirySignature,
} from "@/lib/hp-inquiry/signature";
import { HP_INQUIRY_MAX_BODY_BYTES, parseHpInquiryPayload } from "@/lib/hp-inquiry/payload";
import { recordHpInquiry } from "@/lib/hp-inquiry/record";

/**
 * HP(WordPress)の査定フォームの申込を、HP のサーバーから受け取る口(2026-12-23 発注者)。
 * 公開の入口 app.ligarejapan.com の `/lp/` の下に置く=nginx の `location ^~ /lp/`(アクセスログなし)と
 * proxy.ts の PUBLIC_PATHS "/lp/" のまま届く(設定の変更は要らない)。公開名 "hp-inquiry" は使えない(lp-public.ts)。
 *
 * 守り:
 *  1. 端末IP(HP のサーバー)の回数制限 60/分・全体 600/時。
 *  2. 鍵(app.env の HP_INQUIRY_SECRET)が無い・短い → 503(HP はあとで送り直す)。
 *  3. 本文は JSON・32KB まで。
 *  4. 署名(signature.ts): 合わない・時刻が5分以上ずれている → 401。
 *  5. 本文の検査(payload.ts・LP の申込と同じ上限) → 合わなければ 422(HP は送り直さない)。
 *  6. 記録(record.ts): 同じ投稿IDは1件だけ(2回目以降は「受付済み」)・同じ番号で中身が違えば 409。
 *  7. 社内向けの通知メール(LP と同じ仕組み・発注者決定 2026-12-23「送る」)。申込者への受付メールは HP が送る=ここでは送らない。
 *
 * 外へ返すのは {result} だけ(accepted | duplicate | rejected | invalid | unavailable | busy | throttled)。理由の詳細・入力値は返さない。
 * ログ・監査に名前・電話・メール・住所・所在地・要望・鍵・署名を書かない(監査は結果と HP の投稿IDと件数だけ)。
 */
const ipLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 }, { onOverflow: "deny" });
const globalLimiter = createRateLimiter({ limit: 600, windowMs: 3_600_000 });
/** 拒否の監査は1時間に60件まで(大量の不正な要求で監査が埋まらないように)。 */
const rejectAuditLimiter = createRateLimiter({ limit: 60, windowMs: 3_600_000 });

type HpReply = "accepted" | "duplicate" | "rejected" | "invalid" | "unavailable" | "busy" | "throttled";

function reply(result: HpReply, status: number): Response {
  return new Response(JSON.stringify({ result }), { status, headers: JSON_HEADERS });
}

async function auditRejected(reason: "signature" | "stale" | "invalid" | "conflict", externalId: string | null): Promise<void> {
  if (!rejectAuditLimiter.hit(reason)) return;
  await writeAuditLog({
    action: "hp_inquiry_rejected",
    targetTable: "dm_inquiries",
    detail: { reason, externalId, at: new Date().toISOString() },
  });
}

export async function POST(req: NextRequest) {
  if (!ipLimiter.hit(`hp-inq-ip:${clientRateKey(req.headers)}`)) return reply("throttled", 429);
  if (!globalLimiter.hit("global")) return reply("throttled", 429);

  const secret = readHpInquirySecret();
  if (secret === null) return reply("unavailable", 503);

  const contentType = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return reply("unavailable", 415);
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > HP_INQUIRY_MAX_BODY_BYTES) return reply("unavailable", 413);
  let body: string;
  try {
    body = await req.text();
  } catch {
    return reply("unavailable", 400);
  }
  if (Buffer.byteLength(body, "utf8") > HP_INQUIRY_MAX_BODY_BYTES) return reply("unavailable", 413);

  const verdict = verifyHpInquirySignature({
    secret,
    timestamp: req.headers.get(HP_INQUIRY_TIMESTAMP_HEADER),
    signature: req.headers.get(HP_INQUIRY_SIGNATURE_HEADER),
    body,
    nowMs: Date.now(),
  });
  if (verdict !== "ok") {
    await auditRejected(verdict === "stale" ? "stale" : "signature", null);
    return reply("rejected", 401);
  }

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    await auditRejected("invalid", null);
    return reply("invalid", 422);
  }
  const parsed = parseHpInquiryPayload(json, Date.now());
  if (parsed.kind === "invalid") {
    await auditRejected("invalid", parsed.externalId);
    return reply("invalid", 422);
  }
  const v = parsed.value;

  let recorded: Awaited<ReturnType<typeof recordHpInquiry>>;
  try {
    recorded = await recordHpInquiry(prisma, v);
  } catch (err) {
    console.error("[hp_inquiry] record failed", { name: err instanceof Error ? err.name : "Unknown" });
    return reply("busy", 503);
  }
  if (recorded.kind === "conflict") {
    await auditRejected("conflict", v.externalId);
    return reply("rejected", 409);
  }

  await writeAuditLog({
    action: "hp_inquiry_submit",
    targetTable: "dm_inquiries",
    targetId: recorded.inquiryId,
    detail: {
      result: recorded.kind === "recorded" ? "accepted" : "duplicate",
      externalId: v.externalId,
      suspect: v.review.spamSuspect,
      // どの広告から来たか(決まった5つの値・2026-12-24)。受けた中身から決める(保存した値と同じ規則)。
      adChannel: adChannelOf(v.ad),
      at: new Date().toISOString(),
    },
  });
  if (recorded.kind === "duplicate") return reply("duplicate", 200);

  try {
    startInquiryNotify(recorded.inquiryId);
  } catch {
    // 通知の起動失敗は受付の成否に影響させない(本体は記録済み)。
  }
  return reply("accepted", 200);
}
