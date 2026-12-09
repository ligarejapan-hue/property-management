import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { handleApiError } from "@/lib/api-helpers";
import { requireSaleDmAccess, filterDraftsByFieldStaffScope } from "@/lib/sale-dm-letter/route-guard";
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
