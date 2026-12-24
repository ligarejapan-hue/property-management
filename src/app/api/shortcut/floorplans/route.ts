/**
 * iPhone のショートカット用: 間取り図の PDF を受け取って部屋を作る(2026-12-25 発注者)。
 * POST Authorization: Bearer <API トークン>
 *      multipart/form-data { propertyId, roomName, file: PDF }
 *   → 201 { data: { propertyId, roomId, roomName, areaSqm, tatami, pageCount, url, message } }
 *
 * - 画面の「間取り図を入れる」と同じ確かめ・読み取り(floorplan-intake.ts)。面積はいちばん大きい値。
 * - 同じ名前の部屋があっても、いつも新しい部屋を足す(上書きしない=発注者決定)。
 * - ページの画像はここでは作らない。物件の「間取り・3D」タブを編集できる人が開いたときに、画面が作る。
 * - 受けるのは PDF だけ・8MB まで(SHORTCUT_FLOORPLAN_MAX_BYTES)。
 * - ⚠ログインの cookie では入れない道(門番の PUBLIC_EXACT_PATHS)。必ずトークンで確かめる。
 *   順番は「トークン → Content-Length → 本文」(大きい本文を読む前に断る)。
 */
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { ApiError, apiResponse, handleApiError } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { resolveApiTokenSession } from "@/lib/api-token/server";
import { assertImportMultipartBodySize } from "@/lib/import-body-size";
import { MAIL_CONFIG_ID } from "@/lib/mail/mail-config";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { getStorage } from "@/lib/storage";
import { areaStringFromCents } from "@/lib/rooms/area";
import { MAX_ROOMS_PER_PROPERTY, ROOM_AREA_SOURCE, ROOM_FILE_KIND } from "@/lib/rooms/constants";
import { readFloorplanUpload } from "@/lib/rooms/floorplan-intake";
import { roomNameSchema } from "@/lib/rooms/input";
import {
  assertRoomStorageQuota,
  deleteStorageKeysBestEffort,
  requireRoomPropertyFor,
  roomStorageKey,
} from "@/lib/rooms/server";
import {
  SHORTCUT_FLOORPLAN_MAX_BYTES,
  shortcutAreaFigures,
  shortcutPropertyUrl,
  shortcutResultMessage,
} from "@/lib/rooms/shortcut";

const ROUTE = "POST /api/shortcut/floorplans";

function field(form: FormData, name: string): string {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
}

/** アプリの入口(メール設定の「アプリの URL」→ NEXTAUTH_URL)。読めなければ null。 */
async function appBaseUrl(): Promise<string | null> {
  try {
    const row = await prisma.mailConfig.findUnique({ where: { id: MAIL_CONFIG_ID }, select: { appBaseUrl: true } });
    if (row?.appBaseUrl && row.appBaseUrl.trim() !== "") return row.appBaseUrl;
  } catch {
    // 読めなくても登録は成功させる(URL は道だけになる)
  }
  return process.env.NEXTAUTH_URL ?? null;
}

/** 失敗の返事にも、一番上に message(理由の文)と url(空)を足す。status とヘッダはそのまま。 */
async function withShortcutMessage(res: NextResponse): Promise<NextResponse> {
  const body: unknown = await res.json().catch(() => null);
  const error = body && typeof body === "object" ? (body as { error?: { message?: unknown } }).error : undefined;
  const message = typeof error?.message === "string" && error.message !== "" ? error.message : "送れませんでした。もう一度お試しください";
  const out = NextResponse.json({ ...(body && typeof body === "object" ? body : {}), message, url: "" }, { status: res.status });
  const retryAfter = res.headers.get("Retry-After");
  if (retryAfter) out.headers.set("Retry-After", retryAfter);
  out.headers.set("Cache-Control", "no-store");
  return out;
}

