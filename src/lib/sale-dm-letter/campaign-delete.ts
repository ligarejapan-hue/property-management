// 売却DMの発送(キャンペーン)を消せるかの決まり(2026-12-11 発注者・実機確認の架空の発送を画面で片付ける)。
//
// 消せるのは、作った本人の発送で、次のどれも無いものだけ:
//   - 送付・確定した宛先(status が draft でない・送付日時/確定日時がある)
//   - 反響のある宛先(QR の読み取り・ご案内ページの表示・電話ボタン・申込フォーム・手で付けた電話反響/反響・返送の記録)
//   - 査定申込(dm_inquiries・申込者の個人情報なので消さない=FK も RESTRICT)
//   - 送付の記録(property_dm_logs.draft_id・FK は無いのでここで数える)
// 判定は「消す API(ロックの下で数え直す)」と「発送の一覧の削除ボタンの目安」で同じ条件を使う。

import type { Prisma } from "@/generated/prisma";
import { outOfScopePropertyWhere } from "./out-of-scope";

/** 宛先のうち、1件でもあれば発送を消さない行の条件(送付・確定済み・反響あり)。 */
export const CAMPAIGN_DELETE_BLOCKING_DRAFT_WHERE = {
  OR: [
    { status: { not: "draft" } },
    { sentAt: { not: null } },
    { confirmedAt: { not: null } },
    { lpFirstAccessAt: { not: null } },
    { lpAccessCount: { gt: 0 } },
    { lpPageFirstAt: { not: null } },
    { lpPageViewCount: { gt: 0 } },
    { phoneTapCount: { gt: 0 } },
    { phoneTapFirstAt: { not: null } },
    { formInquiryCount: { gt: 0 } },
    { formInquiryFirstAt: { not: null } },
    { phoneInquiryAt: { not: null } },
    { outcome: { not: "none" } },
    { deliveryStatus: { not: "unknown" } },
    { returnedAt: { not: null } },
  ],
} satisfies Prisma.DmRecipientDraftWhereInput;

/** field_staff の担当外の宛先(作成者でも担当でもない物件)。担当外の宛先を含む発送は消さない(LP型の削除と同じ線)。 */
export function outOfScopeDraftWhere(session: { id: string; role?: string | null }): Prisma.DmRecipientDraftWhereInput | null {
  if (session.role !== "field_staff") return null;
  return { property: outOfScopePropertyWhere(session.id) };
}

export interface CampaignDeleteListDb {
  dmRecipientDraft: {
    findMany(args: {
      where: Prisma.DmRecipientDraftWhereInput;
      select: { campaignId: true };
      distinct: ["campaignId"];
    }): Promise<{ campaignId: string }[]>;
  };
  dmInquiry: {
    findMany(args: {
      where: Prisma.DmInquiryWhereInput;
      select: { draft: { select: { campaignId: true } } };
    }): Promise<{ draft: { campaignId: string } | null }[]>;
  };
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

/**
 * 発送の一覧で「削除」ボタンを出してよい発送の id(表示の目安・ロックは取らない)。
 * ⚠消すときは API がロックの下で数え直す(ここで出しても 409 になることはある)。
 */
export async function findDeletableCampaignIds(
  db: CampaignDeleteListDb,
  campaignIds: string[],
  session: { id: string; role?: string | null },
): Promise<Set<string>> {
  if (campaignIds.length === 0) return new Set();
  const outOfScope = outOfScopeDraftWhere(session);
  const blockingDrafts = await db.dmRecipientDraft.findMany({
    where: {
      campaignId: { in: campaignIds },
      OR: [...CAMPAIGN_DELETE_BLOCKING_DRAFT_WHERE.OR, ...(outOfScope ? [outOfScope] : [])],
    },
    select: { campaignId: true },
    distinct: ["campaignId"],
  });
  const inquiries = await db.dmInquiry.findMany({
    where: { draft: { campaignId: { in: campaignIds } } },
    select: { draft: { select: { campaignId: true } } },
  });
  const logged = await db.$queryRaw<{ campaign_id: string }[]>`
    SELECT DISTINCT d.campaign_id
    FROM property_dm_logs l
    JOIN dm_recipient_drafts d ON d.id = l.draft_id
    WHERE d.campaign_id = ANY(${campaignIds}::uuid[])
  `;
  const blocked = new Set<string>([
    ...blockingDrafts.map((d) => d.campaignId),
    ...inquiries.flatMap((i) => (i.draft ? [i.draft.campaignId] : [])),
    ...logged.map((r) => r.campaign_id),
  ]);
  return new Set(campaignIds.filter((id) => !blocked.has(id)));
}
