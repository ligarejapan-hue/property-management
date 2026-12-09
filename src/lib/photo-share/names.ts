/**
 * 写真を保存するときのファイル名(2026-12-09 発注者)。
 * - 社内のダウンロード: 添付の名前の決まり(種類_物件名号室_日付)に合わせ「写真_物件名号室_YYYYMMDD_01.jpg」。個人名は入れない。
 * - 社外の相手: 「写真_01.jpg」「写真.zip」。住所・物件名は入れない。
 */
import { propertyLabelForTitle, sanitizeSegment } from "@/lib/doc-classify/title";
import { encodeRfc5987 } from "@/lib/attachments/registry-display-name";
import { photoSerial } from "./constants";

/** 日本時間の YYYYMMDD。 */
export function jstDateStamp(now: Date): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, "");
}

/** 社内のダウンロードの名前の頭(「写真_物件名号室_YYYYMMDD」)。物件名も所在地も無ければ「写真_YYYYMMDD」。 */
export function internalPhotoBaseName(
  property: { buildingName: string | null; roomNo: string | null; address: string | null }, now: Date,
): string {
  const label = sanitizeSegment(propertyLabelForTitle(property)).slice(0, 60);
  return label ? `写真_${label}_${jstDateStamp(now)}` : `写真_${jstDateStamp(now)}`;
}

/** まとめた中の1枚の名前。 */
export const photoEntryName = (base: string, index: number, total: number, ext: string): string =>
  `${base}_${photoSerial(index, total)}.${ext}`;

/** 社外の相手が保存する名前の頭。 */
export const PUBLIC_PHOTO_BASE_NAME = "写真";

/** 保存させる Content-Disposition(英数字だけの予備の名前+UTF-8 の名前)。 */
export function attachmentDisposition(name: string, asciiFallback: string): string {
  return ["attachment", `filename="${asciiFallback}"`, `filename*=UTF-8''${encodeRfc5987(name)}`].join("; ");
}
