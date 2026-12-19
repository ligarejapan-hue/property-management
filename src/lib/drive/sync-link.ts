/**
 * ドライブの見回り(第2段b)の1物件分。紐づけたフォルダの中だけを見て、
 * ①写しの名前合わせ ②アプリ→ドライブの複製 ③ドライブ→アプリの取り込み、の順に行う。
 * DB と保存場所の読み書きは `SyncRepo` に任せる(ここは手順だけ=偽物の repo でテストする)。
 * ⚠ファイル名・フォルダ名は所有者名を含み得る=戻り値・例外にはコードと件数だけを入れる。
 * ⚠削除・移動は同期しない。人が置いたファイル・フォルダの名前は変えない。
 */
import { createHash } from "node:crypto";
import { docStageOfKind, type DocStageCode } from "@/lib/doc-classify/classify";
import { MAX_FILE_SIZE } from "@/lib/storage/types";
import { isOwnerPiiDocument } from "@/lib/uploads-authorization";
import { DriveApiError, FOLDER_MIME, type DriveItem } from "./client";
import {
  outFileName,
  pickSideFolder,
  pickStageFolder,
  placementForRelPath,
  shouldCopyOut,
  sideOfDriveFolderName,
  skipReasonForDriveFile,
  stageFolderNameForCreate,
  type Placement,
  type SideContext,
} from "./sync-plan";

export type DriveFiles = {
  listChildren(folderId: string): Promise<DriveItem[]>;
  download(fileId: string): Promise<Buffer>;
  createFolder(parentId: string, name: string): Promise<string>;
  uploadFile(args: {
    parentId: string;
    name: string;
    mimeType: string;
    body: Buffer;
    appProperties: Record<string, string>;
  }): Promise<{ id: string; md5: string | null }>;
  rename(fileId: string, name: string): Promise<void>;
  /** 紐づけたフォルダがまだあるか(消された・ゴミ箱なら null か trashed)。 */
  getFolder(id: string): Promise<{ trashed: boolean; ownedByMe?: boolean } | null>;
  /** アプリが置いた写しをゴミ箱へ(複製のあとで本人確認書類などに直されたとき)。 */
  trash(fileId: string): Promise<void>;
};

/** 紐づけたフォルダが消された・ゴミ箱に入った(見回り全体の「一部のフォルダを読めませんでした」に数える)。 */
export class LinkedFolderMissingError extends Error {
  constructor() {
    super("linked_folder_missing");
    this.name = "LinkedFolderMissingError";
  }
}

export type LinkInfo = {
  id: string;
  propertyId: string;
  folderId: string;
  /** ほかの物件に紐づけたフォルダ(この中にあっても見ない)。 */
  otherLinkedFolderIds?: ReadonlySet<string>;
};

export type LedgerRow = {
  driveFileId: string;
  md5: string | null;
  direction: string;
  status: string;
  name: string;
  attachmentId: string | null;
  modifiedTime: Date | null;
  /**
   * どの紐づけの行か。null=紐づけを外したあとに残った行(紐づけを消しても台帳は消さない)。
   * repo は必ず入れる。省略はテストの便宜で「今も紐づいている物件の行」と同じ扱い。
   */
  folderLinkId?: string | null;
  /** 書いたときの物件(外したあとに残った行を、同じ物件に付け直したかの見分けに使う)。 */
  propertyId?: string | null;
};

/**
 * 台帳の行を「扱い済み」に数えるか。
 * - 今も紐づいている(この物件・ほかの物件の)行 → 数える(二度取り込まない・行を奪い合わない)
 * - 紐づけを外したあとに残った行 → 受け取り箱の行は物件に属さないので数える。
 *   ほかは同じ物件に付け直したときだけ数える(別の物件に付け直したら、その物件へ取り込む)
 */
