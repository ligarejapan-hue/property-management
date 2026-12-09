import crypto from "crypto";

/**
 * 写真の共有リンクのトークン = `<publicId(16バイトの乱数)>.<HMAC-SHA256 全長>`(お客様の書類提出と同じ形)。
 *
 * トークンそのものは DB に置かない。DB が漏れても publicId だけではリンクを作れない。
 * 署名方式にしたのは、一覧から「リンクをコピー」できるようにするため(ハッシュだけの保存では出し直せない)。
 * 鍵は専用の環境変数 PROPERTY_PHOTO_SHARE_SECRET だけ(12-09 発注者「別のキーを作成」)。
 * ⚠未設定や短いときは null=共有リンクの機能を動かさない(既定の鍵は持たない)。鍵を変えると作ったリンクはすべて使えなくなる。
 * ⚠nginx の見本の正規表現(deploy/nginx/property-management.conf.example)と同じ形。変えたら両方を直す。
 */

export const PHOTOS_PATH_PREFIX = "/photos/";
export const PHOTO_SHARE_SECRET_MIN_LENGTH = 32;
export const PHOTO_SHARE_TOKEN_SOURCE = "[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}";
const TOKEN_RE = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/** 環境変数から署名鍵を読む。無ければ null(fail-closed)。 */
export function photoShareKey(secret: string | undefined = process.env.PROPERTY_PHOTO_SHARE_SECRET): Buffer | null {
  const s = secret?.trim();
  if (!s || s.length < PHOTO_SHARE_SECRET_MIN_LENGTH) return null;
  return Buffer.from(s, "utf8");
}

export const newPhotoSharePublicId = (): string => crypto.randomBytes(16).toString("base64url");

const signPublicId = (publicId: string, key: Buffer): string =>
  crypto.createHmac("sha256", key).update(`property-photo-share:v1:${publicId}`, "utf8").digest("base64url");

export const buildPhotoShareToken = (publicId: string, key: Buffer): string => `${publicId}.${signPublicId(publicId, key)}`;

/** 形と署名が正しければ publicId を返す。DB を見る前に落とす。 */
export function verifyPhotoShareToken(raw: string, key: Buffer): string | null {
  const m = TOKEN_RE.exec(raw);
  if (!m) return null;
  const expected = Buffer.from(signPublicId(m[1], key), "utf8");
  const actual = Buffer.from(m[2], "utf8");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  return m[1];
}

export const buildPhotoShareUrl = (baseUrl: string, token: string): string =>
  `${baseUrl.replace(/\/+$/, "")}${PHOTOS_PATH_PREFIX}${token}`;
