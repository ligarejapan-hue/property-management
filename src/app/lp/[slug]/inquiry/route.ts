import type { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { adChannelOf } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import { clientRateKey, createRateLimiter } from "@/lib/public-rate-limit";
import { isCrossSiteOrigin } from "@/lib/public-origin";
import { parseInquiryForm, INQUIRY_ERROR_MESSAGES } from "@/lib/sale-dm-letter/inquiry-input";
import { startInquiryNotify } from "@/lib/sale-dm-letter/inquiry-notify";
import { startInquiryAutoReply } from "@/lib/sale-dm-letter/inquiry-auto-reply";
import { hasRenderableLpVariant } from "@/lib/sale-dm-letter/lp-render-input";
import { loadSaleDmPublicPageConfig } from "@/lib/sale-dm-letter/config-store";
import { clickIdQuery, normalizePublicSlug, readAdParams, publicLpPath, safeUtmValue } from "@/lib/sale-dm-letter/lp-public";
import { recordPublicInquiry } from "@/lib/sale-dm-letter/lp-public-record";
import { lpDesignAsksContactPref } from "@/lib/sale-dm-letter/lp-design-pages";
import { createResponder, readFormBody, wantsJsonReply } from "@/lib/sale-dm-letter/inquiry-http";
import type { AdParams } from "@/lib/sale-dm-letter/lp-public";
import {
  deriveLpFormStampKey,
  evaluateLpBotSignals,
  isLpFormStampValid,
  LP_JS_FIELD,
  LP_STAMP_SIG_FIELD,
  LP_STAMP_TIME_FIELD,
  type LpBotReason,
} from "@/lib/sale-dm-letter/lp-form-stamp";
import { lpInquiryReviewOf, readLpRecaptchaKeys, verifyLpRecaptcha } from "@/lib/sale-dm-letter/lp-recaptcha";
import { LP_RECAPTCHA_TOKEN_FIELD } from "@/lib/sale-dm-letter/lp-recaptcha-shared";

/**
 * 広告用の公開ページの査定申込の受け口(設計 2026-10-20 §2)。認証不要(proxy.ts の PUBLIC_PATHS "/lp/")。
 *
 * 守り(多層・/t/<token>/inquiry と同じ考え方):
 *  1. 端末IPの回数制限(10/分・溢れたら拒否) — 尽力ベース。
 *  2. 送信元判定(public-origin.ts) — よそのサイトから踏ませる送信を 403。
 *  3. 公開名の形式門前払い(DB 無アクセス)→ 公開ゲート(lpPublicEnabled)— 無効なら 404。
 *  4. 本文の形式・上限(32KB)。
 *  5. honeypot・速すぎる送信(lp-form-stamp.ts) — 機械送信は「受け付けました」(silent)を返して申込を残さない。
 *     ボット記録(AuditLog lp_inquiry_bot_blocked)だけ残す。入力操作の印(lp_js)が無い・表示の署名が無い/不正な送信は
 *     受け付けたうえで lp_inquiry_bot_suspect を残す(取りこぼさない)。記録は公開名・理由・広告の印・gclid の有無だけ。
 *  6. 入力検証(inquiry-input.ts) — 不備は 422。入力値は画面に送り返さない。連絡方法・メール・時間帯も同じ検証で受ける
 *     (compare・question 案だけ「どちらでも」でもメール必須=lpDesignAsksContactPref)。
 *  7. 存在確認(読み取りのみ) — 公開名に合う「使う」種類が無い・文章が無ければ 404(記録・監査なし)。
 *     判定はページを出す条件(lp-public-loader.ts)と同じ関数(hasRenderableLpVariant)。
 *  8. 端末IPの1時間の上限(5/時)・公開名ごとの上限(200/時)・全体の上限(120/時・DM 用とは別の枠) — 存在確認を通った
 *     要求だけが消費する。⚠公開名は秘密ではない(/t/<token> と違う)ので、1つの端末が公開名の枠を使い切って正規の
 *     訪問者を締め出せないよう、端末ごとの1時間の上限を先に置く(内部レビュー 2026-10-20 P2)。
 *  9. reCAPTCHA v3(lp-recaptcha.ts・2026-12-14) — 回数制限を通った要求だけ Google に確かめる(無料枠を守る)。
 *     点数 0.5 未満=「要確認」で記録・「受け付けました」(silent=成果に数えない)・通知の件名に【要確認】・受付メールは送らない。
 *     確かめられない(キーなし・券なし・通信エラー等)=通常の扱い+「未確認」の印と理由。0.5 以上=今までどおり。
 * 10. 記録(recordPublicInquiry)→ 通知メール・受付メールの起動。監査は scenarioId と非PII のみ。
 */
const ipLimiter = createRateLimiter({ limit: 10, windowMs: 60_000 }, { onOverflow: "deny" });
const ipHourLimiter = createRateLimiter({ limit: 5, windowMs: 3_600_000 });
const slugLimiter = createRateLimiter({ limit: 200, windowMs: 3_600_000 });
const globalLimiter = createRateLimiter({ limit: 120, windowMs: 3_600_000 });
const throttleAuditLimiter = createRateLimiter({ limit: 1, windowMs: 300_000 });
/** ボット記録の上限(action ごとに1時間60件)。大量送信で監査が埋まらないように(throttleAuditLimiter と同じ考え方)。 */
const botAuditLimiter = createRateLimiter({ limit: 60, windowMs: 3_600_000 });

/** ボット記録。IP・UA・入力値・gclid の値・形の怪しい utm は書かない(CLAUDE.md §8・§19)。上限を超えた分は書かない。 */
async function writeBotAudit(
  action: "lp_inquiry_bot_blocked" | "lp_inquiry_bot_suspect",
  slug: string | null,
  reasons: LpBotReason[],
  ad: AdParams,
): Promise<void> {
  if (!botAuditLimiter.hit(action)) return;
  await writeAuditLog({
    action,
    targetTable: "dm_scenarios",
    detail: {
      slug,
      reasons,
      // 広告の印は形が安全なもの(英数字と _ . - だけ)だけ。電話・メール等が紛れた値は null(Google のタグに渡す値と同じ規則)。
      utmSource: safeUtmValue(ad.utmSource),
      utmCampaign: safeUtmValue(ad.utmCampaign),
      utmContent: safeUtmValue(ad.utmContent),
      hasGclid: ad.gclid !== null,
      // ほかのクリックIDも有無だけ(値は書かない・2026-12-20)。
      hasClickId: [ad.gclid, ad.gbraid, ad.wbraid, ad.yclid, ad.oppref].some((v) => v !== null),
    },
  });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug: rawSlug } = await params;
  const normalized = normalizePublicSlug(rawSlug);
  const slug = normalized.kind === "ok" ? normalized.value : null;
  const backHref = slug ? `${publicLpPath(slug)}#inquiry` : "/";
  const wantsJson = wantsJsonReply(req);
  let reply = createResponder(wantsJson, backHref);

  if (!ipLimiter.hit(`lp-inq-ip:${clientRateKey(req.headers)}`)) return reply("throttled", 429);
  if (isCrossSiteOrigin(req.headers, req.url)) return reply("unavailable", 403);
  if (slug === null) return reply("unavailable", 404);

  let publicEnabled = false;
  try {
    publicEnabled = (await loadSaleDmPublicPageConfig()).lpPublicEnabled;
  } catch {
    publicEnabled = false;
  }
  if (!publicEnabled) return reply("unavailable", 404);

  const body = await readFormBody(req);
  if (!body.ok) return reply("unavailable", body.status);
  const get = (key: string): string | null => body.fields.get(key);

  // 売却の代表LP の compare・question 案は「どちらでも」を選んだときもメールアドレスが要る(2026-11-25 発注者)。
  // ほかの公開名(今の LP・ほかの案)は今までどおり「メール」のときだけ。
  const parsed = parseInquiryForm(get, { emailRequiredForEither: lpDesignAsksContactPref(slug) });
  const ad = readAdParams(get);
  // JS なしの送信で不備があったとき、「戻る」で開き直すページにも広告のクリックIDを付け直す(規則どおりの値だけ・2026-12-20)。
  // 付けないと LP を開き直したときに隠し欄が空になり、直して送った申込から印が消える。
  if (slug !== null) reply = createResponder(wantsJson, `${publicLpPath(slug)}${clickIdQuery(ad)}#inquiry`);
  const stampKey = deriveLpFormStampKey();
  // 機械送信は人と同じ「受け付けました」を返すが、silent=ページが申込完了の合図(Google のコンバージョン)を出さない。
  // honeypot は種類を引く前に返すので、公開名は「形が合うだけ」(/lp/090-1234-5678 も通る)。記録に公開名を残すのは、
  // このサーバーがその公開名のページを描いた署名があるときだけ(無ければ null・@codex #785 P2)。
  if (parsed.kind === "bot") {
    const verifiedSlug = isLpFormStampValid(slug, get(LP_STAMP_TIME_FIELD), get(LP_STAMP_SIG_FIELD), stampKey) ? slug : null;
    await writeBotAudit("lp_inquiry_bot_blocked", verifiedSlug, ["honeypot"], ad);
    return reply("done", 200, [], { silent: true });
  }
  const verdict = evaluateLpBotSignals({
    slug,
    t: get(LP_STAMP_TIME_FIELD),
    sig: get(LP_STAMP_SIG_FIELD),
    js: get(LP_JS_FIELD),
    nowMs: Date.now(),
    key: stampKey,
  });
  // 署名が正しく、表示から2秒未満の送信=honeypot と同じ扱い(署名が正しい=公開名は本物)。
  if (verdict.kind === "blocked") {
    await writeBotAudit("lp_inquiry_bot_blocked", slug, [verdict.reason], ad);
    return reply("done", 200, [], { silent: true });
  }
  if (parsed.kind === "invalid") return reply("invalid", 422, parsed.errors.map((e) => INQUIRY_ERROR_MESSAGES[e]));

  let scenario: { id: string; lpHeadline: string | null; lpBodyText: string | null } | null;
  try {
    scenario = await prisma.dmScenario.findFirst({
      where: { publicSlug: slug, deletedAt: null, active: true },
      select: { id: true, lpHeadline: true, lpBodyText: true },
    });
  } catch (err) {
    console.error("[lp_public_inquiry] scenario lookup failed", { name: err instanceof Error ? err.name : "Unknown" });
    return reply("busy", 503);
  }
  if (!scenario || !hasRenderableLpVariant({ headline: scenario.lpHeadline, bodyText: scenario.lpBodyText })) {
    return reply("unavailable", 404);
  }

  const rateNow = Date.now();
  const ipHourKey = `lp-inq-ip-h:${clientRateKey(req.headers)}`;
  const slugKey = `lp-inq-slug:${slug}`;
  if (!ipHourLimiter.wouldAllow(ipHourKey, rateNow)) return reply("throttled", 429);
  if (!slugLimiter.wouldAllow(slugKey, rateNow)) return reply("throttled", 429);
  if (!globalLimiter.wouldAllow("global", rateNow)) {
    if (throttleAuditLimiter.hit("audit")) {
      await writeAuditLog({
        action: "lp_public_inquiry_submit",
        targetTable: "dm_scenarios",
        detail: { result: "throttled", at: new Date().toISOString() },
      });
    }
    return reply("throttled", 429);
  }
  ipHourLimiter.hit(ipHourKey, rateNow);
  slugLimiter.hit(slugKey, rateNow);
  globalLimiter.hit("global", rateNow);

  const recaptcha = await verifyLpRecaptcha({ token: get(LP_RECAPTCHA_TOKEN_FIELD), keys: readLpRecaptchaKeys() });
  const review = lpInquiryReviewOf(recaptcha);

  let recorded: Awaited<ReturnType<typeof recordPublicInquiry>>;
  try {
    recorded = await recordPublicInquiry(prisma, { id: scenario.id, slug }, parsed.value, ad, new Date(), review);
  } catch (err) {
    console.error("[lp_public_inquiry] record failed", { name: err instanceof Error ? err.name : "Unknown" });
    return reply("busy", 503);
  }
  // 存在確認から記録までの間に種類が削除・「使わない」・公開名の変更をされた(ロック下の読み直しが最終判定)。
  if (recorded.kind === "unavailable") return reply("unavailable", 404);
  const inquiryId = recorded.inquiryId;

  await writeAuditLog({
    action: "lp_public_inquiry_submit",
    targetTable: "dm_scenarios",
    targetId: scenario.id,
    // reCAPTCHA の結果は決まった値だけ(ok | low | unverified)。点数・券・Google の返事は書かない。
    detail: { slug, at: new Date().toISOString(), recaptcha: recaptcha.state, adChannel: adChannelOf(ad) },
  });
  // 入力操作の印が無い・署名が無い/不正 = 受け付けたうえで、ボット記録にだけ「入力操作なし」として残す。
  if (verdict.kind === "suspect") await writeBotAudit("lp_inquiry_bot_suspect", slug, verdict.reasons, ad);
  try {
    startInquiryNotify(inquiryId);
  } catch {
    // 通知の起動失敗は受付の成否に影響させない(本体は記録済み)。
  }
  // 要確認の申込: 受付メールは送らない(記録の時点で skipped)・完了の合図(成果)も出さない(HP の 1.0.5 と同じ)。
  if (review.spamSuspect) return reply("done", 200, [], { silent: true });
  try {
    startInquiryAutoReply(inquiryId);
  } catch {
    // 同上。
  }
  return reply("done", 200);
}
