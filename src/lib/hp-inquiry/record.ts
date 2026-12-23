/**
 * HP(WordPress)の査定フォームの申込を「査定の申込」(dm_inquiries・source=hp)に記録する(2026-12-23 発注者)。
 *
 * - 同じ申込(HP の投稿ID)は何回届いても1件だけ: (source, external_id) の一意で守る。
 *   一意にぶつかったら(P2002)、先に入っている行の指紋と比べ、同じなら duplicate(HP には「受付済み」)・
 *   違えば conflict(受けない)。
 * - 受付メール: HP が自動返信を送った申込は sent_by_hp(このアプリは送らない・追客メールは始める=LP と同じ決まり)。
 *   要確認・メールなし・HP が送れなかった申込は skipped(このアプリからも送らない=二重にしない)。
 */
import type { Prisma } from "@/generated/prisma";
import { AUTO_REPLY_SENT_BY_HP } from "@/lib/sale-dm-letter/inquiry-source";
import { adChannelOf } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import type { HpInquiryValue } from "./payload";

export interface HpInquiryClientLike {
  dmInquiry: {
    create: (args: { data: Prisma.DmInquiryUncheckedCreateInput; select: { id: true } }) => Promise<{ id: string }>;
    findUnique: (args: {
      where: { source_externalId: { source: "hp"; externalId: string } };
      select: { id: true; requestFingerprint: true };
    }) => Promise<{ id: string; requestFingerprint: string | null } | null>;
  };
}

export type RecordHpInquiryResult =
  | { kind: "recorded"; inquiryId: string }
  | { kind: "duplicate"; inquiryId: string }
  | { kind: "conflict" };

/** 一意にぶつかった(Prisma の P2002・campaigns の idempotencyKey と同じ見分け方)。 */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

export async function recordHpInquiry(client: HpInquiryClientLike, v: HpInquiryValue): Promise<RecordHpInquiryResult> {
  const i = v.input;
  try {
    const created = await client.dmInquiry.create({
      data: {
        source: "hp",
        externalId: v.externalId,
        sourcePage: v.sourcePage,
        requestFingerprint: v.fingerprint,
        submittedAt: v.submittedAt,
        name: i.name,
        phone: i.phone,
        email: i.email,
        contactPref: i.contactPref,
        contactTime: i.contactTime,
        message: i.message,
        propertyAddress: i.propertyAddress,
        utmSource: v.ad.utmSource,
        utmMedium: v.ad.utmMedium,
        utmCampaign: v.ad.utmCampaign,
        utmTerm: v.ad.utmTerm,
        utmContent: v.ad.utmContent,
        gclid: v.ad.gclid,
        gbraid: v.ad.gbraid,
        wbraid: v.ad.wbraid,
        yclid: v.ad.yclid,
        oppref: v.ad.oppref,
        // どの広告から来たか(2026-12-24): クリックID・utm_source から決める。
        adChannel: adChannelOf(v.ad),
        spamSuspect: v.review.spamSuspect,
        spamReason: v.review.spamReason,
        recaptchaScore: v.review.recaptchaScore,
        recaptchaUnverified: v.review.recaptchaUnverified,
        autoReplyStatus: v.autoReplySent ? AUTO_REPLY_SENT_BY_HP : "skipped",
      },
      select: { id: true },
    });
    return { kind: "recorded", inquiryId: created.id };
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await client.dmInquiry.findUnique({
      where: { source_externalId: { source: "hp", externalId: v.externalId } },
      select: { id: true, requestFingerprint: true },
    });
    if (!existing) throw err;
    return existing.requestFingerprint === v.fingerprint ? { kind: "duplicate", inquiryId: existing.id } : { kind: "conflict" };
  }
}
