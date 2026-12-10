import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { z } from "zod";
import { ApiError, handleApiError } from "@/lib/api-helpers";
import { requireSaleDmAccess, requireSaleDmWriteAccess, filterDraftsByFieldStaffScope } from "@/lib/sale-dm-letter/route-guard";
import { CAMPAIGN_DELETE_BLOCKING_DRAFT_WHERE, outOfScopeDraftWhere } from "@/lib/sale-dm-letter/campaign-delete";
import { writeAuditLog } from "@/lib/audit";
import { findTerminalExclusions, isTerminalExcluded, type TerminalExclusionTx } from "@/lib/dm-batch/terminal-exclusion";
import { taglineForAutoKey } from "@/lib/sale-dm-letter/scenario-tagline";
import { letterIllustrationFromAsset } from "@/lib/sale-dm-letter/letter-illustration";
import { pickCreationExclusions } from "@/lib/sale-dm-letter/creation-notice";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { session } = await requireSaleDmAccess();
    const { id } = await params;
    const campaign = await prisma.dmCampaign.findUnique({
      where: { id },
      include: {
        variants: { include: { illustrationAsset: { select: { publicId: true, width: true, height: true, deletedAt: true } }, scenario: { select: { autoKey: true } } } },
        lpVariants: { orderBy: { label: "asc" } },
        recipients: {
          orderBy: { createdAt: "asc" },
          include: {
            property: { select: { createdBy: true, assignedTo: true } },
            // 「拒否・宛先不明」の印の判定用(応答には載せない)。
            draftOwners: { select: { ownerId: true } },
          },
        },
      },
    });
    // 作成者本人のキャンペーンのみ返す(他人 UUID での横断アクセス=範囲外の宛先PII漏洩を防ぐ)。
    // 見つからない/他人のものは同じ 404 にして存在を漏らさない。
    if (!campaign || campaign.createdBy !== session.id) {
      return NextResponse.json({ error: { code: "NOT_FOUND" } }, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    // field_staff は現在の物件 record scope(作成/担当)の宛先PIIのみ返す。物件が別担当へ
    // 再割当されたら、自分が作成したキャンペーンでもその宛先(氏名/住所/本文)は出さない。
    const visible = filterDraftsByFieldStaffScope(campaign.recipients, session);
    // 応答は client が使う列だけに絞る(whitelist)。特に trackingToken は返さない: 公開 /t/<token> を直接
    // 叩いて LP 反響(lpAccessCount / outcome=inquiry)を property:write ゲート無しに捏造でき、A/B 集計を
    // 改竄できるため。scope 判定用に引いた property も載せない。印刷 route は token をサーバー側で使う(非露出)。
    // 未送付の宛先に「拒否・宛先不明」の印を付ける(印刷から外され、送付済みにもできない宛先)。
    // 手順の案内が、これを印刷・送付の段の対象から外す(外さないと印刷⇄送付を回り続ける・@codex #449 R3)。
    // 判定は印刷・送付と同じ findTerminalExclusions(所有者の別物件での記録も含む・所有者が業者と同じ名前も
    // 2026-11-09 から同じ印)。表示用なのでロックは取らない。
    const ownersOf = (r: (typeof visible)[number]) => [
      ...(r.representativeOwnerId ? [r.representativeOwnerId] : []),
      ...((r as { draftOwners?: { ownerId: string }[] }).draftOwners ?? []).map((o) => o.ownerId),
    ];
    const unsent = visible.filter((r) => r.status !== "sent");
    const exclusion = unsent.length === 0
      ? null
      : await findTerminalExclusions(
          prisma as unknown as TerminalExclusionTx,
          unsent.flatMap(ownersOf),
          unsent.map((r) => r.propertyId),
        );
    const recipients = visible.map((r) => ({
      id: r.id,
      variantId: r.variantId,
      lpVariantId: r.lpVariantId,
      propertyId: r.propertyId,
      recipientName: r.recipientName,
      recipientZip: r.recipientZip,
      recipientAddress: r.recipientAddress,
      honorific: r.honorific,
      coOwnerCount: r.coOwnerCount,
      body: r.body,
      status: r.status,
      outcome: r.outcome,
      deliveryStatus: r.deliveryStatus,
      lpFirstAccessAt: r.lpFirstAccessAt,
      // アプリ内ご案内ページを実際に表示した閲覧(QR読み取り=lpFirstAccessAt とは別)。
      // LP型ごと/組み合わせの表が画面側でこちらを分子に使う。
      lpPageFirstAt: r.lpPageFirstAt,
      phoneInquiryAt: r.phoneInquiryAt,
      // 電話ボタンのタップ(公開LP §2.4)。LP型ごとの集計表(電話タップ列)が画面側で使う。
      phoneTapFirstAt: r.phoneTapFirstAt,
      // 公開LPの査定申込(§2.5)。宛先のバッジと LP型表の申込列が画面側で使う。中身は申込一覧 API から取る。
      formInquiryCount: r.formInquiryCount,
      formInquiryFirstAt: r.formInquiryFirstAt,
      terminalExcluded:
        r.status !== "sent" && exclusion !== null
          ? isTerminalExcluded(exclusion, { propertyId: r.propertyId, ownerIds: ownersOf(r) })
          : false,
    }));
    // ワークスペース閲覧は宛名・住所・本文(PII)を返す read。print/export と同様、PII アクセスを
    // 非PIIメタで監査する(AuditLog での PII アクセス追跡。閲覧しただけで痕跡が残らない穴を塞ぐ)。
    // count は field_staff scope 適用後の可視件数=実際に露出した宛先数(drafts 全体で過大計上しない)。
    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_campaign_view",
      targetTable: "dm_campaigns",
      targetId: id,
      detail: { campaignId: id, count: recipients.length, viewedAt: new Date().toISOString() },
    });
    // 型ごとの手紙のイラスト(見本用)。写真の行そのものは返さず、描画用の形だけ付ける。
    // 添え書きは種類ごと(2026-11-08)。見本も印刷と同じ字にする。
    const variants = campaign.variants.map(({ illustrationAsset, scenario, ...v }) => ({
      ...v,
      illustration: letterIllustrationFromAsset(illustrationAsset),
      tagline: taglineForAutoKey(scenario?.autoKey),
    }));
    return NextResponse.json(
      // creationExclusions = 作ったときに自動で外した・送付不可にした件数だけ(発送の画面の上の帯・2026-12-09)。
      { campaign: { ...campaign, variants, recipients, creationExclusions: pickCreationExclusions(campaign.filterSnapshot) } },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) { return handleApiError(error); }
}

const isFkViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2003";
const CAMPAIGN_IN_USE_MESSAGE = "送付・確定した宛先、反響、査定申込、送付の記録のどれかがあるため、この発送は削除できません";

/**
 * 発送(キャンペーン)を消す(作った本人だけ・2026-12-11 発注者「実機確認の架空の発送を画面で片付けたい」)。
 * 門は書き込み系と同じ requireSaleDmWriteAccess + 作成者本人(他人の発送は 404=存在を漏らさない)。
 * ⚠管理者でも他人の発送は消せない(権限の決まりを変えないため)。
 * 消せる条件は lib/sale-dm-letter/campaign-delete.ts(送付・確定・反響・申込・送付の記録が1件も無い)。
 * field_staff は担当外の宛先を含む発送を消せない(LP型の削除と同じ線・403)。
 *
 * ロック順: 発送の行 → DM型(id順)→ LP型(id順)→(field_staff だけ)物件の行(id順)→ 宛先(id順)。種類の切り替え
 * (properties/[propertyId]/scenario)と同じ並び。宛先を押さえてから数えるので、数えた後に申込・送付・反響は増えない
 * (申込の書き込みは宛先の行の外部キーで待つ)。万一 RESTRICT に当たっても素の 500 にせず 409 にする。
 *
 * 消す順: 宛先(→ 共有者の行は Cascade)→ DM型 → LP型(→ LP型の写真の割当は Cascade)→ 発送。
 * ⚠宛先 → DM型の外部キーは RESTRICT なので、発送の1行を消して連鎖させず、順に明示して消す。
 * ⚠LP の写真置き場(dm_lp_assets)は共有なので消さない。作成時に物件の DM の判断を変えた副作用も戻さない(仕様)。
 */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { session } = await requireSaleDmWriteAccess();
    const parsed = z.string().uuid().safeParse((await params).id);
    if (!parsed.success) throw new ApiError(404, "キャンペーンが見つかりません", "NOT_FOUND");
    const id = parsed.data;

    let counts: { draftCount: number; variantCount: number; lpVariantCount: number };
    try {
      counts = await prisma.$transaction(async (tx) => {
        const campaigns = await tx.$queryRaw<Array<{ id: string; created_by: string }>>`
          SELECT id, created_by FROM dm_campaigns WHERE id = ${id}::uuid FOR UPDATE`;
        const row = campaigns[0];
        if (!row || row.created_by !== session.id) {
          throw new ApiError(404, "キャンペーンが見つかりません", "NOT_FOUND");
        }
        await tx.$queryRaw`
          SELECT id FROM dm_variants WHERE campaign_id = ${id}::uuid ORDER BY id FOR UPDATE`;
        await tx.$queryRaw`
          SELECT id FROM dm_lp_variants WHERE campaign_id = ${id}::uuid ORDER BY id FOR UPDATE`;

        const outOfScope = outOfScopeDraftWhere(session);
        if (outOfScope) {
          const targets = await tx.dmRecipientDraft.findMany({ where: { campaignId: id }, select: { propertyId: true } });
          const propertyIds = [...new Set(targets.map((t) => t.propertyId))].sort();
          if (propertyIds.length > 0) {
            await tx.$queryRaw`SELECT id FROM properties WHERE id = ANY(${propertyIds}::uuid[]) ORDER BY id FOR UPDATE`;
            const n = await tx.dmRecipientDraft.count({ where: { campaignId: id, ...outOfScope } });
            if (n > 0) throw new ApiError(403, "担当外の宛先を含む発送は削除できません", "FORBIDDEN");
          }
        }

        const drafts = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM dm_recipient_drafts WHERE campaign_id = ${id}::uuid ORDER BY id FOR UPDATE`;
        const draftIds = drafts.map((d) => d.id);
        const blocking = await tx.dmRecipientDraft.count({ where: { campaignId: id, ...CAMPAIGN_DELETE_BLOCKING_DRAFT_WHERE } });
        const inquiries = await tx.dmInquiry.count({ where: { draft: { campaignId: id } } });
        const logs = draftIds.length === 0 ? 0 : await tx.propertyDmLog.count({ where: { draftId: { in: draftIds } } });
        if (blocking > 0 || inquiries > 0 || logs > 0) {
          throw new ApiError(409, CAMPAIGN_IN_USE_MESSAGE, "CAMPAIGN_IN_USE");
        }

        const d = await tx.dmRecipientDraft.deleteMany({ where: { campaignId: id } });
        const v = await tx.dmVariant.deleteMany({ where: { campaignId: id } });
        const lp = await tx.dmLpVariant.deleteMany({ where: { campaignId: id } });
        await tx.dmCampaign.delete({ where: { id } });
        return { draftCount: d.count, variantCount: v.count, lpVariantCount: lp.count };
      });
    } catch (e) {
      if (isFkViolation(e)) throw new ApiError(409, CAMPAIGN_IN_USE_MESSAGE, "CAMPAIGN_IN_USE");
      throw e;
    }

    // 件数と日時だけ(発送の名前・宛名・住所・本文は載せない)。
    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_campaign_delete",
      targetTable: "dm_campaigns",
      targetId: id,
      detail: { campaignId: id, ...counts, deletedAt: new Date().toISOString() },
    });
    return NextResponse.json({ deleted: id }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
