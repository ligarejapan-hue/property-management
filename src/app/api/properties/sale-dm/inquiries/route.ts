import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { isAdIntakeSource } from "@/lib/sale-dm-letter/inquiry-source";
import { isAdChannel } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import { handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requireSaleDmAccess, filterDraftsByFieldStaffScope } from "@/lib/sale-dm-letter/route-guard";
import { isPlainOwnerLevel } from "@/lib/dm-export";
import { countInquiryNotifyRecipients } from "@/lib/sale-dm-letter/inquiry-notify";
import { coarsePropertyLocation, propertyTypeLabel } from "@/lib/sale-dm-letter/tags";
import {
  toInquiryListRows,
  countInquiriesByGroup,
  decodeInquiryCursor,
  encodeInquiryCursor,
  inquiryCursorWhere,
} from "@/lib/sale-dm-letter/inquiry-list";
import { FOLLOWUP_VIEW_SELECT, followupViewsForList } from "@/lib/lead-followup/view";
import { loadSaleDmPublicPageConfig } from "@/lib/sale-dm-letter/config-store";
import { publicLpUrl } from "@/lib/sale-dm-letter/lp-public";
import { hasCsvEligibleGclid, lpClickIdKinds } from "@/lib/sale-dm-letter/lp-click-ids";
import { parseInquiryListFilter, inquiryListFilterWhere } from "@/lib/sale-dm-letter/inquiry-list-filter";

const PAGE_SIZE = 100;

