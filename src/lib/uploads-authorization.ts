/**
 * /uploads/[...path] Phase B: entity-level 権限判定。
 *
 * 要求 key を fileUrl の正規化結果と完全一致で DB 逆引きし、
 * Photo / Attachment / Property のスコープに基づいて 200 / 403 / 404 のいずれを
 * 返すべきかを決定する。
 *
 * 重要:
 *  - key 形式から propertyId / buildingId を推定しない。逆引き結果のみを使う。
 *  - 既存データに残る legacy 絶対 URL や query 付きを取りこぼさないため、
 *    DB 検索は `contains: key` で候補を絞り、JS 側で fileUrl を正規化して
 *    storage key を抽出し直してから完全一致を判定する。
 *  - duplicate fileUrl collision (caller-supplied fileUrl で同じ key が
 *    別物件にも登録されたケース) を bypass にしないため、findFirst を使わず
 *    全候補を評価する: forbidden > ok > not_found の優先順で決着する。
 *  - 既存 Property API のスコープ (field_staff = createdBy or assignedTo) に揃える。
 *  - isDeleted の Attachment は not_found 扱い（active 候補があれば active 側で決まる）。
 */

import prismaDefault from "@/lib/prisma";
import {
  hasPermission,
  isMaskFreeLevel,
  resolveOwnerDisplayConfig,
} from "@/lib/permissions";
import { isValidStorageKey } from "@/lib/storage/key-validation";
import { isDealDocumentStorageKey } from "@/lib/deals/documents/issue";
import { isDealSettingsStorageKey } from "@/lib/deals/branding";
import { isPropertyRoomStorageKey } from "@/lib/rooms/constants";
import { getStorage } from "@/lib/storage";
import { isUnderOwnPhotoPrefix, thumbnailKeyFor, type PhotoOwnerKind } from "@/lib/photo-thumbnail-rules";
import type { ApiSession, PermissionEntry } from "@/lib/api-helpers";

type PrismaLike = typeof prismaDefault;

export type UploadAuthDecision = "ok" | "forbidden" | "not_found";

/**
 * 反響資料(type="referral") の原本を開いてよいか。
 *
 * ⚠**`owner:read` の有無だけでは粗すぎる**(@codex PR#414 17巡目 ①)。
 *   既定の field_staff テンプレート(prisma/seed.ts)は `owner:read` を持ちつつ
 *   `owner_phone: masked` / `owner_address: partial` なので、画面では電話が
 *   `***5678` にマスクされるのに、**PDFを開けば生のまま読めて**しまう。
 *   文書はフィールド単位でマスクできないのだから、
 *   **文書に含まれ得る全PIIフィールドを素通しで見られる利用者だけ**に開ける。
 * ⚠「素通しになるレベル」の集合は**発明しない**。`maskValue` を実際に叩いて
 *   値がそのまま返るレベルだけを採っている(MASK_FREE_DISPLAY_LEVELS)。
 * ⚠download と preview で段を分けない(registry のような二段権限は作らない)。
 *   見られる人はダウンロードもできる、で揃える。
 */
/**
 * 表示レベル設定の**全フィールド**がマスク無しで見えるか。
 *
 * ⚠**フィールド名を書き並べない**(@codex PR#414 19巡目 ①)。
 *   R16→R17→R18 と 1個→4個→5個とフィールドを追いかけたが、それは列挙の反射だった。
 *   この口が受けるのは**汎用のPDF**(どの業者の書式でも)なので、
 *   「この書式に入っている項目」で数えるのが誤り。
 *   `resolveOwnerDisplayConfig` が返す**全キー**を機械的に見る。
 *   将来 display config にフィールドが増えても自動で追随する。
 * ⚠この関数に渡すオブジェクトは**値がすべて表示レベル**であること
 *   (メタ情報を混ぜない)。混ざると isMaskFreeLevel が false を返して
 *   全員が開けなくなる＝安全側に倒れるが、意図しない締め出しになる。
 */
