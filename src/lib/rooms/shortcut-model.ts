/**
 * iPhone のショートカットから 3D(Polycam・Scaniverse の書き出し)を受け取る(2026-12-25 発注者)。
 *
 * 本文はファイルそのもの(multipart ではない)。300MB を一度にメモリへ載せない:
 *   本文を流しながら 8MB ずつ読み、画面から入れたときと同じ形(chunked.ts=storageKey + ".partNNNN")で置く。
 *
 * 行の作り方も画面と同じ:
 *   1) 物件の行を押さえて「送っている途中」(model_upload)の行を作る(新しい部屋ならここで部屋も作る)
 *      = 数(1部屋10個)と合計(物件3GB)をここで確かめ、途中でサーバーが止まっても、1日後の掃除で消える
 *   2) 8MB ずつ置く
 *   3) 全部届いたら「送っている途中」から完成(model)に変える
 * 途中で失敗・切断したら、置いた分・行・(このために作った、ほかに何も入っていない)部屋を消す。
 * ⚠ログ・監査にファイル名・部屋名は出さない。
 */
import { randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { ApiError, type ApiSession } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRecordForWrite } from "@/lib/property-record-guard";
import { getStorage } from "@/lib/storage";
import { sweepStaleUploads } from "./chunked";
import {
  MAX_MODELS_PER_ROOM,
  MAX_ROOMS_PER_PROPERTY,
  MAX_ROOM_MODEL_BYTES,
  ROOM_FILE_KIND,
  ROOM_MODEL_FORMATS,
  ROOM_MODEL_FORMATS_LABEL,
  chunkCountFor,
  expectedChunkLength,
  roomModelFormatFromName,
  type RoomModelFormat,
} from "./constants";
import { safeUploadFileName } from "./file-name";
import { roomNameSchema } from "./input";
import {
  assertRoomStorageQuota,
  chunkKey,
  deleteStorageKeysBestEffort,
  isModelHeader,
  isUuid,
  modelFormatFromHeader,
  roomNotFound,
  roomStorageKey,
  storageKeysOfFiles,
} from "./server";
import { SHORTCUT_NEW_ROOM } from "./shortcut";

const ROUTE = "POST /api/shortcut/models";

/**
 * 本文の大きさ(Content-Length)を、本文を読む前に確かめる。無い=411・大きすぎ=413・空=422。
 * ⚠iPhone のショートカットの「本文を要求: ファイル」は Content-Length を付けて送る。
 */
export function declaredModelSize(headers: { get(name: string): string | null }): number {
  const header = headers.get("content-length");
  if (header === null || !/^\d+$/.test(header.trim())) {
    throw new ApiError(411, "Content-Length ヘッダが必要です(ショートカットの「本文を要求」を「ファイル」にしてください)", "LENGTH_REQUIRED");
  }
  const size = Number(header.trim());
  if (!Number.isSafeInteger(size)) throw new ApiError(413, "ファイルが大きすぎます", "PAYLOAD_TOO_LARGE");
  if (size === 0) throw new ApiError(422, "空のファイルです。3D のファイルを共有してください", "VALIDATION_ERROR");
  if (size > MAX_ROOM_MODEL_BYTES) {
    throw new ApiError(413, `3D のファイルは 1つ ${MAX_ROOM_MODEL_BYTES / 1024 / 1024}MB までです`, "PAYLOAD_TOO_LARGE");
  }
  return size;
}

export type ShortcutRoomTarget = { kind: "existing"; roomId: string } | { kind: "new"; roomName: string };

/** 送り先の部屋(?roomId=…・新しい部屋なら ?roomName=…)を読む。本文を読む前に確かめる。 */
export function parseShortcutRoomTarget(roomIdRaw: string | null, roomNameRaw: string | null): ShortcutRoomTarget {
  const roomId = (roomIdRaw ?? "").trim();
  if (roomId === "") {
    throw new ApiError(422, "部屋が選ばれていません。もう一度送ってください", "VALIDATION_ERROR");
  }
  if (roomId === SHORTCUT_NEW_ROOM) {
    const parsed = roomNameSchema.safeParse(roomNameRaw ?? "");
    if (!parsed.success) {
      throw new ApiError(422, parsed.error.issues[0]?.message ?? "部屋名を確かめてください", "VALIDATION_ERROR");
    }
    if (parsed.data === "") throw new ApiError(422, "新しい部屋の名前を入れてください(例: LDK・洋室1)", "VALIDATION_ERROR");
    return { kind: "new", roomName: parsed.data };
  }
  if (!isUuid(roomId)) throw roomNotFound();
  return { kind: "existing", roomId };
}

