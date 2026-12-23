import { describe, it, expect, vi } from "vitest";
import { recordHpInquiry, type HpInquiryClientLike } from "../record";
import { parseHpInquiryPayload, type HpInquiryValue } from "../payload";

// 2026-12-23 発注者「HP の査定フォームの申込を社内システムへ」: 同じ申込は1件・受付メールの状態。

const NOW_MS = Date.UTC(2026, 11, 23, 3, 0, 0);

function value(over: Record<string, unknown> = {}): HpInquiryValue {
  const r = parseHpInquiryPayload({
    v: 1, id: "77", submittedAt: new Date(NOW_MS - 1000).toISOString(),
    name: "見本 花子", phone: "03-1234-5678", email: "mihon@example.com", contactPref: "phone",
    contactTime: null, message: null, propertyAddress: null, sourcePage: "売却",
    ad: { gclid: "Gclid_1" }, review: { suspect: false, reasons: [], recaptchaScore: 0.7, recaptchaUnverified: null }, autoReplySent: true,
    ...over,
  }, NOW_MS);
  if (r.kind !== "ok") throw new Error("bad fixture");
  return r.value;
}

function client(opts: { createError?: unknown; existing?: { id: string; requestFingerprint: string | null } | null } = {}) {
  const create = vi.fn(async () => {
    if (opts.createError) throw opts.createError;
    return { id: "inq-1" };
  });
  const findUnique = vi.fn(async () => opts.existing ?? null);
  return { c: { dmInquiry: { create, findUnique } } as unknown as HpInquiryClientLike, create, findUnique };
}

describe("recordHpInquiry", () => {
  it("source=hp・HP の番号・送信元ページ・指紋・広告の印・判定を入れる", async () => {
    const v = value();
    const { c, create } = client();
    expect(await recordHpInquiry(c, v)).toEqual({ kind: "recorded", inquiryId: "inq-1" });
    const data = (create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data).toMatchObject({
      source: "hp", externalId: "77", sourcePage: "売却", requestFingerprint: v.fingerprint,
      gclid: "Gclid_1", spamSuspect: false, recaptchaScore: 0.7, autoReplyStatus: "sent_by_hp",
    });
    expect(data.draftId).toBeUndefined();
    expect(data.scenarioId).toBeUndefined();
  });
  it("HP が自動返信を送っていない(要確認・メールなし)=skipped(このアプリからも送らない)", async () => {
    for (const v of [value({ autoReplySent: false }), value({ review: { suspect: true, reasons: ["no_js"] } }), value({ email: null, contactPref: null })]) {
      const { c, create } = client();
      await recordHpInquiry(c, v);
      expect((create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data.autoReplyStatus).toBe("skipped");
    }
  });
  it("要確認で届いたら要確認のまま入れる", async () => {
    const { c, create } = client();
    await recordHpInquiry(c, value({ review: { suspect: true, reasons: ["honeypot"], recaptchaScore: null, recaptchaUnverified: null } }));
    expect((create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data).toMatchObject({ spamSuspect: true, spamReason: "hp_honeypot" });
  });
  it("同じ番号がもう入っている(一意にぶつかる)・中身が同じ=duplicate(増やさない)", async () => {
    const v = value();
    const { c, findUnique } = client({ createError: { code: "P2002" }, existing: { id: "inq-0", requestFingerprint: v.fingerprint } });
    expect(await recordHpInquiry(c, v)).toEqual({ kind: "duplicate", inquiryId: "inq-0" });
    expect(findUnique).toHaveBeenCalledWith({
      where: { source_externalId: { source: "hp", externalId: "77" } },
      select: { id: true, requestFingerprint: true },
    });
  });
  it("同じ番号で中身が違う=conflict(受けない)", async () => {
    const { c } = client({ createError: { code: "P2002" }, existing: { id: "inq-0", requestFingerprint: "f".repeat(64) } });
    expect(await recordHpInquiry(c, value())).toEqual({ kind: "conflict" });
  });
  it("一意以外の DB の失敗はそのまま投げる(受け口は busy=HP は送り直す)", async () => {
    const err = new Error("db down");
    const { c } = client({ createError: err });
    await expect(recordHpInquiry(c, value())).rejects.toBe(err);
  });
});
