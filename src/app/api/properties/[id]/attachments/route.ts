import { randomUUID } from "node:crypto";
import { readRegistryHeadForSave, registryTypeFromText } from "@/lib/attachments/registry-count-classify";
import { NextRequest } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { loadRegistryNameSeqs } from "@/lib/attachments/registry-name-seq";
import { registryVisibilityWhere } from "@/lib/attachments/registry-visibility";
import { fillBasicInfoFromRegistryPdfBestEffort } from "@/lib/registry-pdf/fill-areas";
import { registryFillNotice } from "@/lib/registry-basic-info";
import { lockPropertyRow } from "@/lib/property-record-guard";
import {
  getApiSession,
  getUserPermissions,
  ApiError,
  handleApiError,
  apiResponse,
} from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";
import {
  getStorage,
  validateFile,
  ALLOWED_ATTACHMENT_MIMES,
} from "@/lib/storage";
import { normalizeFileUrlsInRecord } from "@/lib/url-normalize";
import { assertImportJsonBodySize, assertImportMultipartBodySize } from "@/lib/import-body-size";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_PDF_UPLOAD_BYTES,
  isPdfByMimeOrName,
  pdfTooLargeToAcceptMessage,
} from "@/lib/pdf-compress/policy";
import { fitPdfToLimit, reserveLargePdfSlot } from "@/lib/pdf-compress/fit";
import { extractHeadTextFromPdf, isPdfBuffer } from "@/lib/pdf-extract";
import { docColumnsForNewAttachment } from "@/lib/doc-classify/assign";
import { scheduleAppraisalDraft } from "@/lib/appraisal-deck/schedule";
import { isGeneralAppraisalPdf } from "@/lib/appraisal-deck/source";
import { parseScopeInput } from "@/lib/attachments/deal-scope";
import { autoMarkRegistryObtainedBestEffort } from "@/lib/registry-status-auto";
import { isMovedFromGeneral, latestTypeChanges, type TypeChangeAuditReader } from "@/lib/attachments/registry-move";

const ATTACHMENT_TYPES = ["general", "registry"] as const;
type AttachmentType = (typeof ATTACHMENT_TYPES)[number];

/**
 * 書類の自動判別に使う PDF の文字(先頭2ページ・15秒まで)。
 * 読めなくても登録は続ける(判別は名前だけ・当たらなければ「その他」に落ちるだけ)。
 * ⚠謄本(registry)はここに来ない(段階・種類を付けない)。
 */
async function textForClassification(buffer: Buffer, mimeType: string): Promise<string | null> {
  if (mimeType !== "application/pdf" || !isPdfBuffer(buffer)) return null;
  try {
    return await extractHeadTextFromPdf(buffer);
  } catch {
    return null;
  }
}

const registerAttachmentSchema = z.object({
  fileName: z.string().min(1, "ファイル名は必須です"),
  fileUrl: z.string().min(1, "ファイルURLは必須です"),
  fileSize: z.number().int().min(0, "ファイルサイズは0以上です"),
  mimeType: z.string().min(1, "MIMEタイプは必須です"),
  type: z.enum(ATTACHMENT_TYPES).optional(),
});

function normalizeAttachmentType(raw: unknown): AttachmentType {
  if (typeof raw === "string" && (ATTACHMENT_TYPES as readonly string[]).includes(raw)) {
    return raw as AttachmentType;
  }
  return "general";
}

