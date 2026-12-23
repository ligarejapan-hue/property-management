import { describe, it, expect } from "vitest";
import { createHmac } from "node:crypto";
import {
  HP_INQUIRY_MAX_SKEW_MS,
  readHpInquirySecret,
  signHpInquiry,
  verifyHpInquirySignature,
} from "../signature";

// 2026-12-23 発注者「HP の査定フォームの申込を社内システムへ」: 署名・時刻・鍵の検査。

const SECRET = "test-secret-for-hp-inquiry-0123456789abcdef";
const NOW_MS = Date.UTC(2026, 11, 23, 3, 0, 0);
const TS = String(Math.floor(NOW_MS / 1000));
const BODY = '{"v":1,"id":"123"}';

function sig(secret = SECRET, ts = TS, body = BODY): string {
  return `v1=${signHpInquiry(secret, ts, body)}`;
}

describe("readHpInquirySecret", () => {
  it("32字以上だけ受ける(前後の空白は除く)・無い・短いは null", () => {
    expect(readHpInquirySecret({ HP_INQUIRY_SECRET: SECRET })).toBe(SECRET);
    expect(readHpInquirySecret({ HP_INQUIRY_SECRET: `  ${SECRET}\n` })).toBe(SECRET);
    expect(readHpInquirySecret({ HP_INQUIRY_SECRET: "short" })).toBeNull();
    expect(readHpInquirySecret({ HP_INQUIRY_SECRET: "x".repeat(31) })).toBeNull();
    expect(readHpInquirySecret({})).toBeNull();
  });
});

describe("signHpInquiry", () => {
  it("HMAC-SHA256(鍵, 'v1.<時刻>.<本文>') の16進(プラグインの hash_hmac と同じ計算)", () => {
    const expected = createHmac("sha256", SECRET).update(`v1.${TS}.${BODY}`).digest("hex");
    expect(signHpInquiry(SECRET, TS, BODY)).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
  });
  it("本文が日本語でも UTF-8 で計算する", () => {
    const body = '{"name":"見本 太郎"}';
    expect(signHpInquiry(SECRET, TS, body)).toBe(createHmac("sha256", SECRET).update(Buffer.from(`v1.${TS}.${body}`, "utf8")).digest("hex"));
  });
});

describe("verifyHpInquirySignature", () => {
  const base = { secret: SECRET, timestamp: TS, signature: sig(), body: BODY, nowMs: NOW_MS };

  it("正しい署名と今の時刻=ok", () => {
    expect(verifyHpInquirySignature(base)).toBe("ok");
  });
  it("鍵が違う・本文が1字違う・時刻を書き換えた=bad", () => {
    expect(verifyHpInquirySignature({ ...base, signature: sig("another-secret-for-hp-inquiry-0123456789") })).toBe("bad");
    expect(verifyHpInquirySignature({ ...base, body: '{"v":1,"id":"124"}' })).toBe("bad");
    expect(verifyHpInquirySignature({ ...base, timestamp: String(Number(TS) + 1) })).toBe("bad");
  });
  it("ヘッダーが無い・形が違う=bad", () => {
    expect(verifyHpInquirySignature({ ...base, signature: null })).toBe("bad");
    expect(verifyHpInquirySignature({ ...base, timestamp: null })).toBe("bad");
    expect(verifyHpInquirySignature({ ...base, signature: signHpInquiry(SECRET, TS, BODY) })).toBe("bad"); // v1= なし
    expect(verifyHpInquirySignature({ ...base, signature: `v1=${signHpInquiry(SECRET, TS, BODY).toUpperCase()}` })).toBe("bad");
    expect(verifyHpInquirySignature({ ...base, signature: "v1=abc" })).toBe("bad");
    expect(verifyHpInquirySignature({ ...base, timestamp: "12345", signature: sig(SECRET, "12345") })).toBe("bad");
    expect(verifyHpInquirySignature({ ...base, timestamp: `${TS}000`, signature: sig(SECRET, `${TS}000`) })).toBe("bad"); // ミリ秒は受けない
  });
  it("時刻が5分を超えて古い・先すぎる=stale(署名は正しくても)", () => {
    const old = String(Math.floor((NOW_MS - HP_INQUIRY_MAX_SKEW_MS - 1000) / 1000));
    const ahead = String(Math.floor((NOW_MS + HP_INQUIRY_MAX_SKEW_MS + 2000) / 1000));
    expect(verifyHpInquirySignature({ ...base, timestamp: old, signature: sig(SECRET, old) })).toBe("stale");
    expect(verifyHpInquirySignature({ ...base, timestamp: ahead, signature: sig(SECRET, ahead) })).toBe("stale");
  });
  it("5分ちょうどまでは受ける", () => {
    const edge = String(Math.floor((NOW_MS - HP_INQUIRY_MAX_SKEW_MS) / 1000));
    expect(verifyHpInquirySignature({ ...base, timestamp: edge, signature: sig(SECRET, edge) })).toBe("ok");
  });
});
