import crypto from "crypto";

/**
 * 「間取り・3D」の公開リンクのトークン = `<publicId(16バイトの乱数)>.<HMAC-SHA256 全長>`(写真の共有リンクと同じ形)。
 *
 * トークンそのものは DB に置かない。DB が漏れても publicId だけではリンクを作れない。
 * 鍵は専用の環境変数 PROPERTY_ROOM_SHARE_SECRET だけ(12-19 発注者「新しい鍵を作る」)。署名の頭の印も写真と別
 * (=写真の共有リンクのトークンをこちらで使うことはできない・鍵を同じにしてしまっても混ざらない)。
 * ⚠未設定や短いときは null=公開リンクの機能を動かさない(既定の鍵は持たない)。鍵を変えると作ったリンクはすべて使えなくなる。
 * ⚠nginx の見本の正規表現(deploy/nginx/property-management.conf.example)と同じ形。変えたら両方を直す。
 */

export const ROOMS_PATH_PREFIX = "/rooms/";
export const ROOM_SHARE_SECRET_MIN_LENGTH = 32;
export const ROOM_SHARE_TOKEN_SOURCE = "[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}";
const TOKEN_RE = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/** 環境変数から署名鍵を読む。無ければ null(fail-closed)。 */
export function roomShareKey(secret: string | undefined = process.env.PROPERTY_ROOM_SHARE_SECRET): Buffer | null {
  const s = secret?.trim();
  if (!s || s.length < ROOM_SHARE_SECRET_MIN_LENGTH) return null;
  return Buffer.from(s, "utf8");
}

export const newRoomSharePublicId = (): string => crypto.randomBytes(16).toString("base64url");

const signPublicId = (publicId: string, key: Buffer): string =>
  crypto.createHmac("sha256", key).update(`property-room-share:v1:${publicId}`, "utf8").digest("base64url");

export const buildRoomShareToken = (publicId: string, key: Buffer): string => `${publicId}.${signPublicId(publicId, key)}`;

/** 形と署名が正しければ publicId を返す。DB を見る前に落とす。 */
export function verifyRoomShareToken(raw: string, key: Buffer): string | null {
  const m = TOKEN_RE.exec(raw);
  if (!m) return null;
  const expected = Buffer.from(signPublicId(m[1], key), "utf8");
  const actual = Buffer.from(m[2], "utf8");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  return m[1];
}

export const buildRoomShareUrl = (baseUrl: string, token: string): string =>
  `${baseUrl.replace(/\/+$/, "")}${ROOMS_PATH_PREFIX}${token}`;
