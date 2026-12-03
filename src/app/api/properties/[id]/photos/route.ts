import { HEIF_UPLOAD_REJECTED_MESSAGE, isHeifUpload } from "@/lib/heic-photo-rules";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import {
  getApiSession,
  getUserPermissions,
  handleApiError,
  apiResponse,
  ApiError,
} from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { hasPermission } from "@/lib/permissions";
import { canAccessPropertyRecord } from "@/lib/property-access";
import {
  getStorage,
  validateFile,
  ALLOWED_PHOTO_MIMES,
} from "@/lib/storage";
import { normalizeFileUrlsInRecord, normalizeFileUrl } from "@/lib/url-normalize";
import { storeUploadedThumbnail } from "@/lib/photo-thumbnail-server";
import { usableThumbnailUrl } from "@/lib/photo-thumbnail-rules";

// ---------- GET /api/properties/[id]/photos ----------

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);

    if (!hasPermission(permissions, "property", "read")) {
      throw new ApiError(403, "物件閲覧の権限がありません", "FORBIDDEN");
    }

    const property = await prisma.property.findUnique({
      where: { id },
      select: { id: true, createdBy: true, assignedTo: true },
    });

    if (!property) {
      throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
    }

    if (!canAccessPropertyRecord(session, property)) {
      throw new ApiError(403, "この物件を閲覧する権限がありません", "FORBIDDEN");
    }

    const photos = await prisma.propertyPhoto.findMany({
      where: { propertyId: id },
      orderBy: { sortOrder: "asc" },
      include: {
        photographer: { select: { id: true, name: true } },
      },
    });

    // fileUrl のみ storage key から /uploads/{key} 形へ canonical 化する。
    // 販売図面エディタは /uploads/ か data: のみ受理し、ギャラリー表示も同一オリジンの
    // 認可済み /uploads/ を叩く必要があるため（server backend で /{bucket}/{key} や絶対URL
    // でも key を解決。local backend は /uploads/{key} のまま＝挙動不変。解決不能な外部URLは
    // 表示用 normalizeFileUrl にフォールバック）。
    // thumbnailUrl は表示用正規化のまま返す。2026-12-03(案A)から /uploads 認可はサーバーが作ったサムネイル
    // (元の写真名-thumb.jpg・元の写真がこの物件の置き場にあるもの)も逆引きする。一覧はそれだけを表示に使い
    // (listPhotoSrc / usableThumbnailUrl)、それ以外は認可済みの fileUrl を出す。
    const storage = getStorage();
    const canonFileUrl = (url: string | null | undefined): string | null | undefined => {
      if (url == null) return url;
      const key = storage.keyFromUrl(url);
      return key ? `/uploads/${key}` : normalizeFileUrl(url);
    };
    return apiResponse({
      data: photos.map((p) => {
        const normalized = normalizeFileUrlsInRecord(p);
        return { ...normalized, fileUrl: canonFileUrl(p.fileUrl) };
      }),
    });
  } catch (error) {
    return handleApiError(error);
  }
}