// ---------- GET /api/properties/:id/attachments ----------

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id: propertyId } = await params;
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);

    if (!hasPermission(perms, "property", "read")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }

    // field_staff スコープ: 担当外の物件は閲覧不可（物件詳細 API と同じ判定を共有）
    const property = await prisma.property.findUnique({
      where: { id: propertyId },
      select: { id: true, createdBy: true, assignedTo: true },
    });
    if (!property) {
      throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
    }
    if (!canAccessPropertyRecord(session, property)) {
      throw new ApiError(403, "この物件を閲覧する権限がありません", "FORBIDDEN");
    }

    const attachments = await prisma.attachment.findMany({
      where: {
        targetType: "property",
        targetId: propertyId,
        isDeleted: false,
        // 謄本PDFは registry_pdf:preview の無い人に行ごと返さない(元のファイル名が届かないように)。
        ...registryVisibilityWhere(perms),
      },
      include: {
        uploader: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    // 謄本の名前の「同じ分の何番目か」(`_2`)。ダウンロード・ゴミ箱と同じ数え方(削除済みも数える)。
    const registryNameSeqs = await loadRegistryNameSeqs(
      prisma,
      attachments.filter((a) => a.type === "registry"),
    );
    // 「謄本に移す」で移した謄本だけ「通常に戻す」を出す(操作の記録で見分ける・2026-12-14 発注者 案A)。
    const typeChanges = await latestTypeChanges(
      prisma as unknown as TypeChangeAuditReader,
      attachments.filter((a) => a.type === "registry").map((a) => a.id),
    );

    // 過去保存の絶対URL（http://host:3000/uploads/...）を相対パスに正規化
    return apiResponse({
      data: attachments.map((a) => {
        const row = normalizeFileUrlsInRecord(a);
        return a.type === "registry"
          ? {
              ...row,
              registryNameSeq: registryNameSeqs.get(a.id) ?? 1,
              movedFromGeneral: isMovedFromGeneral(typeChanges.get(a.id)),
            }
          : row;
      }),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

// ---------- POST /api/properties/:id/attachments ----------
// Accepts multipart/form-data with "file" field, OR JSON for metadata-only.

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  let releaseSlot = () => {};
  try {
    const { id: propertyId } = await params;
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);

    if (!hasPermission(perms, "property", "write")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }

    const property = await prisma.property.findUnique({
      where: { id: propertyId },
      // buildingName/roomNo/address は、そろえた名前(docTitle)の「物件名号室」に使う。
      select: { id: true, createdBy: true, assignedTo: true, buildingName: true, roomNo: true, address: true },
    });
    if (!property) {
      throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
    }
    if (!canAccessPropertyRecord(session, property)) {
      throw new ApiError(403, "この物件を編集する権限がありません", "FORBIDDEN");
    }

    const contentType = request.headers.get("content-type") ?? "";

    let fileName: string;
    let fileUrl: string;
    let fileSize: number;
    let mimeType: string;
    let attachmentType: AttachmentType = "general";
    let originalSize: number | null = null;
    // 書類の自動判別に使う本文(PDF のときだけ・謄本は対象外)。
    let classificationText: string | null = null;
    // 謄本PDFの中身(面積を読む・2026-10-25)。ファイルを受け取った謄本のときだけ。
    let registryBuffer: Buffer | null = null;
    let registryType: "owner" | "all" | null = null;
    let registryHeadText: string | null = null;
    // どの取引の書類か(未指定=未区分)。取引はこの物件のものかをロックの中で確かめる。
    let dealScope: { dealId: string | null; dealCommon: boolean } | null = null;

    if (contentType.includes("multipart/form-data")) {
      // ⚠formData() はボディ全体をメモリに読む。大きいPDF(自動圧縮の対象)を受けるので、
      //   読む前に Content-Length で上限(50MB)を見る(取込系と同じ守り方)。
      assertImportMultipartBodySize(request, MAX_PDF_UPLOAD_BYTES);
      // 圧縮が要るかもしれない大きさなら、本文を読む前に圧縮の席を取る(埋まっていれば 503)。
      releaseSlot = reserveLargePdfSlot(request);
      const formData = await request.formData();
      const file = formData.get("file");
      if (!file || !(file instanceof Blob)) {
        throw new ApiError(422, "ファイルが必要です", "VALIDATION_ERROR");
      }

      attachmentType = normalizeAttachmentType(formData.get("type"));
      // どの取引の書類か(共通/取引の id・2026-11-04)。空=未区分(あとで決める)。
      const rawScope = formData.get("dealScope");
      if (typeof rawScope === "string" && rawScope !== "") {
        const parsed = parseScopeInput(rawScope);
        if (!parsed) throw new ApiError(422, "取引の指定が読めません", "VALIDATION_ERROR");
        if (!hasPermission(perms, "deal", "read")) {
          throw new ApiError(403, "取引を見る権限がないため、取引を選んで入れられません", "FORBIDDEN");
        }
        dealScope = parsed;
        // ⚠保存する前にも確かめる(断ったときに保存先へファイルを残さない・@codex P2)。確定はロックの中でもう一度。
        if (parsed.dealId) {
          const deal = await prisma.deal.findFirst({ where: { id: parsed.dealId, propertyId }, select: { id: true } });
          if (!deal) throw new ApiError(422, "この物件の取引ではありません", "VALIDATION_ERROR");
        }
      }

      fileName = (file as File).name ?? "file";
      fileSize = file.size;
      mimeType = file.type || "application/octet-stream";

      // 空ファイル拒否（拡張子だけのプレースホルダ等を防ぐ）
      if (fileSize <= 0) {
        throw new ApiError(422, "空ファイルはアップロードできません", "VALIDATION_ERROR");
      }

      // 謄本PDFは PDF のみ許可（MIME or 拡張子フォールバック）
      if (attachmentType === "registry") {
        const isPdfMime = mimeType === "application/pdf";
        const isPdfExt = fileName.toLowerCase().endsWith(".pdf");
        if (!isPdfMime && !isPdfExt) {
          throw new ApiError(
            422,
            "謄本PDFは PDF ファイルのみアップロードできます",
            "VALIDATION_ERROR",
          );
        }
        // MIME が空/octet-stream で来ても拡張子で PDF と判定された場合は補正
        if (!isPdfMime && isPdfExt) {
          mimeType = "application/pdf";
        }
      }

      // 通常の添付も、MIME が空・不明で拡張子が .pdf なら PDF として扱う(@codex PR#498 P2)。
      //   ⚠中身が本当に PDF かは、読んだ後に先頭の %PDF- で確かめる(下)。
      const pdfByName = attachmentType !== "registry" && mimeType !== "application/pdf" &&
        isPdfByMimeOrName(mimeType, fileName);
      if (pdfByName) mimeType = "application/pdf";

      // ⚠**謄本以外の PDF** は、8MB を超えていたら自動で縮める(発注者決定 2026-10-09)。
      //   謄本は課金して取った原本なので縮めない。8MB 以下の PDF には手を触れない。
      //   圧縮前の原本は残さない(決定)。
      // ⚠保存してよい上限は 20MB(発注者決定 2026-10-19・謄本も PDF 以外も同じ)。
      //   縮めて 8MB まで届かなくても、20MB 以下なら保存する(fitPdfToLimit)。
      const compressible = attachmentType !== "registry" && mimeType === "application/pdf";
      if (compressible && fileSize > MAX_PDF_UPLOAD_BYTES) {
        throw new ApiError(422, pdfTooLargeToAcceptMessage(), "VALIDATION_ERROR");
      }

      const validate = () => {
        const validationError = validateFile(fileSize, mimeType, ALLOWED_ATTACHMENT_MIMES, MAX_ATTACHMENT_BYTES);
        if (validationError) {
          throw new ApiError(422, validationError, "VALIDATION_ERROR");
        }
      };
      // 縮めないもの(謄本・PDF以外)は、これまでどおり読む前に断る。
      if (!compressible) validate();

      let buffer: Buffer = Buffer.from(await file.arrayBuffer());
      if (pdfByName && !isPdfBuffer(buffer)) {
        throw new ApiError(422, "PDFファイルではありません", "VALIDATION_ERROR");
      }
      if (compressible) {
        const fitted = await fitPdfToLimit(buffer);
        buffer = fitted.buffer;
        fileSize = buffer.length;
        originalSize = fitted.originalSize;
        // 大きさの検査は**縮めた後**の実物で行う。
        validate();
      }
      if (attachmentType !== "registry") {
        classificationText = await textForClassification(buffer, mimeType);
      } else {
        registryBuffer = buffer;
        // 本文から全部事項か所有者事項かが分かれば、種別の列に入れる(2026-12-12 発注者決定・分からなければ空のまま)。
        //   読んだ文字は基本情報への反映にも使う(同じ PDF を2回読まない)。
        registryHeadText = await readRegistryHeadForSave(buffer);
        registryType = registryTypeFromText(registryHeadText);
      }

      const ext = fileName.split(".").pop() ?? "bin";
      const subdir = attachmentType === "registry" ? "registry" : "attachments";
      // key に randomUUID を含め、同一物件・同一ミリ秒の upload でも衝突しない
      // （general / registry とも。key 非再利用は /uploads の key 由来 ETag/304 の
      //   前提であり、registry でも同一ms衝突による storage 上書きを防ぐ。
      //   registry の配信方針(no-store/generic filename/監査)はここでは不変）。
      const key = `properties/${propertyId}/${subdir}/${Date.now()}-${randomUUID()}.${ext}`;

      const storage = getStorage();
      const result = await storage.upload(buffer, { key, mimeType, fileName });
      fileUrl = result.url;
    } else {
      // ⚠この口は proxy を通らない(大きいPDFのため・src/proxy.ts)ので、JSON も
      //   読む前に大きさを見る(メタ情報だけなので 64KB で十分)。
      assertImportJsonBodySize(request, 64 * 1024);
      const body = await request.json();
      const data = registerAttachmentSchema.parse(body);
      fileName = data.fileName;
      fileUrl = data.fileUrl;
      fileSize = data.fileSize;
      mimeType = data.mimeType;
      attachmentType = normalizeAttachmentType(data.type);

      if (attachmentType === "registry" && mimeType !== "application/pdf") {
        throw new ApiError(
          422,
          "謄本PDFは PDF ファイルのみアップロードできます",
          "VALIDATION_ERROR",
        );
      }

      const validationError = validateFile(fileSize, mimeType, ALLOWED_ATTACHMENT_MIMES, MAX_ATTACHMENT_BYTES);
      if (validationError) {
        throw new ApiError(422, validationError, "VALIDATION_ERROR");
      }
    }

    // ⚠**親の物件行をロックしてから作る**(@codex #399 R7 P2 → #402)。
    //   有料取得の二重課金ガードは購入ロックの where で「謄本PDFが無いこと」を
    //   検査する。この route はロック無しの単独 create だったため、**作成が確定する
    //   直前のミリ秒**に検査が通り二重課金の余地が残っていた(型が registry の場合)。
    //   ⚠registry 以外の添付も同じ扱いにする=「物件配下を書き換える tx は親を先に
    //   ロック」の書き込み規約(#364)に全 type で揃える。ロックは作成の一瞬だけ。
    const attachment = await prisma.$transaction(async (tx) => {
      await lockPropertyRow(tx, propertyId);
      // 選んだ取引は、この物件の取引だけ(別の物件の取引に付けさせない)。
      if (dealScope?.dealId) {
        const deal = await tx.deal.findFirst({ where: { id: dealScope.dealId, propertyId }, select: { id: true } });
        if (!deal) throw new ApiError(422, "この物件の取引ではありません", "VALIDATION_ERROR");
      }
      // 書類の自動整理(2026-10-23): 謄本以外は名前と本文から段階・種類を当て、名前をそろえる。
      //   当たらなければ4列とも null(=その他・元の名前のまま)。同じ名前には連番。
      //   ⚠ロックの中で既存の名前を読む=同時に2件入れても同じ名前にならない。
      let docColumns = {};
      if (attachmentType !== "registry") {
        const existing = await tx.attachment.findMany({
          where: { targetType: "property", targetId: propertyId, isDeleted: false, docTitle: { not: null } },
          select: { docTitle: true },
        });
        docColumns = docColumnsForNewAttachment(
          { fileName, text: classificationText },
          {
            property: { buildingName: property.buildingName, roomNo: property.roomNo, address: property.address },
            takenTitles: new Set(existing.map((e) => e.docTitle).filter((t): t is string => t !== null)),
          },
        );
      }
      return tx.attachment.create({
        data: {
          targetType: "property",
          targetId: propertyId,
          propertyId,
          type: attachmentType,
          ...(attachmentType === "registry" ? { registryCertificateType: registryType } : {}),
          fileName,
          fileUrl,
          fileSize,
          originalSize,
          mimeType,
          uploadedBy: session.id,
          ...docColumns,
          ...(dealScope ?? {}),
        },
        include: {
          uploader: { select: { id: true, name: true } },
        },
      });
    });

    await writeAuditLog({
      userId: session.id,
      action: "create",
      targetTable: "attachments",
      targetId: attachment.id,
      detail: {
        propertyId,
        fileName,
        ...(originalSize !== null ? { compressedFrom: originalSize, compressedTo: fileSize } : {}),
        ...(dealScope ? { dealId: dealScope.dealId, dealCommon: dealScope.dealCommon } : {}),
      },
    });

    // 査定報告書(種類が「査定書・査定報告書」の PDF)を直接付けたら、応答のあとで「査定のご報告」の
    // 下書きを作る(2026-11-11 発注者・失敗しても添付はそのまま)。
    if (isGeneralAppraisalPdf(attachment)) {
      scheduleAppraisalDraft({ attachmentId: attachment.id, propertyId, userId: session.id });
    }

    // 謄本を添付したら、未取得の登記状況を取得済に(2026-11-06 発注者・取得中は変えない)。
    if (attachmentType === "registry") {
      await autoMarkRegistryObtainedBestEffort({ propertyId, changedBy: session.id });
    }

    // 謄本PDFを添付したら、面積・地番・家屋番号・構造・築年月を読んで空の欄に入れる(2026-10-25・11-01 発注者)。
    // ⚠添付そのものは成功させる=読めない・失敗しても添付は残す(読めないことは画面に出す)。
    let registryNotice: string | null = null;
    if (registryBuffer) {
      registryNotice = registryFillNotice(
        await fillBasicInfoFromRegistryPdfBestEffort({ propertyId, pdf: registryBuffer, changedBy: session.id, headText: registryHeadText }),
      );
    }

    return apiResponse({ ...normalizeFileUrlsInRecord(attachment), registryNotice }, 201);
  } catch (error) {
    return handleApiError(error);
  } finally {
    releaseSlot();
  }
}
