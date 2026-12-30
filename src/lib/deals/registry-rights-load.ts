import prisma from "@/lib/prisma";
import { isFullCertificateText, summarizeRegistryRightsWithReason } from "@/lib/registry-strike";
import type { BasePropertyKind } from "./constants";
import { isLandedKind, registryGapText, type RegistrySide } from "./crosscheck";
import { loadLandedCertificates } from "./crosscheck-load";
import { readRegistryPdf } from "./registry-pdf-read";
import type { DealRegistryResult, DealRegistryState } from "./registry-rights";

export { readRegistryPdf };

/** 見る添付の数(全部事項を探して新しい順に)。 */
const CANDIDATES = 5;

/**
 * 取引の物件の謄本のうち、全部事項の最新の1件を読んで判定する(計画 段5c-2 の読み替え 1・2)。
 * 手で取り込んだ謄本は種別が空なので、本文で全部事項かを見分ける。所有者事項(owner)は見ない。
 * ⚠結果には氏名が入る。ログ・監査に出さない(例外の中身も出さない)。
 */
export async function loadDealRegistryRights(propertyId: string | null): Promise<DealRegistryState> {
  if (!propertyId) return { status: "none" };
  const rows = await prisma.attachment.findMany({
    where: {
      propertyId, type: "registry", isDeleted: false,
      OR: [{ registryCertificateType: null }, { registryCertificateType: { not: "owner" } }],
    },
    orderBy: { createdAt: "desc" },
    take: CANDIDATES,
    select: { id: true, fileUrl: true, registryCertificateType: true, createdAt: true },
  });
  for (const a of rows) {
    const pdf = await readRegistryPdf(a.fileUrl);
    if (!pdf) {
      // 全部事項と分かっている添付が読めなければ判定できない。種別が空なら次を見る。
      if (a.registryCertificateType === "all") return { status: "unreadable" };
      continue;
    }
    if (!isFullCertificateText(pdf.text)) {
      // 全部事項と分かっている添付が全部事項として読めない(画像だけの PDF など)=判定できない(@codex)。種別が空なら所有者事項かもしれないので次を見る。
      if (a.registryCertificateType === "all") return { status: "unreadable" };
      continue;
    }
    const { rights: summary, notJudged } = await summarizeRegistryRightsWithReason({ pdf: pdf.body, text: pdf.text });
    if (summary) return { status: "ok", attachmentCreatedAt: a.createdAt.toISOString(), summary };
    // 30ページを超えて判定しなかったときだけ理由を付ける(画面で「判定していません」と伝える)。
    return notJudged === "page_limit" ? { status: "unreadable", reason: "page_limit" } : { status: "unreadable" };
  }
  return { status: "none" };
}

const SIDE_ORDER: Record<RegistrySide, number> = { 土地: 0, 建物: 1 };

/**
 * 取引の画面の「登記の現況」。土地のある物件(戸建・土地・一棟)は、数値照合と同じ読み方で
 * 土地・建物(筆・棟)ごとに最新の全部事項を1通ずつ読む(新しい1通だけを読むと、土地の抵当権を見落とす)。
 * 区分などは今までどおり、全部事項の最新の1件。
 * ⚠結果には氏名が入る。ログ・監査に出さない(例外の中身も出さない)。
 */
export async function loadDealRegistryRightsForDeal(
  propertyId: string | null, kindBase: BasePropertyKind | null, targetParcels: readonly string[] | null,
): Promise<DealRegistryResult> {
  if (!propertyId) return { status: "none" };
  if (!isLandedKind(kindBase)) return loadDealRegistryRights(propertyId);
  const data = await loadLandedCertificates(propertyId, { kindBase, includeOwners: false, targetParcels });
  // 全部事項が1通も無い(所有者事項だけ)ときは今までどおり何も出さない。
  // 読めない・土地か建物か決められない・多すぎる謄本があれば、黙って隠さず「判定できない」(抵当権を見落とさない)。
  if (!data.certs.length) {
    if (data.uncertain && data.uncertain !== "no_full_certificate") return { status: "unreadable" };
    // 全部事項はあるが、この取引の土地・建物のものが無い=書類確認書と同じく「謄本がありません」を出す。
    const gap = data.readAny && data.uncertain === null ? registryGapText(data.missing, null, data.missingParcels) : null;
    return gap ? { status: "parts", parts: [], gap } : { status: "none" };
  }
  const parts = [...data.certs]
    .sort((a, b) => SIDE_ORDER[a.side] - SIDE_ORDER[b.side])
    .map((c) => ({
      side: c.side,
      state: c.summary
        ? { status: "ok" as const, attachmentCreatedAt: c.createdAt, summary: c.summary }
        : c.notJudged === "page_limit" ? { status: "unreadable" as const, reason: "page_limit" as const } : { status: "unreadable" as const },
    }));
  return { status: "parts", parts, gap: registryGapText(data.missing, data.uncertain, data.missingParcels) };
}