export function ledgerRowCounts(row: LedgerRow, link: Pick<LinkInfo, "propertyId">): boolean {
  if (row.folderLinkId !== null) return true;
  if (row.status === "inbox") return true;
  return row.propertyId === link.propertyId;
}

export type OutCandidate = {
  id: string;
  type: string;
  docKind: string | null;
  docStage: string | null;
  docTitle: string | null;
  fileName: string;
  fileUrl: string;
  fileSize: number;
  mimeType: string;
  isDeleted: boolean;
  driveFileId: string | null;
};

export type LedgerWrite = {
  linkId: string;
  propertyId: string;
  item: Pick<DriveItem, "id" | "name" | "mimeType" | "md5" | "size" | "modifiedTime">;
  direction: "in" | "out";
  status: "imported" | "inbox" | "photo" | "duplicate" | "unsupported" | "failed" | "copied" | "matched" | "withdrawn";
  attachmentId?: string | null;
  error?: string | null;
};

export interface SyncRepo {
  /** この物件の台帳の行と、driveFileIds のどれかの行(ほかの物件の行も)。 */
  ledger(linkId: string, driveFileIds: string[]): Promise<LedgerRow[]>;
  /** 写しをゴミ箱へ入れた印(台帳の status=withdrawn)。 */
  markWithdrawn(driveFileId: string): Promise<void>;
  /**
   * 写しをゴミ箱へ入れたあとで通常の添付に戻ったもの(「通常に戻す」と見回りが行き違った・2026-12-19 @codex #856)の、
   * 添付の写しの id を外す=次の見回りでまた写す。その id のままのときだけ外す(外したら true)。
   */
  unlinkWithdrawnCopy(attachmentId: string, driveFileId: string): Promise<boolean>;
  /** 複製の候補(型 general・未削除・まだ写しが無い)と、写し済みの添付(名前合わせ用)。 */
  attachmentsForLink(propertyId: string): Promise<{ toCopy: OutCandidate[]; copied: OutCandidate[] }>;
  readAttachment(fileUrl: string): Promise<Buffer | null>;
  /** 添付に写しの id を付け、台帳に out を書く(同じ添付に既に付いていれば何もしない=false)。 */
  markCopied(attachmentId: string, write: LedgerWrite): Promise<boolean>;
  /** 添付に、台帳に既にあるドライブのファイルの id を付けるだけ(台帳は変えない)。 */
  linkExisting(attachmentId: string, driveFileId: string): Promise<boolean>;
  renameLedger(driveFileId: string, name: string): Promise<void>;
  record(write: LedgerWrite): Promise<void>;
  /**
   * 取り込み3種。⚠台帳の行(`ledger`)は**取り込みと同じ tx で**書く=取り込めたのに台帳が無い
   * (次の見回りでもう一度取り込む)状態を作らない。添付の行の id は台帳の attachmentId に入れる。
   */
  importAttachment(link: LinkInfo, item: DriveItem, body: Buffer, stageHint: DocStageCode | null, ledger: LedgerWrite): Promise<string>;
  importInbox(link: LinkInfo, item: DriveItem, body: Buffer, ledger: LedgerWrite): Promise<void>;
  importPhoto(link: LinkInfo, item: DriveItem, body: Buffer, ledger: LedgerWrite): Promise<void>;
  /** 「仕入/販売」「購入/売却」が両方あるとき、写しをどちらへ入れるかを決める物件の取引の状態。 */
  sideContext(propertyId: string): Promise<SideContext>;
}

export type LinkResult = {
  renamed: number;
  withdrawn: number;
  copied: number;
  matched: number;
  imported: number;
  inbox: number;
  photos: number;
  skipped: number;
  failed: number;
};

export const emptyLinkResult = (): LinkResult => ({
  renamed: 0,
  withdrawn: 0,
  copied: 0,
  matched: 0,
  imported: 0,
  inbox: 0,
  photos: 0,
  skipped: 0,
  failed: 0,
});

/** 読み書きの回数の上限(1回の見回りで全物件合わせて)。 */
export type Budget = { transfers: number };

