import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { ApiError, handleApiError, parseJsonBody } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { isPlainOwnerLevel } from "@/lib/dm-export";
import { requireSaleDmWriteAccess } from "@/lib/sale-dm-letter/route-guard";
import { parseInquiryForm, INQUIRY_ERROR_MESSAGES } from "@/lib/sale-dm-letter/inquiry-input";
import { AD_CHANNELS } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import { NOTIFY_NOT_NEEDED } from "@/lib/sale-dm-letter/inquiry-source";
import { checkPhoneReceivedAt, PHONE_RECEIVED_AT_ERROR_MESSAGES } from "@/lib/sale-dm-letter/inquiry-phone";

const text = z.string().max(2000).nullish();
const bodySchema = z.object({
  name: z.string().max(200),
  phone: z.string().max(100),
  email: text,
  contactTime: text,
  message: text,
  propertyAddress: text,
  /** どの広告から来たか(受けた人が選ぶ・分からなければ unknown)。 */
  adChannel: z.enum(AD_CHANNELS),
  /** 電話を受けた日時(ISO 8601・タイムゾーン付き)。無ければ今。 */
  receivedAt: z.string().datetime({ offset: true }).nullish(),
});

/**
 * 電話で受けた申込を「査定の申込」に手で登録する(2026-12-24 発注者承認)。source=phone。
 * - 守り: 売却DMの書き込み権限。現地担当は登録できない(宛先の無い申込は現地担当には見えない=自分で見られない行を作らせない)。
 *   電話番号・メールを平文で見られない人も登録できない(登録した中身を一覧で確かめられないため)。
 * - 入力の決まりは公開ページの申込と同じ(parseInquiryForm: 名前に数字・@ は不可・電話は10桁以上)。
 * - 社内向けの通知メール・受付メール・追客メールは送らない(notify_status=not_needed・auto_reply_status は既定の none)。
 * - どの広告から来たかは受けた人が選ぶ(unknown 以外を選んだら「手で直した」印)。
 * - 監査は どの広告から来たか・受けた日時・結果 だけ(名前・電話・メール・要望・所在地は書かない)。申込は targetId で辿る。
 */
export async function POST(request: NextRequest) {
  try {
    const { session, ownerDisplayConfig } = await requireSaleDmWriteAccess();
    if (session.role === "field_staff") {
      throw new ApiError(403, "電話の申込を登録する権限がありません", "FORBIDDEN");
    }
    if (!isPlainOwnerLevel(ownerDisplayConfig.phone) || !isPlainOwnerLevel(ownerDisplayConfig.email)) {
      throw new ApiError(403, "連絡先を表示する権限が無いため、電話の申込を登録できません", "FORBIDDEN");
    }
    const body = bodySchema.parse(await parseJsonBody(request));
    const fields: Record<string, string | null | undefined> = {
      name: body.name,
      phone: body.phone,
      email: body.email,
      contactTime: body.contactTime,
      message: body.message,
      propertyAddress: body.propertyAddress,
      // 公開ページの「個人情報の取り扱いへの同意」の欄は、電話を受けた社内の人が入れる登録には無い(電話口で伺った内容)。
      consent: "yes",
    };
    const parsed = parseInquiryForm((k) => fields[k] ?? null);
    if (parsed.kind !== "ok") {
      const errors = parsed.kind === "invalid" ? parsed.errors : [];
      throw new ApiError(400, errors.map((e) => INQUIRY_ERROR_MESSAGES[e]).join(" ") || "入力をご確認ください", "VALIDATION_ERROR");
    }
    const now = new Date();
    const receivedAt = body.receivedAt ? new Date(body.receivedAt) : now;
    const check = checkPhoneReceivedAt(receivedAt, now);
    if (!check.ok) throw new ApiError(400, PHONE_RECEIVED_AT_ERROR_MESSAGES[check.reason], "INVALID_RECEIVED_AT");

    const v = parsed.value;
    const created = await prisma.dmInquiry.create({
      data: {
        source: "phone",
        submittedAt: receivedAt,
        name: v.name,
        phone: v.phone,
        email: v.email,
        contactPref: null,
        contactTime: v.contactTime,
        message: v.message,
        propertyAddress: v.propertyAddress,
        adChannel: body.adChannel,
        adChannelManual: body.adChannel !== "unknown",
        notifyStatus: NOTIFY_NOT_NEEDED,
      },
      select: { id: true },
    });

    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_inquiry_phone_create",
      targetTable: "dm_inquiries",
      targetId: created.id,
      detail: {
        adChannel: body.adChannel,
        receivedAt: receivedAt.toISOString(),
        result: "created",
      },
    });
    return NextResponse.json({ inquiry: { id: created.id } }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