export function isEveryOwnerFieldMaskFree(
  display: Record<string, string>,
): boolean {
  const levels = Object.values(display);
  // 空のオブジェクトを「全部素通し」にしない(fail-closed)。
  if (levels.length === 0) return false;
  return levels.every((level) => isMaskFreeLevel(level));
}

/**
 * 反響資料のゲートが見る所有者の項目一覧（**機械的に導出**）。
 * ⚠固定の配列ではなく、表示レベル設定のキーそのもの。
 *   R18 の「見本に実在する項目を覆っているか」の突き合わせは、
 *   これに対する**下限テスト**として残している。
 */
export function referralGatedOwnerFields(): string[] {
  return Object.keys(resolveOwnerDisplayConfig([]));
}
export function canOpenReferralDocument(permissions: PermissionEntry[]): boolean {
  if (!hasPermission(permissions, "owner", "read")) return false;
  return isEveryOwnerFieldMaskFree({ ...resolveOwnerDisplayConfig(permissions) });
}

/**
 * 所有者の個人情報を含む書類として、**反響資料と同じ扱い**(開ける人を絞る・キャッシュさせない)
 * にする添付の種類。
 * - referral … 反響資料(査定依頼のPDFなど)
 * - report   … 査定報告書(SRE AI査定など・依頼者の氏名が載る・2026-10-10)
 * ⚠種類を足すときはここに足す(ゲートと配信の両方がこれを見る)。
 */
export const OWNER_PII_DOCUMENT_TYPES: ReadonlySet<string> = new Set(["referral", "report"]);

/**
 * 種類の列(doc_kind)で守る書類。本人確認書類(運転免許証など・2026-10-24 発注者決定)は
 * type が general でも反響資料・査定報告書と同じ守り(開ける人を絞る・キャッシュさせない)。
 * ⚠値は src/lib/doc-classify/classify.ts の DOC_KINDS(identity_document)と同じ。
 */
export const OWNER_PII_DOC_KINDS: ReadonlySet<string> = new Set(["identity_document"]);

/** 添付の行(種類 type と書類の種類 docKind)が、所有者の個人情報を含む書類か。 */
export function isOwnerPiiDocument(a: { type: string | null | undefined; docKind?: string | null }): boolean {
  return isOwnerPiiDocumentType(a.type) || (a.docKind != null && OWNER_PII_DOC_KINDS.has(a.docKind));
}

export function isOwnerPiiDocumentType(type: string | null | undefined): boolean {
  return type != null && OWNER_PII_DOCUMENT_TYPES.has(type);
}

export interface AuthorizeUploadAccessArgs {
  key: string;
  session: ApiSession;
  permissions: PermissionEntry[];
  prisma?: PrismaLike;
  /**
   * S1b-4: download intent（/uploads?download=1）。registry PDF(type="registry") の
   * 場合に registry_pdf:download も要求するかどうかの gate に使う。既定 false（preview 扱い）。
   */
  downloadIntent?: boolean;
  /**
   * 内部用: サムネイルの key を確かめる途中で、元の写真の key を確かめているとき true(入れ子にしない)。
   * 呼び出し側は渡さない。
   */
  checkingThumbnailOriginal?: boolean;
}

const UPLOADS_PREFIX = "/uploads/";

/**
 * Prisma `contains` は SQL LIKE / ILIKE に変換される。`%` / `_` が wildcard
 * として解釈されると、authenticated user が `key` に `%` / `_` を仕込んで
 * 広範囲スキャンを誘発し DoS / latency 悪化を引き起こせる。
 *
 * 既存 `isValidStorageKey` は `%` / `_` を許可（traversal / `\` のみ拒否）
 * しているため、DB 側に渡す値は escape して LIKE-literal にする。
 *
 * PostgreSQL の LIKE のデフォルト escape は `\`。順序重要:
 *   1. `\`  → `\\`   （後段の `\%` / `\_` を二重 escape しないため最初に処理）
 *   2. `%`  → `\%`
 *   3. `_`  → `\_`
 */