export type TreeFile = { item: DriveItem; relPath: string[] };
export type TreeFolder = { item: DriveItem; parentId: string };

/** 道の深さ。直下の「仕入/販売」などは数えない(その中を物件フォルダの直下と同じに見る)。 */
function depthOf(relPath: readonly string[]): number {
  return relPath.length > 0 && sideOfDriveFolderName(relPath[0]) !== null ? relPath.length - 1 : relPath.length;
}

/**
 * 紐づけたフォルダの中を最大3階層まで見る(直下の「仕入/販売」などは階層に数えない・フォルダは最大 80 個まで開く)。
 * folders=開いたフォルダの中にあったフォルダ(親の id つき=側のフォルダの中の段階のフォルダを探すのに使う)。
 */
export async function walkLinkedFolder(
  drive: Pick<DriveFiles, "listChildren">,
  folderId: string,
  opts: { maxDepth?: number; maxFolders?: number; skipFolderIds?: ReadonlySet<string> } = {},
): Promise<{ direct: DriveItem[]; files: TreeFile[]; folders: TreeFolder[] }> {
  const maxDepth = opts.maxDepth ?? 3;
  const maxFolders = opts.maxFolders ?? 80;
  const files: TreeFile[] = [];
  const folders: TreeFolder[] = [];
  let direct: DriveItem[] = [];
  const queue: { id: string; relPath: string[] }[] = [{ id: folderId, relPath: [] }];
  let opened = 0;
  while (queue.length > 0 && opened < maxFolders) {
    const cur = queue.shift()!;
    opened++;
    const children = await drive.listChildren(cur.id);
    // 直下のフォルダ=複製先の候補。別の物件に紐づけたフォルダは入れない(そこへ複製しない・@codex #580 R2)
    if (cur.relPath.length === 0) direct = children.filter((c) => c.mimeType === FOLDER_MIME && !opts.skipFolderIds?.has(c.id));
    for (const c of children) {
      if (c.mimeType === FOLDER_MIME) {
        // ★別の物件に紐づけたフォルダの中は見ない(ほかの物件の書類を混ぜない・@codex #580 P1)
        if (opts.skipFolderIds?.has(c.id)) continue;
        folders.push({ item: c, parentId: cur.id });
        const next = [...cur.relPath, c.name];
        if (depthOf(next) <= maxDepth) queue.push({ id: c.id, relPath: next });
      } else {
        files.push({ item: c, relPath: cur.relPath });
      }
    }
  }
  return { direct, files, folders };
}

function isAuthError(e: unknown): boolean {
  return e instanceof DriveApiError && e.needsReconnect;
}

function errorCode(e: unknown): string {
  if (e instanceof DriveApiError) return `drive_${e.status}`;
  return "error";
}

function md5Of(buf: Buffer): string {
  return createHash("md5").update(buf).digest("hex");
}

