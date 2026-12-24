/**
 * 画面の動きの改善 P7(M61): 物件の写真の向きを直す(2026-12-24 発注者承認)。
 *
 * - ブラウザで写真を90度回して、新しいファイルとして作り直す(サーバーには画像を回す部品が無い・足さない)。
 * - 向きは画素に焼き込む(createImageBitmap の from-image で、撮ったときの向きの印も反映してから回す)。
 * - canvas を通すので、ファイルの中の撮影場所・撮影日時などの情報は残らない(アプリに保存してある撮影場所・日時は残る)。
 * - JPEG は 0.92 で作り直す。PNG・WebP はその形式のまま。上限(8MB)を超えたら JPEG で作り直す。
 * - 画像の中身・ファイル名を console に出さない。
 */
import { MAX_FILE_SIZE } from "@/lib/storage/types";

export type RotateDirection = "left" | "right";

export const ROTATE_CONFLICT_MESSAGE = "この写真はほかで変わりました。画面を読み直してから、もう一度回してください。";
export const ROTATE_SALES_SHEET_CONFLICT_MESSAGE = "この写真を使っている販売図面が、ちょうどほかで保存されました。もう一度回してください。";

/** 回す向き → 度(時計回りを正)。AuditLog にも残すのはこの数だけ。 */
export function rotationDegrees(direction: RotateDirection): 90 | 270 {
  return direction === "right" ? 90 : 270;
}

export function isRotateDirection(v: unknown): v is RotateDirection {
  return v === "left" || v === "right";
}

/** 作り直すときの形式。JPEG・PNG・WebP はそのまま、それ以外(古い HEIC など)は JPEG。 */
export function rotationOutputMime(mime: string | null | undefined): "image/jpeg" | "image/png" | "image/webp" {
  return mime === "image/png" || mime === "image/webp" ? mime : "image/jpeg";
}

/** 形式 → 保存名の拡張子。 */
export function extensionForPhotoMime(mime: string): "jpg" | "png" | "webp" {
  return mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
}

/** 90度回すと縦と横が入れ替わる。 */
export function rotatedCanvasSize(width: number, height: number): { width: number; height: number } {
  return { width: height, height: width };
}

export const ROTATE_JPEG_QUALITY = 0.92;

export class PhotoRotateError extends Error {}

async function toBlob(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob | null> {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, quality));
}

/** 写真を90度回したファイルを作る。作れなければ PhotoRotateError。 */
export async function rotatePhotoBlob(source: Blob, direction: RotateDirection): Promise<Blob> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    throw new PhotoRotateError("このブラウザでは写真を回せません");
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  } catch {
    throw new PhotoRotateError("この写真は回せません(読み込めない形式です)");
  }
  try {
    const { width, height } = rotatedCanvasSize(bitmap.width, bitmap.height);
    if (width <= 0 || height <= 0) throw new PhotoRotateError("この写真は回せません");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new PhotoRotateError("このブラウザでは写真を回せません");
    const mime = rotationOutputMime(source.type);
    if (mime === "image/jpeg") {
      // JPEG は透過を持てない=白で敷く(一覧用の小さな写真と同じ)。
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
    }
    ctx.translate(width / 2, height / 2);
    ctx.rotate(((direction === "right" ? 90 : -90) * Math.PI) / 180);
    ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    let blob = await toBlob(canvas, mime, mime === "image/png" ? undefined : ROTATE_JPEG_QUALITY);
    if (blob && blob.size > MAX_FILE_SIZE && mime !== "image/jpeg") {
      // PNG などで大きくなりすぎたら JPEG で作り直す(透過は白に)。
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      blob = await toBlob(canvas, "image/jpeg", ROTATE_JPEG_QUALITY);
    }
    if (!blob || blob.size === 0) throw new PhotoRotateError("写真を作り直せませんでした");
    if (blob.size > MAX_FILE_SIZE) throw new PhotoRotateError("回した写真が大きすぎて保存できません(8MBまで)");
    return blob;
  } finally {
    bitmap.close?.();
  }
}