// 全キャンペーン横断の申込一覧(発注者判断 2026-09-18: 申込は売却DMを使える人全員が見て対応できる。
// キャンペーンの作成者に限らない)。field_staff は担当範囲のみ。中身は per-campaign route
// (campaigns/[id]/inquiries)からキャンペーンの読み取りと作成者判定を除いたもの+行ごとの
// 表示用項目(campaignId/campaignName/location/propertyTypeLabel)を追加。
// 連絡先(電話・要望など)は所有者の電話を平文で見られる利用者にだけ返す。
// メールは所有者の owner_email を平文で見られる利用者にだけ返す(電話とは別レベル・@codex P1)。
// ページングは状態で絞らない1本のキーセット方式(@codex P2)。並びは submittedAt desc, id desc の不変順。
export async function GET(req: NextRequest) {
  try {
    const { session, ownerDisplayConfig } = await requireSaleDmAccess();
    const searchParams = new URL(req.url).searchParams;
    // 不正なカーソルは先頭ページ扱い(利用者の操作でエラーにしない)。
    const cursor = decodeInquiryCursor(searchParams.get("cursor"));
    // 絞り込み(どの広告から来たか・出どころ・2026-12-24)。知らない値は絞らない。件数(counts)も同じ範囲で数える。
    const listFilter = parseInquiryListFilter(searchParams);
    const scopeWhere = {
      ...(session.role === "field_staff"
        ? { draft: { property: { OR: [{ createdBy: session.id }, { assignedTo: session.id }] } } }
        : {}),
      ...inquiryListFilterWhere(listFilter),
    };
    const [rows, groups, notifyRecipientCount, publicPageCfg] = await Promise.all([
      prisma.dmInquiry.findMany({
        where: { ...scopeWhere, ...(cursor ? inquiryCursorWhere(cursor) : {}) },
        orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
        take: PAGE_SIZE + 1,
        select: {
          id: true, draftId: true, submittedAt: true, name: true, phone: true, email: true,
          contactPref: true, contactTime: true, message: true, handleStatus: true, handledAt: true, handleNote: true,
          notifyStatus: true, notifyLastError: true, autoReplyStatus: true,
          // 広告用の公開ページからの申込(設計 2026-10-20): draft は null・scenario と所在地・広告の印を持つ。
          source: true, propertyAddress: true, publicSlug: true, utmSource: true, utmMedium: true, utmCampaign: true,
          // HP の査定フォームからの申込(2026-12-23): 送信元ページの題名(HP が付けた文字・個人情報ではない)。
          sourcePage: true,
          // 営業よけ(公開ページ・2026-12-14): 要確認の印・理由(決まった値)・reCAPTCHA の点数・未確認の理由(決まった値)。個人情報ではない。
          spamSuspect: true, spamReason: true, recaptchaScore: true, recaptchaUnverified: true,
          // 広告の成約データ(2026-12-20): クリックIDは「どの広告のものがあるか」を出すためだけに読む(値は返さない)。段階の日時。
          gclid: true, gbraid: true, wbraid: true, yclid: true, oppref: true,
          appraisedAt: true, mediationAt: true, closedAt: true,
          // どの広告から来たか(2026-12-24): 決まった5つの値と手で直した印だけ(個人情報ではない)。
          adChannel: true, adChannelManual: true,
          scenario: { select: { id: true, name: true } },
          // 追客メールの様子(何通目をいつ・止まった理由)。メールを見られる人にだけ返す(下)。
          leadFollowup: { select: FOLLOWUP_VIEW_SELECT },
          draft: {
            select: {
              campaign: { select: { id: true, name: true } },
              property: { select: { address: true, propertyType: true, createdBy: true, assignedTo: true } },
            },
          },
        },
      }),
      // 状態別の件数(カーソルなし=範囲全体)。個人情報は含まない。
      prisma.dmInquiry.groupBy({ by: ["handleStatus"], where: scopeWhere, _count: { _all: true } }),
      countInquiryNotifyRecipients(),
      // 申し込まれたLPへのリンク用の公開側ドメイン(LPの設定の追跡用URL)。
      loadSaleDmPublicPageConfig(),
    ]);
    const counts = countInquiriesByGroup(groups);
    const hasMore = rows.length > PAGE_SIZE;
    const page = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
    // 次のカーソルは DB が返した最後の行(担当範囲の多層防御で落とす前)で作る。
    const nextCursor = hasMore ? encodeInquiryCursor(page[page.length - 1]) : null;
    // filterDraftsByFieldStaffScope は SQL 側の絞り込みに対する多層防御として残す。
    // 宛先の無い行(広告ページ)は property=null → 現地担当には出ない(field-staff-scope.ts)。
    const filtered = filterDraftsByFieldStaffScope(
      page.map((r) => ({ ...r, property: r.draft?.property ?? null })),
      session,
    );
    const sourceRows = filtered.map((r) => ({
      id: r.id,
      draftId: r.draftId,
      source: r.source,
      propertyAddress: r.propertyAddress,
      submittedAt: r.submittedAt,
      name: r.name,
      phone: r.phone,
      email: r.email,
      contactPref: r.contactPref,
      contactTime: r.contactTime,
      message: r.message,
      handleStatus: r.handleStatus,
      handledAt: r.handledAt,
      handleNote: r.handleNote,
      notifyStatus: r.notifyStatus,
      notifyLastError: r.notifyLastError,
      autoReplyStatus: r.autoReplyStatus,
    }));
    const maskedRows = toInquiryListRows(sourceRows, {
      contact: isPlainOwnerLevel(ownerDisplayConfig.phone),
      email: isPlainOwnerLevel(ownerDisplayConfig.email),
    });
    // 表示用項目(campaignId/campaignName/location/propertyTypeLabel)を付与する。物件の住所
    // そのものは返さない=coarsePropertyLocation で市区町村+町名(丁目まで)に丸めたものだけ返す。
    // 広告ページの行は campaign/location/種別が無く、代わりに DMの種類の名前と広告の経路(utm)を返す。
    // 経路は訪問者の URL 由来の自由な文字列(200字まで)=連絡先を書き込めるので、自由記述と同じ条件でだけ返す(内部レビュー 2026-10-20)。
    const freeTextVisible = isPlainOwnerLevel(ownerDisplayConfig.phone) && isPlainOwnerLevel(ownerDisplayConfig.email);
    const extraById = new Map(
      filtered.map((r) => [
        r.id,
        r.draft && r.property
          ? {
              campaignId: r.draft.campaign.id,
              campaignName: r.draft.campaign.name,
              location: coarsePropertyLocation(r.property.address),
              propertyTypeLabel: propertyTypeLabel(r.property.propertyType),
              scenarioName: null as string | null,
              adRoute: null as string | null,
              lpUrl: null as string | null,
              sourcePage: null as string | null,
            }
          : {
              campaignId: null,
              campaignName: null,
              location: null,
              propertyTypeLabel: null,
              scenarioName: r.scenario?.name ?? null,
              adRoute: freeTextVisible && [r.utmSource, r.utmMedium, r.utmCampaign].some((v) => v)
                ? [r.utmSource, r.utmMedium, r.utmCampaign].map((v) => v ?? "-").join(" / ")
                : null,
              // 申し込まれたLP(公開名は個人情報ではない=権限に関係なく返す)。HP の申込は LP が無い=null。
              lpUrl: r.source === "public" ? publicLpUrl(r.publicSlug, publicPageCfg.trackingBaseUrl) : null,
              // HP の申込の送信元ページの題名。外から届く文字なので、経路(utm)と同じく電話・メールを素で見られる人だけ(@codex #888 P1)。
              sourcePage: r.source === "hp" && freeTextVisible ? (r.sourcePage ?? null) : null,
            },
      ]),
    );
    const followups = followupViewsForList(page, isPlainOwnerLevel(ownerDisplayConfig.email));
    const reviewById = new Map(
      filtered.map((r) => [r.id, {
        spamSuspect: r.spamSuspect,
        spamReason: r.spamReason ?? null,
        recaptchaScore: r.recaptchaScore ?? null,
        recaptchaUnverified: r.recaptchaUnverified ?? null,
      }]),
    );
    // 段階(査定実施・媒介契約・成約)とクリックIDの種類(google | yahoo | chatgpt)。広告から来た反響(公開ページ・HP)だけ(段階を記録できるのもこれだけ)。
    // クリックIDの値そのものは返さない。どちらも個人情報ではない。
    const adConversionById = new Map(
      filtered.filter((r) => isAdIntakeSource(r.source)).map((r) => [r.id, {
        stages: { appraisedAt: r.appraisedAt, mediationAt: r.mediationAt, closedAt: r.closedAt },
        clickIdKinds: lpClickIdKinds(r),
        // Google 広告用の CSV に出せるか(規則どおりの gclid があるか・CSV の出力と同じ条件)。
        csvEligible: hasCsvEligibleGclid(r),
      }]),
    );
    const adChannelById = new Map(
      filtered.filter((r) => isAdIntakeSource(r.source)).map((r) => [r.id, {
        channel: isAdChannel(r.adChannel) ? r.adChannel : ("unknown" as const),
        manual: r.adChannelManual,
      }]),
    );
    const inquiries = maskedRows.map((row) => ({
      ...row,
      adConversion: adConversionById.get(row.id) ?? null,
      // どの広告から来たか(広告から来た反響だけ・手紙の QR の申込は null=札を出さない)。
      adChannel: adChannelById.get(row.id) ?? null,
      review: reviewById.get(row.id) ?? null,
      followup: followups.get(row.id) ?? null,
      ...(extraById.get(row.id) ?? { campaignId: null, campaignName: null, location: null, propertyTypeLabel: null, scenarioName: null, adRoute: null, lpUrl: null, sourcePage: null }),
    }));
    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_inquiry_view",
      targetTable: "dm_inquiries",
      detail: { count: inquiries.length, viewedAt: new Date().toISOString(), filterChannel: listFilter.channel, filterOrigin: listFilter.origin },
    });
    return NextResponse.json(
      { inquiries, hasMore, nextCursor, counts, notifyRecipientCount },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