function parseTime(s: string | null): Date | null {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * 複製に失敗した添付の待ち時間(このプロセスの中だけ・再起動で忘れる=もう一度試すだけ)。
 * 30分 → 1時間 → 2時間 …(最大1日)。成功したら忘れる。
 */
export class OutboundBackoff {
  private readonly state = new Map<string, { fails: number; untilMs: number }>();
  constructor(private readonly now: () => number = () => Date.now()) {}
  isDeferred(id: string): boolean {
    const s = this.state.get(id);
    return !!s && s.untilMs > this.now();
  }
  fail(id: string): void {
    const fails = (this.state.get(id)?.fails ?? 0) + 1;
    const waitMs = Math.min(30 * 60_000 * 2 ** (fails - 1), 24 * 60 * 60_000);
    this.state.set(id, { fails, untilMs: this.now() + waitMs });
  }
  ok(id: string): void {
    this.state.delete(id);
  }
}

const defaultBackoff = new OutboundBackoff();

/** 台帳にあるファイルは見ない。ただし失敗したものは、ドライブ側で更新されていればもう一度。 */
function alreadyHandled(row: LedgerRow | undefined, item: DriveItem): boolean {
  if (!row) return false;
  if (row.status !== "failed") return true;
  const m = parseTime(item.modifiedTime);
  return !(m && row.modifiedTime && m.getTime() > row.modifiedTime.getTime());
}

/**
 * 1物件分の見回り。認可切れ(401)は投げ直す(見回り全体を止めて「再接続が必要です」にする)。
 * それ以外の1件ごとの失敗は台帳に failed として残し、続ける。
 */
export async function syncOneLink(
  drive: DriveFiles,
  repo: SyncRepo,
  link: LinkInfo,
  budget: Budget,
  opts: { backoff?: OutboundBackoff } = {},
): Promise<LinkResult> {
  const backoff = opts.backoff ?? defaultBackoff;
  const r = emptyLinkResult();
  // 一覧の問い合わせは、消されたフォルダでも「空」を返す=先に在るかを確かめる(消えたら知らせる)
  const root = await drive.getFolder(link.folderId);
  if (!root || root.trashed) throw new LinkedFolderMissingError();
  const tree = await walkLinkedFolder(drive, link.folderId, { skipFolderIds: link.otherLinkedFolderIds });
  // 台帳はこの物件の行+いま見えるファイルの行(ほかの物件で扱い済みのファイルも二度は取り込まない)
  const ledger = await repo.ledger(link.id, tree.files.map((f) => f.item.id));
  // 紐づけを外したあとに残った行は、同じ物件に付け直したとき(と受け取り箱の行)だけ数える
  const ledgerById = new Map(ledger.filter((l) => ledgerRowCounts(l, link)).map((l) => [l.driveFileId, l]));
  const { toCopy, copied } = await repo.attachmentsForLink(link.propertyId);
  // ★台帳が無くても(この仕組みより前に外した紐づけ・残った行が別の物件のもの)、添付に残っている
  //   drive_file_id から扱い済みを組み立て直す=取り込み直さない・アプリの写しは写しとして扱う(@codex #580 R3)
  const treeById = new Map(tree.files.map((f) => [f.item.id, f.item]));
  for (const a of copied) {
    if (!a.driveFileId || ledgerById.has(a.driveFileId)) continue;
    const item = treeById.get(a.driveFileId);
    if (!item) continue;
    const ours = item.appSource === "app" && item.appAttachmentId === a.id;
    ledgerById.set(a.driveFileId, {
      driveFileId: a.driveFileId,
      md5: item.md5,
      direction: ours ? "out" : "in",
      status: ours ? "copied" : "imported",
      name: item.name,
      attachmentId: a.id,
      modifiedTime: null,
    });
  }
  // 中身がアプリにあるもの(失敗・形式外の行は数えない=失敗したファイルを「重複」にしない)
  const knownMd5 = new Set(
    [...ledgerById.values()]
      .filter((l) => l.status !== "failed" && l.status !== "unsupported")
      .map((l) => l.md5)
      .filter((m): m is string => !!m),
  );
  // 写しを入れる先の土台: 物件フォルダの直下に「仕入/販売」などがあれば、そのどちらか(初めて複製するときに決める)
  let target: { parentId: string; subfolders: DriveItem[] } | null = null;
  const copyTarget = async () => {
    if (target) return target;
    const side = await pickSideFolder(tree.direct, () => repo.sideContext(link.propertyId));
    target = side
      ? { parentId: side.id, subfolders: tree.folders.filter((f) => f.parentId === side.id).map((f) => f.item) }
      : { parentId: link.folderId, subfolders: tree.direct.filter((f) => sideOfDriveFolderName(f.name) === null) };
    return target;
  };

  // ① 写しの名前合わせ(種類を直して名前が変わったもの・アプリが置いた写しだけ)
  for (const a of copied) {
    if (!a.driveFileId) continue;
    const row = ledgerById.get(a.driveFileId);
    // ★写しをゴミ箱へ入れたのに、今は通常の添付(本人確認書類でもない)=「謄本に移す」のあとで「通常に戻す」を
    //   見回りと行き違いで押した。写しの id を外して、次の見回りでまた写す(外さないと二度と写らない・@codex #856 P2)。
    if (row && row.direction === "out" && row.status === "withdrawn" && a.type === "general" && !isOwnerPiiDocument(a)) {
      try {
        await repo.unlinkWithdrawnCopy(a.id, a.driveFileId);
      } catch (e) {
        if (isAuthError(e)) throw e;
        r.failed++;
      }
      continue;
    }
    if (!row || row.direction !== "out" || row.status !== "copied") continue;
    if (a.type === "registry" || isOwnerPiiDocument(a)) {
      // ★複製のあとで本人確認書類などに直されたもの・「謄本に移す」で謄本になったもの(2026-12-14)
      //   =アプリが置いた写しだけゴミ箱へ(名前は合わせない)。
      //   人が置いたファイル(matched)・取り込んだ原本には触らない
      try {
        await drive.trash(a.driveFileId);
        await repo.markWithdrawn(a.driveFileId);
        r.withdrawn++;
      } catch (e) {
        if (isAuthError(e)) throw e;
        r.failed++;
      }
      continue;
    }
    const want = outFileName(a);
    if (row.name === want) continue;
    try {
      await drive.rename(a.driveFileId, want);
      await repo.renameLedger(a.driveFileId, want);
      r.renamed++;
    } catch (e) {
      if (isAuthError(e)) throw e;
      r.failed++;
    }
  }

  // ② アプリ → ドライブ(複製)
  const driveByMd5 = new Map<string, DriveItem>();
  for (const f of tree.files) if (f.item.md5 && f.item.appSource !== "app") driveByMd5.set(f.item.md5, f.item);
  // ★持ち主が別のアカウントのフォルダ(共有されただけ)には複製しない=会社の書類を社外のドライブに置かない。
  //   取り込み(ドライブ → アプリ)はする
  const canCopyOut = root.ownedByMe !== false;
  for (const a of canCopyOut ? toCopy : []) {
    if (!shouldCopyOut(a)) continue;
    // 前の見回りで置けたのに記録できなかった写し(目印にこの添付の id)があれば、置き直さずに結ぶ
    const orphan = tree.files.find(
      (f) => f.item.appSource === "app" && f.item.appAttachmentId === a.id && !ledgerById.has(f.item.id),
    )?.item;
    if (orphan) {
      try {
        if (await repo.markCopied(a.id, { linkId: link.id, propertyId: link.propertyId, item: orphan, direction: "out", status: "copied", attachmentId: a.id })) {
          ledgerById.set(orphan.id, { driveFileId: orphan.id, md5: orphan.md5, direction: "out", status: "copied", name: orphan.name, attachmentId: a.id, modifiedTime: null });
          if (orphan.md5) knownMd5.add(orphan.md5);
          r.copied++;
        }
      } catch {
        r.failed++;
      }
      continue;
    }
    // ★失敗が続いている添付はしばらく待たせる(上限を使い切ってあとの書類・取り込みの番を奪わない)
    if (backoff.isDeferred(a.id)) continue;
    if (budget.transfers <= 0) break;
    budget.transfers--;
    try {
      const body = await repo.readAttachment(a.fileUrl);
      if (!body) {
        backoff.fail(a.id);
        r.failed++;
        continue;
      }
      const md5 = md5Of(body);
      const same = driveByMd5.get(md5);
      if (same && !ledgerById.has(same.id)) {
        // 人が同じ中身をドライブに置いてある=複製しない(その人のファイルを写しとして結ぶだけ・名前は変えない)
        if (await repo.markCopied(a.id, { linkId: link.id, propertyId: link.propertyId, item: same, direction: "out", status: "matched", attachmentId: a.id })) {
          ledgerById.set(same.id, { driveFileId: same.id, md5, direction: "out", status: "matched", name: same.name, attachmentId: a.id, modifiedTime: null });
          knownMd5.add(md5);
          r.matched++;
        }
        continue;
      }
      if (same) {
        // ドライブから取り込んだもの(受け取り箱から添付した など)=原本がドライブにある。複製し直さない
        if (await repo.linkExisting(a.id, same.id)) r.matched++;
        continue;
      }
      const stage = (docStageOfKind(a.docKind) ?? (a.docStage as DocStageCode | null)) || null;
      const t = await copyTarget();
      let folder = pickStageFolder(t.subfolders, stage);
      if (!folder) {
        const id = await drive.createFolder(t.parentId, stageFolderNameForCreate(stage));
        folder = { id, name: stageFolderNameForCreate(stage), mimeType: FOLDER_MIME, md5: null, size: null, modifiedTime: null, appSource: null };
        t.subfolders.push(folder);
      }
      const name = outFileName(a);
      const up = await drive.uploadFile({
        parentId: folder.id,
        name,
        mimeType: a.mimeType,
        body,
        appProperties: { pmSource: "app", pmAttachmentId: a.id },
      });
      const item = { id: up.id, name, mimeType: a.mimeType, md5: up.md5 ?? md5, size: body.length, modifiedTime: null };
      if (await repo.markCopied(a.id, { linkId: link.id, propertyId: link.propertyId, item, direction: "out", status: "copied", attachmentId: a.id })) {
        ledgerById.set(up.id, { driveFileId: up.id, md5: item.md5, direction: "out", status: "copied", name, attachmentId: a.id, modifiedTime: null });
        if (item.md5) knownMd5.add(item.md5);
        r.copied++;
      }
      backoff.ok(a.id);
    } catch (e) {
      if (isAuthError(e)) throw e;
      backoff.fail(a.id);
      r.failed++;
    }
  }

  // ③ ドライブ → アプリ(取り込み)
  for (const { item, relPath } of tree.files) {
    if (alreadyHandled(ledgerById.get(item.id), item)) continue;
    const skip = skipReasonForDriveFile(item, { knownMd5 });
    if (skip === "app_copy") continue;
    if (skip) {
      await repo.record({ linkId: link.id, propertyId: link.propertyId, item, direction: "in", status: skip });
      ledgerById.set(item.id, { driveFileId: item.id, md5: item.md5, direction: "in", status: skip, name: item.name, attachmentId: null, modifiedTime: parseTime(item.modifiedTime) });
      r.skipped++;
      continue;
    }
    if (budget.transfers <= 0) break;
    budget.transfers--;
    let placement: Placement = placementForRelPath(relPath, item.mimeType);
    if (placement.kind === "photo" && (item.size ?? 0) > MAX_FILE_SIZE) placement = { kind: "attach", stageHint: null };
    try {
      const body = await drive.download(item.id);
      if (placement.kind === "inbox") {
        await repo.importInbox(link, item, body, { linkId: link.id, propertyId: link.propertyId, item, direction: "in", status: "inbox" });
        r.inbox++;
      } else if (placement.kind === "photo") {
        await repo.importPhoto(link, item, body, { linkId: link.id, propertyId: link.propertyId, item, direction: "in", status: "photo" });
        r.photos++;
      } else {
        await repo.importAttachment(link, item, body, placement.stageHint, { linkId: link.id, propertyId: link.propertyId, item, direction: "in", status: "imported" });
        r.imported++;
      }
      if (item.md5) knownMd5.add(item.md5);
    } catch (e) {
      if (isAuthError(e)) throw e;
      await repo.record({ linkId: link.id, propertyId: link.propertyId, item, direction: "in", status: "failed", error: errorCode(e) });
      r.failed++;
    }
  }
  return r;
}
