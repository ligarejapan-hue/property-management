/**
 * 写真のまとめてダウンロード・共有リンクのサーバー側(DB と保存先を読む)。
 */
import prisma from "@/lib/prisma";
import { getStorage } from "@/lib/storage";
import { resolveStoredFileUrlToKey } from "@/lib/uploads-authorization";
import { isUnderOwnPhotoPrefix, thumbnailKeyFor } from "@/lib/photo-thumbnail-rules";
import { resolveCompanyProfile } from "@/lib/sales-sheet/company-profile-store";
import { loadDealLogo } from "@/lib/deals/branding-store";
import { photoExtensionOf, photoShareStateOf } from "./constants";
import { cleanPhotoForShare } from "./clean-image";
import type { ZipEntry } from "./zip";

export interface StoredPhoto {
  id: string;
  fileUrl: string;
  thumbnailUrl: string | null;
  mimeType: string;
  fileSize: number;
  createdAt: Date;
}

export const STORED_PHOTO_SELECT = {
  id: true, fileUrl: true, thumbnailUrl: true, mimeType: true, fileSize: true, createdAt: true,
} as const;

/**
 * 配ってよい写真の保存名。その物件の写真の置き場(properties/<物件>/photos/)にあり、写真の種類が3つのどれかのものだけ。
 * ⚠昔の「URL だけで登録する」入口では、ほかのファイル(本人確認書類など)の URL も写真として登録できた。
 *   置き場の外を指す行は配らない(リンクから別のファイルが出ていかないように)。
 */
export function photoKeysOf(propertyId: string, photo: StoredPhoto): { fileKey: string; thumbKey: string | null; ext: string } | null {
  const ext = photoExtensionOf(photo.mimeType);
  const fileKey = resolveStoredFileUrlToKey(photo.fileUrl);
  if (!ext || !fileKey || !isUnderOwnPhotoPrefix("property", propertyId, fileKey)) return null;
  const thumb = resolveStoredFileUrlToKey(photo.thumbnailUrl);
  return { fileKey, thumbKey: thumb && thumb === thumbnailKeyFor(fileKey) ? thumb : null, ext };
}

/** 写真の元のバイト。読めなければ null。 */
export async function readStoredBytes(key: string): Promise<Buffer | null> {
  const r = await getStorage().read(key);
  return r ? r.body : null;
}

/**
 * まとめる写真を1枚ずつ読む(先読みしない=メモリに載るのは1枚分)。読めない・外せない写真は飛ばす。
 * transform: 社外へ渡すときは位置情報を外す(cleanPhotoForShare)。社内は元のまま。
 */
export async function* photoZipEntries(
  propertyId: string,
  photos: (StoredPhoto & { position?: number })[],
  nameOf: (index: number, ext: string) => string,
  transform: (bytes: Buffer, mimeType: string) => Buffer | null,
): AsyncGenerator<ZipEntry> {
  for (let i = 0; i < photos.length; i++) {
    const keys = photoKeysOf(propertyId, photos[i]);
    if (!keys) continue;
    let bytes: Buffer | null = null;
    try {
      bytes = await readStoredBytes(keys.fileKey);
    } catch {
      bytes = null;
    }
    const out = bytes ? transform(bytes, photos[i].mimeType) : null;
    if (!out) continue;
    yield { name: nameOf(photos[i].position ?? i, keys.ext), data: out, modifiedAt: photos[i].createdAt };
  }
}

/** 共有リンクの中身(社外のページ用)。⚠物件から読むのは「アーカイブか」だけ(住所・所有者を読まない)。 */
export interface OpenShare {
  id: string;
  propertyId: string;
  title: string | null;
  expiresAt: Date;
  /**
   * 配れる写真。position = 作ったときの並び(0 始まり・リンクの中で変わらない)。公開の URL の番号は position+1。
   * ⚠消えた写真の分を詰めない(詰めると、相手が開いているページの番号が別の写真を指してしまう・@codex #823 P2)。
   */
  photos: (StoredPhoto & { position: number })[];
  /** 作ったときの枚数(連番の桁を決める)。 */
  slots: number;
}

/** 使えるリンクだけ返す。期限切れ・無効・アーカイブした物件は null(見分けさせない)。写真は並び順のまま・配れない写真は除く。 */
export async function loadOpenShare(publicId: string, now: Date): Promise<OpenShare | null> {
  const share = await prisma.propertyPhotoShare.findUnique({
    where: { publicId },
    select: {
      id: true, propertyId: true, title: true, expiresAt: true, revokedAt: true,
      property: { select: { isArchived: true } },
      items: { orderBy: [{ sortOrder: "asc" }, { photoId: "asc" }], select: { sortOrder: true, photo: { select: STORED_PHOTO_SELECT } } },
    },
  });
  if (!share || share.property.isArchived || photoShareStateOf(share, now) !== "active") return null;
  const photos = share.items
    .map((i) => ({ ...i.photo, position: i.sortOrder }))
    .filter((p) => p.position >= 0 && photoKeysOf(share.propertyId, p) !== null);
  const slots = share.items.reduce((m, i) => Math.max(m, i.sortOrder + 1), 0);
  return { id: share.id, propertyId: share.propertyId, title: share.title, expiresAt: share.expiresAt, photos, slots };
}

/** 会社の名前・電話・ロゴ(相手のページの上と下)。ロゴが読めなくてもページは出す。 */
export async function loadCompanyForSharePage(): Promise<{ companyName: string; companyTel: string | null; logo: string | null }> {
  const [row, logo] = await Promise.all([
    prisma.companyProfile.findUnique({ where: { id: "singleton" } }),
    loadDealLogo().catch(() => null),
  ]);
  const company = resolveCompanyProfile(row);
  return { companyName: company.nameJa, companyTel: company.tel || null, logo };
}

/** 開かれた回数・保存された回数を1つ増やす(数えられなくても表示は止めない)。 */
export async function countShareUse(shareId: string, kind: "view" | "download"): Promise<void> {
  await prisma.propertyPhotoShare
    .update({ where: { id: shareId }, data: kind === "view" ? { viewCount: { increment: 1 } } : { downloadCount: { increment: 1 } } })
    .catch(() => undefined);
}

/** 社外に渡す1枚(位置情報を外したもの)。 */
export const cleanForShare = cleanPhotoForShare;
