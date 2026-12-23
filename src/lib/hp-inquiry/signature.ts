/**
 * HP(WordPress)の査定フォームから届く申込の署名(2026-12-23 発注者)。
 *
 * 送る側(プラグイン ligare-satei-form-103 1.0.7)と受ける側で同じ秘密の鍵を持ち、
 *   署名 = HMAC-SHA256(鍵, "v1." + 送った時刻(UNIX 秒) + "." + 本文そのもの) の16進
 * をヘッダーで送る。受け口は同じ計算をして、長さをそろえてから timingSafeEqual で比べる。
 *  - 送った時刻が今と5分以上ずれていたら受けない(古い要求の再送を防ぐ)。
 *  - 5分以内の同じ要求の再送は、申込の番号の一意(dm_inquiries の (source, external_id))で1件のまま。
 *  - 鍵は app.env の HP_INQUIRY_SECRET。無い・32字未満なら受け口は止まる(null)。鍵と署名はどこにも書かない。
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const HP_INQUIRY_SECRET_ENV = "HP_INQUIRY_SECRET";
export const HP_INQUIRY_SECRET_MIN = 32;
export const HP_INQUIRY_TIMESTAMP_HEADER = "x-ligare-timestamp";
export const HP_INQUIRY_SIGNATURE_HEADER = "x-ligare-signature";
/** 送った時刻と今のずれの上限(前後とも)。 */
export const HP_INQUIRY_MAX_SKEW_MS = 5 * 60_000;

const TIMESTAMP_RE = /^[0-9]{10}$/;
const SIGNATURE_RE = /^v1=([0-9a-f]{64})$/;

/** app.env の鍵(前後の空白は除く)。無い・短すぎるときは null=受け口を止める。 */
export function readHpInquirySecret(env: Record<string, string | undefined> = process.env): string | null {
  const v = (env[HP_INQUIRY_SECRET_ENV] ?? "").trim();
  return v.length >= HP_INQUIRY_SECRET_MIN ? v : null;
}

/** 署名(16進64字)。送る側と同じ計算(テストと、プラグインとの突き合わせに使う)。 */
export function signHpInquiry(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`v1.${timestamp}.${body}`, "utf8").digest("hex");
}

export type HpSignatureVerdict = "ok" | "bad" | "stale";

/**
 * 署名と時刻を確かめる。形が違う・署名が合わない=bad、時刻が5分以上ずれている=stale。
 * 時刻は署名の中にも入っているので、時刻だけ書き換えた要求は bad になる。
 */
export function verifyHpInquirySignature(args: {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  body: string;
  nowMs: number;
}): HpSignatureVerdict {
  const ts = (args.timestamp ?? "").trim();
  const m = SIGNATURE_RE.exec((args.signature ?? "").trim());
  if (!TIMESTAMP_RE.test(ts) || !m) return "bad";
  const expected = Buffer.from(signHpInquiry(args.secret, ts, args.body), "utf8");
  const given = Buffer.from(m[1], "utf8");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "bad";
  if (Math.abs(args.nowMs - Number(ts) * 1000) > HP_INQUIRY_MAX_SKEW_MS) return "stale";
  return "ok";
}