/** 3D ではないと分かっている拡張子(中身の先頭がたまたま合っても入れない。例: OBJ を固めた zip)。 */
const FOREIGN_EXTENSIONS = new Set([
  "obj", "fbx", "stl", "dae", "gltf", "zip", "usd", "usda", "usdc", "blend", "3ds", "las", "laz", "xyz", "pts", "e57", "dxf",
  "pdf", "jpg", "jpeg", "png", "heic", "mov", "mp4", "txt", "json",
]);

/**
 * 形式と、保存するファイル名を決める。
 * - 名前に対応している拡張子がある → その形式。中身の先頭も合っていること。
 * - 拡張子が無い(ショートカットの「名前」は拡張子が付かないことがある)→ 中身の先頭から決め、拡張子を足す。
 * - 3D ではない拡張子(zip・obj など)・中身から決められない → 入れない。
 */
export function decideModelFile(rawName: string | null, head: Buffer): { format: RoomModelFormat; fileName: string } {
  const unsupported = () =>
    new ApiError(422, `入れられない形式です。対応している形式: ${ROOM_MODEL_FORMATS_LABEL}`, "VALIDATION_ERROR");
  const name = safeUploadFileName(rawName ?? "", "");
  const byName = name === "" ? null : roomModelFormatFromName(name);
  if (byName) {
    if (!isModelHeader(byName, head)) {
      throw new ApiError(422, `ファイルの中身が形式と合いません。対応している形式: ${ROOM_MODEL_FORMATS_LABEL}`, "VALIDATION_ERROR");
    }
    return { format: byName, fileName: name };
  }
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (FOREIGN_EXTENSIONS.has(ext)) throw unsupported();
  const byHead = modelFormatFromHeader(head);
  if (!byHead) throw unsupported();
  const fileName = safeUploadFileName(`${name === "" ? "3D" : name}.${byHead}`, `3D.${byHead}`);
  if (roomModelFormatFromName(fileName) !== byHead) throw unsupported();
  return { format: byHead, fileName };
}

function cutOff(): ApiError {
  return new ApiError(400, "送っている途中で切れました。電波のよい所で、もう一度送ってください", "UPLOAD_INTERRUPTED");
}

/** 本文を、決まった大きさずつ読む道具(読みすぎた分は次へ回す)。 */
class BodyReader {
  private carry: Uint8Array | null = null;
  private done = false;
  constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

  /** ちょうど length バイト読む。足りないまま終わったら null。 */
  async take(length: number): Promise<Buffer | null> {
    const out = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
      let piece = this.carry;
      this.carry = null;
      if (!piece) {
        if (this.done) return null;
        let r: ReadableStreamReadResult<Uint8Array>;
        try {
          r = await this.reader.read();
        } catch {
          throw cutOff();
        }
        if (r.done) {
          this.done = true;
          return null;
        }
        piece = r.value;
      }
      const n = Math.min(piece.length, length - filled);
      out.set(piece.subarray(0, n), filled);
      filled += n;
      if (n < piece.length) this.carry = piece.subarray(n);
    }
    return out;
  }

  /** もう何も残っていないか(申告より多く送ってきていないか)。 */
  async atEnd(): Promise<boolean> {
    if (this.carry && this.carry.length > 0) return false;
    if (this.done) return true;
    try {
      for (;;) {
        const r = await this.reader.read();
        if (r.done) return true;
        if (r.value.length > 0) return false;
      }
    } catch {
      throw cutOff();
    }
  }

  async cancel(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }
}

export type ShortcutModelResult = {
  roomId: string;
  roomName: string;
  createdRoom: boolean;
  fileId: string;
  format: RoomModelFormat;
  fileSize: number;
};

/**
 * 本文を流しながら 3D を保存する。
 * ⚠呼ぶ前に、トークン・Content-Length・物件の編集の権限を確かめておくこと(route)。
 */