export async function POST(request: NextRequest) {
  try {
    const tokenSession = await resolveApiTokenSession(request.headers);
    assertImportMultipartBodySize(request, SHORTCUT_FLOORPLAN_MAX_BYTES);
    const contentType = request.headers.get("content-type") ?? "";
    if (!/^multipart\/form-data/i.test(contentType)) {
      throw new ApiError(415, "multipart/form-data で送ってください(propertyId・roomName・file)", "UNSUPPORTED_MEDIA_TYPE");
    }
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new ApiError(400, "送られた内容を読めませんでした", "BAD_REQUEST");
    }

    const propertyId = field(form, "propertyId").trim();
    if (propertyId === "") {
      // 探して1件も無かった行を選んだとき(値が空)。
      throw new ApiError(422, "物件が選ばれていません。探す言葉を変えて、もう一度送ってください", "VALIDATION_ERROR");
    }
    const { session } = await requireRoomPropertyFor(tokenSession, propertyId, "write");
    const nameParsed = roomNameSchema.safeParse(field(form, "roomName"));
    if (!nameParsed.success) {
      throw new ApiError(422, nameParsed.error.issues[0]?.message ?? "部屋名を確かめてください", "VALIDATION_ERROR");
    }
    const roomName = nameParsed.data;
    if (roomName === "") throw new ApiError(422, "部屋名を入れてください(例: LDK・洋室1)", "VALIDATION_ERROR");

    const { buffer, pageCount, candidates, fileName } = await readFloorplanUpload(form.get("file"), SHORTCUT_FLOORPLAN_MAX_BYTES);
    const best = candidates[0] ?? null;

    // 部屋の id を先に決める(置き場の名前に入る)。ファイルを置いてから、1つの取引で部屋とファイルの行を作る。
    const roomId = randomUUID();
    const key = roomStorageKey(propertyId, roomId, "pdf");
    const stored = await getStorage().upload(buffer, { key, mimeType: "application/pdf", fileName });
    const storedKey = stored.key || key;

    try {
      await prisma.$transaction(async (tx) => {
        await lockPropertyRecordForWrite(tx, propertyId, session);
        const count = await tx.propertyRoom.count({ where: { propertyId } });
        if (count >= MAX_ROOMS_PER_PROPERTY) {
          throw new ApiError(422, `1つの物件の部屋は${MAX_ROOMS_PER_PROPERTY}までです`, "VALIDATION_ERROR");
        }
        await assertRoomStorageQuota(tx, propertyId, buffer.length, []);
        const max = await tx.propertyRoom.aggregate({ where: { propertyId }, _max: { sortOrder: true } });
        await tx.propertyRoom.create({
          data: {
            id: roomId,
            propertyId,
            name: roomName,
            areaSqm: best === null ? null : areaStringFromCents(best),
            areaSource: best === null ? null : ROOM_AREA_SOURCE.pdf,
            sortOrder: (max._max.sortOrder ?? -1) + 1,
            createdById: session.id,
          },
        });
        await tx.propertyRoomFile.create({
          data: {
            roomId,
            propertyId,
            kind: ROOM_FILE_KIND.floorplanPdf,
            storageKey: storedKey,
            fileName,
            fileSize: buffer.length,
            mimeType: "application/pdf",
            pageCount,
            areaCandidates: candidates.map(areaStringFromCents),
            createdById: session.id,
          },
        });
      });
    } catch (error) {
      await deleteStorageKeysBestEffort([storedKey], ROUTE);
      throw error;
    }

    await writeAuditLog({
      userId: session.id,
      action: "room_create",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId, hasArea: best !== null, viaApiToken: true },
    });
    await writeAuditLog({
      userId: session.id,
      action: "room_floorplan_upload",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId, pageCount, areaCount: candidates.length, replaced: false, viaApiToken: true },
    });

    const url = shortcutPropertyUrl(await appBaseUrl(), propertyId);
    const message = shortcutResultMessage(roomName, best);
    // ⚠message・url は一番上にも置く(成功でも失敗でも必ずある)。iPhone のショートカットは、返事に無いキー
    //   (成功のときの error.message など)を読むと「キーパスを評価できません」で止まるため(2026-12-25 実機)。
    const res = apiResponse(
      { data: { propertyId, roomId, roomName, ...shortcutAreaFigures(best), pageCount, url, message }, message, url },
      201,
    );
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch (error) {
    return withShortcutMessage(handleApiError(error));
  }
}
