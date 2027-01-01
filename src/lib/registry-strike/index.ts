/**
 * 謄本の「今も効力のある登記」の要約を作る入口。
 *
 * - PDF があれば、図形の下線（抹消の印）まで読んで判定する。
 * - テキスト貼り付けなど PDF が無いときは、「N番…抹消」の登記だけから判定する。
 * - どちらも**失敗したら null**（取込・プレビューは従来どおり続ける）。
 *
 * ⚠ 結果には氏名・住所が入る。ログ・AuditLog・エラー文に出さないこと。
 */
import { analyzeRegistryRights, type RegistryRightsSummary } from "./analyze";
import { extractStrikeLinesFromPdf, RegistryPdfPageLimitError } from "./extract";
import { extractStrikeLinesInWorker } from "./extract-worker";
import { PDF_READ_TIMEOUT } from "@/lib/pdf-read-timeout";
import type { RegistryRightsNotJudged } from "./history";
import { linesFromPlainText } from "./lines";

export type { RegistryRightsSummary, RegistryFormerOwner, RegistryCancelledEntry } from "./analyze";
export { hideHistoryNames, maskPurpose, REGISTRY_PAGE_LIMIT_NOTE, type RegistryRightsNotJudged } from "./history";
export { REGISTRY_STRIKE_MAX_PAGES } from "./extract";

/**
 * 全部事項（権利部の甲区がある謄本）の文章か。
 * 所有者事項には権利部が無い。pdf-parse の文字は「権 利 部 （ 甲 区 ）」のように空白が入るので詰めて見る。
 */
export function isFullCertificateText(text: string): boolean {
  const c = text.replace(/[\s　]/g, "");
  return c.includes("権利部") && c.includes("甲区");
}

/** 全部事項で今の所有者を判定できなかったときの警告（氏名・住所は含めない）。 */
export const FULL_CERTIFICATE_OWNERS_UNDETERMINED_WARNING =
  "全部事項の謄本から今の所有者を判定できなかったため、所有者は反映していません。謄本を見て所有者を確認・入力してください。";

/** 判定結果の「今の所有者」を、取込の所有者の形にする。 */
export function ownersFromRights(
  rights: RegistryRightsSummary,
): { name: string; address: string | null; share: string | null }[] {
  return rights.currentOwners.map((o) => ({ name: o.name, address: o.address, share: o.share }));
}

/**
 * 判定結果の今の所有者を、**自動で**反映してよいか。
 * 甲区を読めて、1人以上を、確認の要る注記なしで判定できたときだけ true。
 * （例: 古い氏名に下線があるのに変更の付記を読めない → 旧氏名が残るので false）
 */
export function hasDeterminedOwners(rights: RegistryRightsSummary): boolean {
  return rights.hasKouku && rights.currentOwners.length > 0 && rights.ownersConfirmed;
}

export async function summarizeRegistryRights(input: {
  pdf?: Buffer | null;
  text: string;
}): Promise<RegistryRightsSummary | null> {
  return (await summarizeRegistryRightsWithReason(input)).rights;
}

/**
 * 要約と、判定しなかったときの理由（page_limit = ページの上限を超えた / failed = 読めなかった）。
 * 画面で「判定していません」と伝えるために使う。理由に本文・氏名は入らない。
 *
 * @param input.timeoutMs 渡したときだけ、PDF を別のスレッドで読み、その時間で止める
 *   （extract-worker.ts）。**時間切れは「読めない」にせず code=PDF_READ_TIMEOUT を投げる**
 *   （一時的な重さで「判定できない」と確定させない。呼び出し側があとで試し直す）。
 */
export async function summarizeRegistryRightsWithReason(input: {
  pdf?: Buffer | null;
  text: string;
  timeoutMs?: number;
}): Promise<{ rights: RegistryRightsSummary | null; notJudged: RegistryRightsNotJudged | null }> {
  try {
    // PDF があれば図形の下線まで読む。無ければ下線の情報は無い（=下線の判定はしていない）。
    const rights = input.pdf
      ? analyzeRegistryRights(
          input.timeoutMs === undefined
            ? await extractStrikeLinesFromPdf(input.pdf)
            : await extractStrikeLinesInWorker(input.pdf, input.timeoutMs),
          { underlineChecked: true },
        )
      : analyzeRegistryRights(linesFromPlainText(input.text), { underlineChecked: false });
    return { rights, notJudged: null };
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code === PDF_READ_TIMEOUT) throw e;
    // 本文や氏名を含みうるため、例外の中身は出さない
    return { rights: null, notJudged: e instanceof RegistryPdfPageLimitError ? "page_limit" : "failed" };
  }
}