export async function receiveShortcutModel(
  body: ReadableStream<Uint8Array> | null,
  session: ApiSession,
  input: { propertyId: string; target: ShortcutRoomTarget; fileName: string | null; fileSize: number },
): Promise<ShortcutModelResult> {
  const { propertyId, target, fileSize } = input;
  if (!body) throw new ApiError(400, "送られた内容を読めませんでした", "BAD_REQUEST");
  // 今ある部屋へ入れるときは、本文を読む前に、その物件の部屋かを確かめる(別の物件の部屋の番号は、ここで断る)。
  // ⚠あとの取引の中でもう一度確かめる(その間に消されることがある)。
  if (target.kind === "existing") {
    const room = await prisma.propertyRoom.findFirst({ where: { id: target.roomId, propertyId }, select: { id: true } });
    if (!room) throw roomNotFound();
  }
  const reader = new BodyReader(body.getReader());
  const sizeMismatch = () => new ApiError(422, "送った大きさが合いません。もう一度送ってください", "VALIDATION_ERROR");

  let started: {
    fileId: string;
    roomId: string;
    roomName: string;
    storageKey: string;
    createdRoom: boolean;
    /** 新しい部屋を作ったときの更新日時(片付けで「作ったときのまま」かを確かめる)。 */
    roomUpdatedAt: Date | null;
  } | null = null;
  try {
    // 先頭の部分(8MB まで)を読んで、形式を決める。まだ何も置かない・行も作らない。
    const first = await reader.take(expectedChunkLength(fileSize, 0) as number);
    if (!first) throw cutOff();
    const { format, fileName } = decideModelFile(input.fileName, first);

    const newRoomId = target.kind === "new" ? randomUUID() : null;
    const roomId = newRoomId ?? (target as { roomId: string }).roomId;
    const storageKey = roomStorageKey(propertyId, roomId, format);

    const { created, stale } = await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, propertyId, session);
      let roomName: string;
      let roomUpdatedAt: Date | null = null;
      if (target.kind === "new") {
        const roomCount = await tx.propertyRoom.count({ where: { propertyId } });
        if (roomCount >= MAX_ROOMS_PER_PROPERTY) {
          throw new ApiError(422, `1つの物件の部屋は${MAX_ROOMS_PER_PROPERTY}までです`, "VALIDATION_ERROR");
        }
        const max = await tx.propertyRoom.aggregate({ where: { propertyId }, _max: { sortOrder: true } });
        const createdRoom = await tx.propertyRoom.create({
          data: { id: roomId, propertyId, name: target.roomName, sortOrder: (max._max.sortOrder ?? -1) + 1, createdById: session.id },
          select: { updatedAt: true },
        });
        roomName = target.roomName;
        roomUpdatedAt = createdRoom.updatedAt;
      } else {
        // ⚠別の物件の部屋の番号を送ってきても、ここで見つからない(propertyId も条件)。
        const room = await tx.propertyRoom.findFirst({ where: { id: roomId, propertyId }, select: { name: true } });
        if (!room) throw roomNotFound();
        roomName = room.name;
      }
      const staleRows = await sweepStaleUploads(tx, propertyId);
      const count = await tx.propertyRoomFile.count({
        where: { roomId, kind: { in: [ROOM_FILE_KIND.model, ROOM_FILE_KIND.modelUpload] } },
      });
      if (count >= MAX_MODELS_PER_ROOM) {
        throw new ApiError(422, `3D は 1部屋 ${MAX_MODELS_PER_ROOM}個までです`, "VALIDATION_ERROR");
      }
      await assertRoomStorageQuota(tx, propertyId, fileSize);
      const row = await tx.propertyRoomFile.create({
        data: {
          roomId,
          propertyId,
          kind: ROOM_FILE_KIND.modelUpload,
          storageKey,
          fileName,
          fileSize,
          mimeType: ROOM_MODEL_FORMATS[format].mimeType,
          createdById: session.id,
        },
        select: { id: true },
      });
      return { created: { fileId: row.id, roomName, roomUpdatedAt }, stale: staleRows };
    });
    started = {
      fileId: created.fileId,
      roomId,
      roomName: created.roomName,
      storageKey,
      createdRoom: newRoomId !== null,
      roomUpdatedAt: created.roomUpdatedAt,
    };
    await deleteStorageKeysBestEffort(storageKeysOfFiles(stale), ROUTE);

    // 8MB ずつ置く(メモリに載るのは 1つ分だけ)。
    const storage = getStorage();
    const count = chunkCountFor(fileSize);
    let part: Buffer | null = first;
    for (let index = 0; index < count; index++) {
      if (index > 0) part = await reader.take(expectedChunkLength(fileSize, index) as number);
      if (!part) throw cutOff();
      await storage.upload(part, { key: chunkKey(storageKey, index), mimeType: "application/octet-stream", fileName: "chunk" });
    }
    part = null;
    if (!(await reader.atEnd())) throw sizeMismatch();

    // 全部届いた=完成に変える(その間に部屋や行が消されていたら、置いた分を片付けて断る)。
    await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, propertyId, session);
      const res = await tx.propertyRoomFile.updateMany({
        where: { id: created.fileId, roomId, propertyId, kind: ROOM_FILE_KIND.modelUpload },
        data: { kind: ROOM_FILE_KIND.model },
      });
      if (res.count !== 1) throw roomNotFound();
      await tx.propertyRoom.update({ where: { id: roomId }, data: { updatedAt: new Date() } });
    });

    if (started.createdRoom) {
      await writeAuditLog({
        userId: session.id,
        action: "room_create",
        targetTable: "property_rooms",
        targetId: roomId,
        detail: { propertyId, hasArea: false, viaApiToken: true },
      });
    }
    await writeAuditLog({
      userId: session.id,
      action: "room_model_upload",
      targetTable: "property_rooms",
      targetId: roomId,
      detail: { propertyId, fileId: created.fileId, format, fileSize, viaApiToken: true },
    });
    return { roomId, roomName: created.roomName, createdRoom: started.createdRoom, fileId: created.fileId, format, fileSize };
  } catch (error) {
    await reader.cancel();
    if (started) await discardShortcutModel(session, propertyId, started, fileSize);
    throw error;
  }
}

