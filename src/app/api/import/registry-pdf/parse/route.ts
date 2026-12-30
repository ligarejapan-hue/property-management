import { NextRequest } from "next/server";
import {
  getApiSession,
  getUserPermissions,
  ApiError,
  handleApiError,
  apiResponse,
} from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { parseRegistryText } from "@/lib/pdf-registry-parser";
import {
  extractTextFromPdf,
  getPdfExtractionSource,
  isPdfBuffer,
  type PdfExtractionSource,
} from "@/lib/pdf-extract";
import { assertImportJsonBodySize } from "@/lib/import-body-size";
import {
  hasDeterminedOwners,
  isFullCertificateText,
  hideHistoryNames,
  ownersFromRights,
  summarizeRegistryRightsWithReason,
} from "@/lib/registry-strike";

// ⚠**断定しない・貼り直しを命じない**(@codex #421 P2)。
//   判定は「取り出せた文字が50字未満」だけで、画像だけのPDFである証明ではない。
//   この文は抽出画面と確認画面の**両方**に出るので、無条件に「貼り付けてください」と
//   書くと、**使える抽出結果まで捨てさせてしまう**。画面のバナーと同じ条件付きにする。
const SCANNED_PDF_WARNING =
  "PDF本文を十分に抽出できませんでした。画像化された謄本PDFの可能性があります。読み取れた内容が不足している場合は、本文をテキストにして貼り付けてください。";

const FULL_CERTIFICATE_REVIEW_WARNING =
  "全部事項の謄本から読んだ所有者に、確認が必要な点があります（「登記の現況」の注記を参照）。謄本を見て確かめてから登録してください。";
const FULL_CERTIFICATE_PREVIEW_WARNING =
  "全部事項の謄本から今の所有者を判定できませんでした。謄本を見て所有者を入力してください。";

// ---------- POST /api/import/registry-pdf/parse ----------
// プレビュー専用: PDF または テキストを受け取り、解析結果だけを返す。
// DB への書き込みは行わない。
//
// リクエスト形式:
//   multipart/form-data  → file: PDF binary  (+ optional fileName)
//   application/json     → { text: string, fileName?: string }

export async function POST(request: NextRequest) {
  try {
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);

    if (!hasPermission(perms, "import", "write")) {
      throw new ApiError(403, "取込の権限がありません", "FORBIDDEN");
    }

    const contentType = request.headers.get("content-type") ?? "";
    let text = "";
    let fileName = "registry.pdf";
    let isPdfUpload = false;
    let pdfBuffer: Buffer | null = null;

    if (contentType.includes("multipart/form-data")) {
      isPdfUpload = true;
      // --- PDF バイナリ受信 ---
      const formData = await request.formData();
      const file = formData.get("file");

      if (!file || typeof file === "string") {
        throw new ApiError(400, "ファイルが指定されていません", "NO_FILE");
      }

      fileName = (file as File).name ?? "registry.pdf";
      const arrayBuffer = await (file as File).arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      if (!isPdfBuffer(buffer)) {
        throw new ApiError(
          400,
          "PDFファイルではありません (magic bytes 不一致)",
          "INVALID_PDF",
        );
      }

      pdfBuffer = buffer;
      try {
        text = await extractTextFromPdf(buffer);
      } catch (err) {
        throw new ApiError(
          422,
          `PDFテキスト抽出に失敗しました: ${err instanceof Error ? err.message : "不明なエラー"}`,
          "PDF_PARSE_FAILED",
        );
      }
    } else {
      // --- テキスト直接受信 (後方互換) ---
      // body 全体をバッファする前に過大サイズを弾く(2026-08-02 監査: PDF 経路と姿勢を揃える)。

      assertImportJsonBodySize(request);

      const body = await request.json();
      if (!body?.text || typeof body.text !== "string") {
        throw new ApiError(400, "text フィールドが必要です", "NO_TEXT");
      }
      text = body.text;
      fileName = body.fileName ?? "registry.txt";
    }

    // PDF アップロード経路のみ判定。テキスト貼り付けは利用者が意図的に投入しているため embedded_text 固定
    const extractionSource: PdfExtractionSource = isPdfUpload
      ? getPdfExtractionSource(text)
      : "embedded_text";
    const isLikelyScanned = extractionSource === "likely_scanned";

    const parsed = parseRegistryText(text);
    if (isLikelyScanned && !parsed.warnings.includes(SCANNED_PDF_WARNING)) {
      parsed.warnings = [SCANNED_PDF_WARNING, ...parsed.warnings];
    }

    // 全部事項の「今も効力のある登記」の要約（下線＝抹消事項を読む）。表示専用で、
    // 物件・所有者への反映には使わない（反映は別PR）。失敗しても null で続ける。
    // 画像だけのPDFは文字も下線も読めないので作らない。
    const judged = isLikelyScanned
      ? { rights: null, notJudged: null }
      : await summarizeRegistryRightsWithReason({ pdf: pdfBuffer, text });
    const rights = judged.rights;
    // 抹消済みの事項の名前（過去の名義人・消えた権利の権利者）は、謄本を見る権限と所有者を見る
    // 権限の両方がある人にだけ返す。無い人には件数と、名前を伏せた目的だけ（画面で隠すだけにしない）。
    const canSeeHistoryNames =
      hasPermission(perms, "registry_pdf", "preview") && hasPermission(perms, "owner", "read");

    // 全部事項の所有者は、判定結果（今の所有者）で確認画面を埋める。所有者事項向けの
    // 読み取りは全部事項では住所の切れ端・旧所有者を拾うため使わない（process.ts と同じ方針）。
    // 判定できなければ空にして、利用者に謄本を見て入力してもらう。
    if (isFullCertificateText(text)) {
      if (rights && hasDeterminedOwners(rights)) {
        parsed.owners = ownersFromRights(rights);
      } else if (rights && rights.currentOwners.length > 0) {
        // 判定は出たが確認の要る注記がある（旧氏名が残る等）。下書きとして見せ、人に確かめてもらう
        parsed.owners = ownersFromRights(rights);
        parsed.warnings = [...parsed.warnings, FULL_CERTIFICATE_REVIEW_WARNING];
      } else {
        parsed.owners = [];
        parsed.warnings = [...parsed.warnings, FULL_CERTIFICATE_PREVIEW_WARNING];
      }
    }

    return apiResponse({
      fileName,
      extractedTextLength: text.length,
      extractionSource,
      isLikelyScanned,
      // Phase F-2a: scanned 検知時の UI 強化（テキスト貼り付け導線）用に、
      // 抽出ソース判定と埋込テキスト文字数をまとめて非破壊で返す。
      // 既存 isLikelyScanned / extractionSource は維持。
      // 文字数（length）のみで本文・raw text は含めない（PII / AuditLog 方針と整合）。
      extraction: {
        source: extractionSource,
        embeddedTextLength: text.length,
      },
      parsed,
      rights: rights && !canSeeHistoryNames ? hideHistoryNames(rights) : rights,
      // 30ページを超える全部事項は下線の判定をしない（null のままだと「権利部が無い」と見分けられない）
      rightsNotJudged: isFullCertificateText(text) ? judged.notJudged : null,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