export function escapePrismaLikePattern(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
}

/**
 * DB 保存された fileUrl から storage key を取り出す。
 *
 * 受理する例:
 *   "/uploads/foo/bar.jpg"                          → "foo/bar.jpg"
 *   "/uploads/foo/bar.jpg?v=1"                      → "foo/bar.jpg"
 *   "/uploads/foo/bar.jpg#hash"                     → "foo/bar.jpg"
 *   "http://host/uploads/foo/bar.jpg"               → "foo/bar.jpg"
 *   "https://host/uploads/foo/bar.jpg?v=1"          → "foo/bar.jpg"
 *
 * 拒否 (null) する例:
 *   data: / blob: / file: スキーマ
 *   /api/... など /uploads/ 以外のパス
 *   traversal を含むなど isValidStorageKey 不合格
 */
export function extractStorageKeyFromFileUrl(
  fileUrl: string | null | undefined,
): string | null {
  if (typeof fileUrl !== "string") return null;
  const s = fileUrl.trim();
  if (s === "") return null;

  // data: / blob: / file: は対象外（自前 storage に存在しない参照）
  if (/^(data|blob|file):/i.test(s)) return null;

  let pathPart: string;
  if (s.startsWith("/")) {
    pathPart = s.split(/[?#]/)[0];
  } else {
    try {
      const u = new URL(s);
      pathPart = u.pathname;
    } catch {
      return null;
    }
  }

  if (!pathPart.startsWith(UPLOADS_PREFIX)) return null;

  const key = pathPart.slice(UPLOADS_PREFIX.length);
  if (key === "") return null;
  if (!isValidStorageKey(key)) return null;
  return key;
}

/**
 * DB 保存された fileUrl から storage key を解決する。backend 非依存の統合ヘルパ。
 *
 * 優先順序:
 *   1. /uploads/... 形式 (local / s3 / legacy) → extractStorageKeyFromFileUrl で処理
 *   2. その他 (例: server backend の /{bucket}/{key}) → アクティブ adapter の keyFromUrl
 *
 * data: / blob: / file: スキームは step 1 で null になり、step 2 でもスキームガードで
 * null を返すため、不正なスキーム URL は絶対に key として扱われない。
 * getStorage() が throw した場合は null (fail-closed = no match) とする。
 */
export function resolveStoredFileUrlToKey(fileUrl: string | null | undefined): string | null {
  // step 1: /uploads/ 形式の既存動作を完全に維持
  const viaUploads = extractStorageKeyFromFileUrl(fileUrl);
  if (viaUploads !== null) return viaUploads;
  // step 2: backend-aware フォールバック (server の /{bucket}/{key} 等)
  if (typeof fileUrl !== "string") return null;
  if (/^(data|blob|file):/i.test(fileUrl.trim())) return null;
  let viaAdapter: string | null = null;
  try {
    viaAdapter = getStorage().keyFromUrl(fileUrl);
  } catch {
    viaAdapter = null;
  }
  if (viaAdapter != null && isValidStorageKey(viaAdapter)) return viaAdapter;
  return null;
}

export async function authorizeUploadAccess(
  args: AuthorizeUploadAccessArgs,
): Promise<UploadAuthDecision> {
  const { key, session, permissions, downloadIntent = false } = args;
  const db: PrismaLike = args.prisma ?? prismaDefault;

  if (!isValidStorageKey(key)) return "forbidden";
  // 取引の書類は取引の権限で配る専用の道(/api/deals/[id]/documents/[docId]/file)だけから開く。
  // 同じファイルを写真・添付として登録し直されても、ここからは開けない(404 のまま)。
  if (isDealDocumentStorageKey(key)) return "not_found";
  // 取引の設定のロゴ・角印も同じ。見本は管理者だけの道(/api/admin/deal-settings/images/[kind])から出す。
  if (isDealSettingsStorageKey(key)) return "not_found";
  // 物件の部屋のファイル(間取り図・3D など・2026-12-18)も、部屋の道(/api/properties/[id]/rooms/files/[fileId])だけから開く。
  if (isPropertyRoomStorageKey(key)) return "not_found";

  // DB 候補絞り込みは LIKE-literal で。最終判定は下の JS 側で正規化 key の
  // 完全一致を要求するため、escape 漏れがあっても認可 bypass にはならないが、
  // wildcard を含む key で広範囲スキャンが起きる経路自体を塞ぐ。
  const escapedKey = escapePrismaLikePattern(key);
  const decisions: UploadAuthDecision[] = [];
  /**
   * 保護された書類(削除済みの記録・受け取り箱の置き場所)に当たる人には、他の記録で「開ける」と
   * 判定されても開けさせない。⚠応答は 403 ではなく **404(存在しない)** にする
   * (削除済みの書類が「あること」を、権限の無い人に推測させない=従来の方針のまま)。
   */
  let blockedAsNotFound = false;
  /** このリクエストの key がサムネイルだった写真の、元の写真の key(元の写真の確かめ結果を重ねる)。 */
  const thumbnailOriginalKeys = new Set<string>();

  // 物件・棟の写真は fileUrl / thumbnailUrl(一覧用の小さな写真・2026-12-03 案A)のどちらの key でも認可する。
  // サムネイルは「元の写真名-thumb.jpg」(サーバーが決めた名前)と一致するときだけ数える(昔の入口で好きな URL を
  // 入れられた行を、他の写真への入口にしない)。同じ key が別物件にも載っていた場合は、全候補を評価して forbidden を優先する。
  const photos = await db.propertyPhoto.findMany({
    where: {
      OR: [
        { fileUrl: { contains: escapedKey } },
        { thumbnailUrl: { contains: escapedKey } },
      ],
    },
    select: { propertyId: true, fileUrl: true, thumbnailUrl: true },
  });
  for (const p of photos) {
    const pFileKey = resolveStoredFileUrlToKey(p.fileUrl);
    if (pFileKey !== key) {
      if (!isOwnThumbnailKey(p, key, "property", p.propertyId) || pFileKey === null) continue;
      thumbnailOriginalKeys.add(pFileKey);
    }
    decisions.push(
      await authorizePropertyAccess(p.propertyId, session, permissions, db),
    );
  }

  const buildingPhotos = await db.buildingPhoto.findMany({
    where: {
      OR: [
        { fileUrl: { contains: escapedKey } },
        { thumbnailUrl: { contains: escapedKey } },
      ],
    },
    select: { buildingId: true, fileUrl: true, thumbnailUrl: true },
  });
  for (const b of buildingPhotos) {
    const bFileKey = resolveStoredFileUrlToKey(b.fileUrl);
    if (bFileKey !== key) {
      if (!isOwnThumbnailKey(b, key, "building", b.buildingId) || bFileKey === null) continue;
      thumbnailOriginalKeys.add(bFileKey);
    }
    decisions.push(
      hasPermission(permissions, "property", "read") ? "ok" : "forbidden",
    );
  }

  // 現地調査ピン写真 (Phase 1-H)。property / attachment 認可とは独立に判定する。
  // own pin = field_survey:read で閲覧可。他人 pin = read_all または manage で閲覧可。
  // fileUrl / thumbnailUrl のどちらの /uploads key でも認可する。
  const pinPhotos = await db.fieldSurveyPinPhoto.findMany({
    where: {
      OR: [
        { fileUrl: { contains: escapedKey } },
        { thumbnailUrl: { contains: escapedKey } },
      ],
    },
    select: {
      fileUrl: true,
      thumbnailUrl: true,
      pin: { select: { staffUserId: true } },
    },
  });
  for (const pp of pinPhotos) {
    const matches =
      resolveStoredFileUrlToKey(pp.fileUrl) === key ||
      resolveStoredFileUrlToKey(pp.thumbnailUrl) === key;
    if (!matches) continue;
    decisions.push(authorizeFieldSurveyPinPhoto(pp.pin, session, permissions));
  }

  const attachments = await db.attachment.findMany({
    where: { fileUrl: { contains: escapedKey } },
    select: {
      isDeleted: true,
      targetType: true,
      targetId: true,
      propertyId: true,
      fileUrl: true,
      type: true,
      // 本人確認書類(docKind)は type が general でも守る(2026-10-24)
      docKind: true,
    },
  });
  // ⚠**守りは外れない**(@codex PR#500 9巡目)。同じファイルを指す記録に、謄本・反響資料・査定報告書
  //   (所有者の個人情報を含む書類)が**一度でもあれば**、削除済みの記録でも同じ守りを当てる。
  //   当てないと、物件を編集できるだけの人が「保護された添付を削除 → 同じ URL を通常の添付として
  //   登録し直す」で、依頼者名・所有者情報の入った原本を守りなしで開けてしまう。
  //   受け取り箱の置き場所(report-inbox/)のファイルは、記録が無くても同じ守りの対象。
  if (key.startsWith("report-inbox/") && !canOpenReferralDocument(permissions)) {
    blockedAsNotFound = true;
  }
  for (const a of attachments) {
    if (resolveStoredFileUrlToKey(a.fileUrl) !== key) continue;
    if (a.isDeleted) {
      const stickyForbidden =
        (isOwnerPiiDocument(a) && !canOpenReferralDocument(permissions)) ||
        (a.type === "registry" &&
          (!hasPermission(permissions, "registry_pdf", "preview") ||
            (downloadIntent && !hasPermission(permissions, "registry_pdf", "download"))));
      if (stickyForbidden) blockedAsNotFound = true;
      // ⚠**元の物件の範囲も外れない**(@codex PR#500 12巡目)。担当していた物件 A の保護書類を削除し、
      //   同じ URL を担当中の物件 B に通常の添付として登録し直すと、A の担当を外れても開けてしまう。
      //   保護書類の削除済みの記録は、元の物件を今も開けるかも念押しする。
      if (
        !stickyForbidden &&
        (a.type === "registry" || isOwnerPiiDocument(a)) &&
        a.targetType === "property" &&
        (await authorizePropertyAccess(a.propertyId ?? a.targetId, session, permissions, db)) !== "ok"
      ) {
        blockedAsNotFound = true;
      }
      decisions.push("not_found");
      continue;
    }
    // S1b-4: 謄本PDF(type="registry") は registry_pdf 権限で gate する。
    //  - registry_pdf:preview が無ければバイトを一切返さない（hard boundary）。
    //  - download intent(?download=1) の場合は registry_pdf:download も要求する。
    // これは下の property/owner scope とは独立に AND で課す（OK の場合は
    // 続けて従来の targetType scope 判定も適用される）。
    if (a.type === "registry") {
      if (!hasPermission(permissions, "registry_pdf", "preview")) {
        decisions.push("forbidden");
        continue;
      }
      if (downloadIntent && !hasPermission(permissions, "registry_pdf", "download")) {
        decisions.push("forbidden");
        continue;
      }
    }
    // 反響資料(type="referral") は **owner:read** で gate する
    //  (@codex PR#414 16巡目 ①)。反響PDF(査定依頼など)には所有者の氏名・住所・
    //  電話・メールが入っているため、物件を読めるだけの利用者には
    //  バイトを一切返さない(hard boundary)。
    //  ⚠registry_pdf 権限は**謄本専用の意味**なので流用しない。所有者PIIを含む
    //    書類を開ける最低権限は owner:read。
    //  上の registry と同じく、下の targetType scope とは独立に AND で課す。
    //  ⚠査定報告書(report・依頼者の氏名が載る)も同じ扱い(2026-10-10)。
    //  ⚠本人確認書類(種類 docKind=identity_document・type は general)も同じ扱い(2026-10-24)。
    if (isOwnerPiiDocument(a)) {
      if (!canOpenReferralDocument(permissions)) {
        decisions.push("forbidden");
        continue;
      }
    }
    if (a.targetType === "property") {
      const propertyId = a.propertyId ?? a.targetId;
      decisions.push(
        await authorizePropertyAccess(propertyId, session, permissions, db),
      );
      continue;
    }
    if (a.targetType === "owner") {
      decisions.push(
        hasPermission(permissions, "owner", "read") ? "ok" : "forbidden",
      );
      continue;
    }
    // 未知 targetType は安全側で forbidden（bypass 防止）
    decisions.push("forbidden");
  }

  // サムネイルには、元の写真の確かめ結果をそのまま重ねる(@codex P1)。元の写真が守られた添付(反響資料など)や
  // 別の物件にも登録されていて「見てはいけない」なら、サムネイルも見せない。さらに、元の写真が添付としても
  // 登録されているときは、配り方(キャッシュさせない・記録)を守る道が無いのでサムネイルは出さない(404)。
  if (!args.checkingThumbnailOriginal) {
    for (const originalKey of thumbnailOriginalKeys) {
      const d = await authorizeUploadAccess({ ...args, key: originalKey, checkingThumbnailOriginal: true });
      if (d === "forbidden") decisions.push("forbidden");
      else if (d === "not_found") blockedAsNotFound = true;
      else decisions.push("ok");
      const attachmentRefs = await db.attachment.findMany({
        where: { fileUrl: { contains: escapePrismaLikePattern(originalKey) } },
        select: { fileUrl: true },
      });
      if (attachmentRefs.some((a) => resolveStoredFileUrlToKey(a.fileUrl) === originalKey)) blockedAsNotFound = true;
    }
  } else if (thumbnailOriginalKeys.size > 0) {
    // 元の写真の確かめの中で、さらにサムネイルとして当たった(名前が偶然そろった)ものは数えない。
    blockedAsNotFound = true;
  }

  // 優先順: forbidden > (保護に当たる=not_found) > ok > not_found
  if (decisions.some((d) => d === "forbidden")) return "forbidden";
  if (blockedAsNotFound) return "not_found";
  if (decisions.some((d) => d === "ok")) return "ok";
  return "not_found";
}

/**
 * thumbnail_url が key を指し、「元の写真名-thumb.jpg」の決まった名前で、しかも元の写真がその行自身の置き場
 * (properties/<物件>/photos/ など)にあるか。置き場の外を指す行(昔の入口で他人のファイルを登録した行)の
 * サムネイルは数えない=元のファイルの持ち主の「見てはいけない」を飛び越える入口にしない(社内点検 P2)。
 */
function isOwnThumbnailKey(
  photo: { fileUrl: string | null; thumbnailUrl: string | null },
  key: string,
  kind: PhotoOwnerKind,
  parentId: string,
): boolean {
  if (resolveStoredFileUrlToKey(photo.thumbnailUrl) !== key) return false;
  const fileKey = resolveStoredFileUrlToKey(photo.fileUrl);
  return fileKey !== null && thumbnailKeyFor(fileKey) === key && isUnderOwnPhotoPrefix(kind, parentId, fileKey);
}

/**
 * 指定 storage key が `propertyId` の物件写真(PropertyPhoto)に属するかを DB 逆引きで判定する。
 * key 形式から物件を推定せず（authorizeUploadAccess と同方針）、fileUrl を正規化した
 * 完全一致のみを採用する。販売図面の保存境界で「他物件の /uploads key を保存させない」
 * 物件スコープ判定に使う（caller 権限判定は authorizeUploadAccess 側で別途行う）。
 */
export async function isUploadKeyOwnedByProperty(
  key: string,
  propertyId: string,
  prisma?: PrismaLike,
): Promise<boolean> {
  const db: PrismaLike = prisma ?? prismaDefault;
  if (!isValidStorageKey(key)) return false;
  const escapedKey = escapePrismaLikePattern(key);
  const photos = await db.propertyPhoto.findMany({
    where: { propertyId, fileUrl: { contains: escapedKey } },
    select: { fileUrl: true },
  });
  return photos.some((p) => resolveStoredFileUrlToKey(p.fileUrl) === key);
}

function authorizeFieldSurveyPinPhoto(
  pin: { staffUserId: string } | null,
  session: ApiSession,
  permissions: PermissionEntry[],
): UploadAuthDecision {
  // pin 行が消えている (cascade 前の orphan 等) は not_found 扱い。
  if (!pin) return "not_found";
  if (!hasPermission(permissions, "field_survey", "read")) return "forbidden";
  if (pin.staffUserId === session.id) return "ok";
  if (
    hasPermission(permissions, "field_survey", "read_all") ||
    hasPermission(permissions, "field_survey", "manage")
  ) {
    return "ok";
  }
  return "forbidden";
}

async function authorizePropertyAccess(
  propertyId: string,
  session: ApiSession,
  permissions: PermissionEntry[],
  db: PrismaLike,
): Promise<UploadAuthDecision> {
  if (!hasPermission(permissions, "property", "read")) return "forbidden";

  const property = await db.property.findUnique({
    where: { id: propertyId },
    select: { createdBy: true, assignedTo: true },
  });
  if (!property) return "not_found";

  if (
    session.role === "field_staff" &&
    property.createdBy !== session.id &&
    property.assignedTo !== session.id
  ) {
    return "forbidden";
  }
  return "ok";
}

/**
 * S1b-4: serve 用メタ。/uploads が 200 配信する直前に「この key が registry PDF か」を
 * 判定し、Content-Disposition / Cache-Control / 監査に必要な最小情報を返す。
 *
 * 重要: これは **access 判定をしない**。authorizeUploadAccess が既に許可した前提で、
 * 表示用ヘッダと監査のためだけに使う（registry の hard boundary は authorizeUploadAccess 側）。
 * active な registry 添付が key に一致しなければ null（= 非 registry として従来挙動）。
 */
export interface RegistryServeMeta {
  isRegistry: true;
  attachmentId: string;
  propertyId: string | null;
  /**
   * 保存名を組み立てる材料（非PII）。生の fileName は**返さない**。
   * 手元に落ちるファイル名を決めるのは Content-Disposition なので、
   * ヘッダを組み立てる側にこの2つを渡す必要がある。
   */
  certificateType: string | null;
  createdAt: Date | null;
}

/**
 * 反響資料(referral) の serve 用メタ。
 * ⚠registry と**同じ扱い**にするために要る(@codex PR#414 24巡目)。
 *   referral PDF には所有者の氏名・住所・電話・メールが入っているのに、
 *   非 registry として `private, max-age=3600` + ETag で配信していたため、
 *   一度開いた利用者は**権限を剥がされても最大1時間はブラウザキャッシュから
 *   読めて**いた(認可ゲートに到達しない)。R16 以降のゲートがキャッシュ経由で
 *   素通しになる形だった。
 */
export interface ReferralServeMeta {
  /** referral=反響資料 / report=査定報告書 / identity=本人確認書類(保存名だけが違う・扱いは同じ)。 */
  kind: "referral" | "report" | "identity";
  /** 添付の記録が1件も無い受け取り箱のファイル(写真などとして登録し直されたもの)は null。 */
  attachmentId: string | null;
  propertyId: string | null;
  /** 保存名の材料（登録日）。生の fileName は**返さない**。 */
  createdAt: Date | null;
}

/**
 * **キャッシュさせない添付**(registry / referral) の serve 用メタ。
 *
 * ⚠1回の問い合わせで両方を判定する（配信のたびに2回引かない）。
 * ⚠これは **access 判定をしない**。authorizeUploadAccess が既に許可した前提で、
 *   表示用ヘッダと監査のためだけに使う。
 */
export type ProtectedServeMeta =
  | (RegistryServeMeta & { kind: "registry" })
  | ReferralServeMeta;

export async function resolveProtectedServeMeta(
  key: string,
  prisma?: PrismaLike,
): Promise<ProtectedServeMeta | null> {
  const db: PrismaLike = prisma ?? prismaDefault;
  if (!isValidStorageKey(key)) return null;

  const escapedKey = escapePrismaLikePattern(key);
  const attachments = await db.attachment.findMany({
    where: { fileUrl: { contains: escapedKey } },
    select: {
      id: true,
      type: true,
      propertyId: true,
      targetId: true,
      fileUrl: true,
      isDeleted: true,
      // 保存名の材料（owner|all と登録日）。生の fileName は select しない。
      registryCertificateType: true,
      createdAt: true,
      docKind: true,
    },
  });
  // ⚠配信の扱い(キャッシュさせない・定型名)も**守りと同じく外れない**(@codex PR#500 10巡目)。
  //   保護された添付を削除して同じファイルを通常の添付として登録し直しても、
  //   削除済みの記録の種類(または受け取り箱の置き場所)を引き継いで no-store で配る。
  type Row = (typeof attachments)[number];
  // ⚠**全部の行を見てから**決める(@codex PR#500 23巡目)。見つけた順で返すと、有効な査定報告書と
  //   削除済みの謄本が同じファイルを指すとき、DB の返す順しだいで謄本の監査ログが抜ける。
  //   優先: 謄本(有効→削除済み) > 反響資料・査定報告書(有効→削除済み) > 受け取り箱の置き場所。
  const rows = attachments.filter((a) => resolveStoredFileUrlToKey(a.fileUrl) === key);
  const pick = (pred: (a: Row) => boolean): Row | null =>
    rows.find((a) => !a.isDeleted && pred(a)) ?? rows.find((a) => a.isDeleted && pred(a)) ?? null;
  const toBase = (a: Row) => ({
    attachmentId: a.id,
    propertyId: a.propertyId ?? a.targetId ?? null,
    createdAt: a.createdAt ?? null,
  });
  const registryRow = pick((a) => a.type === "registry");
  if (registryRow !== null) {
    return {
      kind: "registry",
      isRegistry: true,
      ...toBase(registryRow),
      certificateType: registryRow.registryCertificateType ?? null,
    };
  }
  // 有効な添付が無くても(写真など**別の記録**として登録し直されていても)保護の扱いで配る(12巡目)。
  //   守り(authorizeUploadAccess)を通った人だけがここまで来る。記録は保護された行にそろえる(15巡目)。
  const piiRow = pick((a) => isOwnerPiiDocument(a));
  if (piiRow !== null) {
    const kind = isOwnerPiiDocumentType(piiRow.type)
      ? piiRow.type === "report"
        ? "report"
        : "referral"
      : "identity";
    return { kind, ...toBase(piiRow) };
  }
  if (key.startsWith("report-inbox/")) {
    const active = rows.find((a) => !a.isDeleted) ?? null;
    return active !== null
      ? { kind: "report", ...toBase(active) }
      : { kind: "report", attachmentId: null, propertyId: null, createdAt: null };
  }
  return null;
}

/** 従来の registry 専用の入口（判定は resolveProtectedServeMeta に1本化してある）。 */
export async function resolveRegistryServeMeta(
  key: string,
  prisma?: PrismaLike,
): Promise<RegistryServeMeta | null> {
  const meta = await resolveProtectedServeMeta(key, prisma);
  return meta !== null && meta.kind === "registry" ? meta : null;
}