/** 途中で失敗したときの片付け: 置いた分・行・(このために作って、ほかに何も入っていない)部屋を消す。 */
async function discardShortcutModel(
  session: ApiSession,
  propertyId: string,
  started: { fileId: string; roomId: string; storageKey: string; createdRoom: boolean; roomUpdatedAt: Date | null },
  fileSize: number,
): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await lockPropertyRecordForWrite(tx, propertyId, session);
      // ⚠完成(model)になったあとは消さない(完成に変える取引が通ったあとで、監査の書き込みだけ失敗したとき)。
      await tx.propertyRoomFile.deleteMany({ where: { id: started.fileId, propertyId, kind: ROOM_FILE_KIND.modelUpload } });
      if (started.createdRoom && started.roomUpdatedAt) {
        // 消すのは「作ったときのまま・空」の部屋だけ。
        // - ほかの人が何か入れていたら残す(files が空でない)。
        // - ほかの人が部屋名・面積・並び順を直していたら残す(@codex #917 P2)。部屋の行は直すたびに更新日時が変わる
        //   (@updatedAt)ので、作ったときの更新日時と同じ=誰も触っていない、で見分ける。
        await tx.propertyRoom.deleteMany({
          where: { id: started.roomId, propertyId, updatedAt: started.roomUpdatedAt, files: { none: {} } },
        });
      }
    });
  } catch (err) {
    // 片付けの失敗は、元の失敗を隠さない。
    // ⚠ここで終わらない(@codex #917 P2): 送っている間に物件そのものが消されると、物件の行を押さえられず
    //   ここへ来る。そのとき行はもう無い(物件と一緒に消えた)ので、下で「行が無い」を確かめて、置いた分を消す。
    //   行が残っている(DB の一時的な失敗など)なら置いた分は消さない=1日後の掃除が行と一緒に消す。
    console.error("[property_rooms] shortcut model cleanup failed", { route: ROUTE, errorName: err instanceof Error ? err.name : "Unknown" });
  }
  // 行が残っているか(確かめられないときは「残っている」として、置いた分を消さない)。
  const still = await prisma.propertyRoomFile
    .findFirst({ where: { id: started.fileId }, select: { id: true } })
    .catch(() => ({ id: started.fileId }));
  // 行が残っている(完成した・片付けられなかった)なら、置いた分は消さない。
  if (still) return;
  await deleteStorageKeysBestEffort(
    storageKeysOfFiles([{ storageKey: started.storageKey, thumbKey: null, kind: ROOM_FILE_KIND.modelUpload, fileSize }]),
    ROUTE,
  );
}
