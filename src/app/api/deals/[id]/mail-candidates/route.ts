import { NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { handleApiError } from "@/lib/api-helpers";
import { requireDeal } from "@/lib/deals/guard";
import { loadMailSendConfig } from "@/lib/mail/mail-config";
import { loadCompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { screenSendableFiles } from "@/lib/agent-inquiry/material-send-service";
import { dealDocumentTitle } from "@/lib/deals/documents/issue";
import { DEAL_MAIL_LIMITS, DEAL_MAIL_MAX_RECIPIENTS } from "@/lib/deals/mail-send-limits";
import {
  DEFAULT_DEAL_MAIL_BODY,
  DEFAULT_DEAL_MAIL_SUBJECT,
  IDENTITY_WARNING,
  REGISTRY_WARNING,
  dealAttachmentCandidates,
  fillDealMailTemplate,
  isUsableSelfEmail,
} from "@/lib/deals/mail-send";
import {
  canReadDealProperty,
  loadDealAttachments,
  loadDealForMail,
  loadDealMailDocs,
  loadScopeDeals,
} from "@/lib/deals/mail-send-service";

const NO_STORE = { "Cache-Control": "no-store" };
type Ctx = { params: Promise<{ id: string }> };

/**
 * 「メールで送る」の小窓の中身: 送れる書類(PDF)・送れる取引の添付・前に送った宛先・最初の件名と本文。
 * 取引を見られる人なら開ける。添付は、その物件の添付を見られる人だけ(見られない人は空)。
 */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const { session, perms } = await requireDeal("read");
    const id = z.string().uuid().parse((await ctx.params).id);
    const deal = await loadDealForMail(id);
    const [me, config, company, docs] = await Promise.all([
      prisma.user.findUnique({ where: { id: session.id }, select: { name: true, email: true } }),
      loadMailSendConfig(),
      loadCompanyProfile(),
      loadDealMailDocs(id),
    ]);

    const attachments: {
      id: string; fileName: string; fileSize: number; type: "general" | "registry" | "identity"; createdAt: Date; warning: string | null;
    }[] = [];
    if (deal.propertyId && (await canReadDealProperty(deal.propertyId, session, perms))) {
      const [rows, deals] = await Promise.all([loadDealAttachments(deal.propertyId), loadScopeDeals(deal.propertyId)]);
      const candidates = dealAttachmentCandidates(rows, deal, deals, perms);
      // 送信と同じ記録の判定を通ったものだけ出す(まとめて引く=ファイルの数によらず決まった回数)。
      const screened = await screenSendableFiles(candidates, perms, { propertyId: deal.propertyId, allowIdentity: true });
      for (const r of candidates) {
        const g = screened.get(r.id)!;
        if (!g.ok) continue;
        const type = g.effectiveType === "registry" ? "registry" : g.identity ? "identity" : "general";
        attachments.push({
          id: r.id, fileName: r.fileName, fileSize: r.fileSize, type, createdAt: r.createdAt,
          warning: [g.effectiveType === "registry" ? REGISTRY_WARNING : null, g.identity ? IDENTITY_WARNING : null]
            .filter(Boolean)
            .join(" / ") || null,
        });
      }
    }

    // この取引で前に送れた宛先(控えは除く・新しい順に 20 件)。
    const previous = await prisma.dealMailSendRecipient.findMany({
      where: { send: { dealId: id }, isSelfCopy: false, result: "sent" },
      orderBy: { finishedAt: "desc" },
      distinct: ["toAddress"],
      take: 20,
      select: { toAddress: true },
    });

    const senderName = me?.name ?? "";
    const v = { dealName: deal.name, dealNo: deal.dealNo, companyName: company.nameJa, senderName };
    return NextResponse.json(
      {
        mailConfigured: config != null,
        fromAddress: config?.from ?? null,
        companyName: company.nameJa,
        me: { name: senderName, email: isUsableSelfEmail(me?.email) ? me!.email : null },
        subject: fillDealMailTemplate(DEFAULT_DEAL_MAIL_SUBJECT, v),
        body: fillDealMailTemplate(DEFAULT_DEAL_MAIL_BODY, v),
        documents: docs.map((d) => ({
          id: d.id, title: dealDocumentTitle(d.docType, d.variant), version: d.version,
          fileName: `${d.fileBaseName}.pdf`, issuedAt: d.issuedAt,
        })),
        attachments,
        previousRecipients: previous.map((p) => p.toAddress),
        limits: {
          maxTotalBytes: DEAL_MAIL_LIMITS.maxTotalBytes,
          maxFiles: DEAL_MAIL_LIMITS.maxFiles,
          maxRecipients: DEAL_MAIL_MAX_RECIPIENTS,
          subject: DEAL_MAIL_LIMITS.subject,
          body: DEAL_MAIL_LIMITS.body,
        },
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
