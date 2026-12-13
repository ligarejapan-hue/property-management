import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { handleApiError, parseJsonBody, ApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { requireSaleDmWriteAccess } from "@/lib/sale-dm-letter/route-guard";
import { markVariantsFrozen, markLpVariantsFrozen } from "@/lib/sale-dm-letter/freeze";

/**
 * 確定(confirmed)した宛先を、確定前(draft)に戻す(2026-12-13 発注者決定)。
 * 間違えて確定したときの直し方。本文はそのまま残し、確定だけを外す。
 *
 * - 送付済み(sent)の宛先は戻さない。途中で送付済みになった宛先が1通でも混ざったら全体を断る
 *   (確定の一括と同じ「黙って減らさない」)。
 * - 型の「一度確定した印」(template_frozen_at)は残す=戻す前に立てる(設計 §2.4。確定の証拠は
 *   ここで消えるので、消える前に列へ固定する。確定のときにもう立っているはずだが、二重の備え)。
 *   取り消しても、その型の文面は変えられないまま。
 * - 権限は確定と同じ: 売却DMの書き込み権限・自分の発送だけ・現地担当は作成か担当の物件の宛先だけ。
 * - ロック順序(設計 §2.3/§2.8): dm_variants → dm_lp_variants → 物件親行 → 子行(draft)。
 *   先読み〜ロックの間に型の割当が変わったら中止してやり直してもらう(確定の一括と同じ扱い)。
 */
const unconfirmSchema = z.object({ ids: z.array(z.string().uuid()).min(1).max(500) });

export async function POST(request: NextRequest) {
  try {
    const { session } = await requireSaleDmWriteAccess();
    const { ids } = unconfirmSchema.parse(await parseJsonBody(request));
    const uniqueIds = [...new Set(ids)];
    const where = {
      id: { in: uniqueIds },
      status: "confirmed" as const,
      campaign: { createdBy: session.id },
      ...(session.role === "field_staff"
        ? { property: { OR: [{ createdBy: session.id }, { assignedTo: session.id }] } }
        : {}),
    };

    const count = await prisma.$transaction(async (tx) => {
      // ①先読み(ロック無し)。戻す対象と、その型・物件だけを拾う。
      const pre = await tx.dmRecipientDraft.findMany({
        where,
        select: { id: true, variantId: true, lpVariantId: true, propertyId: true },
      });
      if (pre.length !== uniqueIds.length) {
        throw new ApiError(
          409,
          "確定済みでない宛先(送付済み・未確定・見つからない)が含まれています。画面を開き直してからやり直してください",
          "STATE_CHANGED",
        );
      }

      const variantIds = [...new Set(pre.map((d) => d.variantId))].sort();
      if (variantIds.length > 0) {
        await tx.$queryRaw`SELECT id FROM dm_variants WHERE id = ANY(${variantIds}::uuid[]) ORDER BY id FOR UPDATE`;
      }
      const lpVariantIds = [...new Set(pre.map((d) => d.lpVariantId).filter((x): x is string => !!x))].sort();
      if (lpVariantIds.length > 0) {
        await tx.$queryRaw`SELECT id FROM dm_lp_variants WHERE id = ANY(${lpVariantIds}::uuid[]) ORDER BY id FOR UPDATE`;
      }
      // 物件親行を全ロールで掴む(送付済みにする処理=mark-sent は物件親行→子行で直列化する)。
      const propertyIds = [...new Set(pre.map((d) => d.propertyId))].sort();
      if (propertyIds.length > 0) {
        await tx.$queryRaw`SELECT id FROM properties WHERE id = ANY(${propertyIds}::uuid[]) ORDER BY id FOR UPDATE`;
      }
      // 現地担当は担当範囲を**ロックを保持したまま**見直す(確定の一括と同じ)。
      if (session.role === "field_staff" && propertyIds.length > 0) {
        const visible = await tx.property.findMany({
          where: { id: { in: propertyIds }, OR: [{ createdBy: session.id }, { assignedTo: session.id }] },
          select: { id: true },
        });
        if (visible.length !== propertyIds.length) {
          throw new ApiError(
            409,
            "担当が変わった宛先が含まれています。画面を開き直してからやり直してください",
            "SCOPE_CHANGED",
          );
        }
      }

      // ②子行(draft)をロックしてから読み直す。
      const draftIds = pre.map((d) => d.id).sort();
      await tx.$queryRaw`SELECT id FROM dm_recipient_drafts WHERE id = ANY(${draftIds}::uuid[]) ORDER BY id FOR UPDATE`;
      const drafts = await tx.dmRecipientDraft.findMany({
        where: { ...where, id: { in: draftIds } },
        select: { id: true, variantId: true, lpVariantId: true },
      });
      if (drafts.length !== uniqueIds.length) {
        throw new ApiError(
          409,
          "途中で送付済みになった宛先などが含まれています。画面を開き直してからやり直してください",
          "STATE_CHANGED",
        );
      }
      // 先読み〜ロックの間に、ロックしていない型へ移っていたら中止(ロック順序を崩さない)。
      const lockedVariantIds = new Set(variantIds);
      const lockedLpIds = new Set(lpVariantIds);
      if (
        drafts.some((d) => !lockedVariantIds.has(d.variantId)) ||
        drafts.some((d) => d.lpVariantId && !lockedLpIds.has(d.lpVariantId))
      ) {
        throw new ApiError(
          409,
          "宛先の型の割当が変わりました。画面を開き直してからやり直してください",
          "VARIANT_CHANGED",
        );
      }

      // ⚠確定を外す前に、その型へ凍結印を立てる(印は残す=発注者決定 2026-12-13)。
      await markVariantsFrozen(tx, drafts.map((d) => d.variantId));
      await markLpVariantsFrozen(tx, drafts.map((d) => d.lpVariantId));

      const result = await tx.dmRecipientDraft.updateMany({
        where: { id: { in: draftIds }, status: "confirmed" },
        data: { status: "draft", confirmedAt: null },
      });
      if (result.count !== uniqueIds.length) {
        throw new ApiError(
          409,
          "途中で送付済みになった宛先などが含まれています。画面を開き直してからやり直してください",
          "STATE_CHANGED",
        );
      }
      return result.count;
    });

    // 件数と日時だけ(宛名・住所・本文は載せない)。
    await writeAuditLog({
      userId: session.id,
      action: "sale_dm_drafts_unconfirm",
      targetTable: "dm_recipient_drafts",
      detail: { count, unconfirmedAt: new Date().toISOString() },
    });
    return NextResponse.json({ count }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}