// ---------- POST /api/properties/[id]/photos ----------
// Accepts multipart/form-data with a "file" field, OR JSON body for metadata-only.

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);

    if (!hasPermission(permissions, "property", "write")) {
      throw new ApiError(403, "物件編集の権限がありません", "FORBIDDEN");
    }

    const property = await prisma.property.findUnique({
      where: { id },
      select: { id: true, createdBy: true, assignedTo: true },
    });

    if (!property) {
      throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
    }

    if (!canAccessPropertyRecord(session, property)) {
      throw new ApiError(403, "この物件を編集する権限がありません", "FORBIDDEN");
    }

    const contentType = request.headers.get("content-type") ?? "";

    let fileUrl = "";
    let thumbnailUrl: string | null = null;
    let fileName = "photo.jpg";
    let fileSize = 0;
    let mimeType = "image/jpeg";

    if (contentType.includes("multipart/form-data")) {
      // Real file upload via storage adapter
      const formData = await request.formData();
      const file = formData.get("file");
      if (!file || !(file instanceof Blob)) {
        throw new ApiError(422, "ファイルが必要です", "VALIDATION_ERROR");
      }

      fileName = (file as File).name ?? "photo.jpg";
      fileSize = file.size;
      mimeType = file.type || "image/jpeg";

      const validationError = validateFile(fileSize, mimeType, ALLOWED_PHOTO_MIMES);
      if (validationError) {
        throw new ApiError(422, validationError, "VALIDATION_ERROR");
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      // HEIC/HEIF はそのまま保存しない(Safari 以外で表示できない・撮影場所も残る)。
      // 画面は送る前に JPEG に変える(2026-12-03)。ここに来るのは古い画面のままのときなど。
      if (isHeifUpload({ type: mimeType, name: fileName, head: buffer.subarray(0, 16) })) {
        throw new ApiError(422, HEIF_UPLOAD_REJECTED_MESSAGE, "VALIDATION_ERROR");
      }
      const ext = fileName.split(".").pop() ?? "jpg";
      // key に randomUUID を含め、同一物件・同一ミリ秒の upload でも衝突しない
      // （key 非再利用は /uploads の key 由来 ETag/304 の前提。uploads-etag.ts 参照）。
      const key = `properties/${id}/photos/${Date.now()}-${randomUUID()}.${ext}`;

      const storage = getStorage();
      const result = await storage.upload(buffer, { key, mimeType, fileName });
      fileUrl = result.url;
      // 一覧用の小さな写真(ブラウザが作って thumbnail 欄で送る・2026-12-03 案A)。
      // 使えない・無いときは元の写真だけで保存する(一覧は元の写真で出る)。
      thumbnailUrl =
        (await storeUploadedThumbnail(formData, result.key || key, storage, "POST /api/properties/[id]/photos")) ??
        usableThumbnailUrl(result.thumbnailUrl);
    } else {
      // JSON metadata-only (legacy / URL-based)
      const body = await request.json();
      fileUrl = body.url ?? body.fileUrl ?? "";
      // ⚠呼び出し側が渡すサムネイルの URL は受け取らない(一覧に出すのはサーバーが作ったものだけ・
      //   /uploads の認可がサムネイルの URL でも引くようになったため、他人の key を登録させない)。
      thumbnailUrl = null;
      fileName = body.fileName ?? body.caption ?? "photo.jpg";
      fileSize = body.fileSize ?? 0;
      mimeType = body.mimeType ?? "image/jpeg";

      if (fileSize > 0 || mimeType !== "image/jpeg") {
        const validationError = validateFile(
          fileSize || 0,
          mimeType,
          ALLOWED_PHOTO_MIMES,
        );
        if (validationError) {
          throw new ApiError(422, validationError, "VALIDATION_ERROR");
        }
      }
    }

    // Get next sort order
    const maxSort = await prisma.propertyPhoto.aggregate({
      where: { propertyId: id },
      _max: { sortOrder: true },
    });
    const nextSort = (maxSort._max.sortOrder ?? -1) + 1;

    const photo = await prisma.propertyPhoto.create({
      data: {
        propertyId: id,
        fileUrl,
        thumbnailUrl,
        fileName,
        fileSize,
        mimeType,
        takenBy: session.id,
        sortOrder: nextSort,
      },
      // GET と同じ shape で返すために photographer を include する
      // （フロントが「全件再取得」する場合のためにも、レスポンス互換性が大事）
      include: {
        photographer: { select: { id: true, name: true } },
      },
    });

    await writeAuditLog({
      userId: session.id,
      action: "photo_upload",
      targetTable: "property_photos",
      targetId: photo.id,
      detail: { propertyId: id, fileName: photo.fileName },
    });

    return apiResponse({ data: normalizeFileUrlsInRecord(photo) }, 201);
  } catch (error) {
    return handleApiError(error);
  }
}
