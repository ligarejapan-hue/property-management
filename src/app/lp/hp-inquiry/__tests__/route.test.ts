import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ default: { dmInquiry: { create: vi.fn(), findUnique: vi.fn() } } }));
vi.mock("@/lib/sale-dm-letter/inquiry-notify", () => ({ startInquiryNotify: vi.fn() }));
vi.mock("@/lib/sale-dm-letter/inquiry-auto-reply", () => ({ startInquiryAutoReply: vi.fn() }));

import { POST } from "@/app/lp/hp-inquiry/route";
import prisma from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { startInquiryNotify } from "@/lib/sale-dm-letter/inquiry-notify";
import { startInquiryAutoReply } from "@/lib/sale-dm-letter/inquiry-auto-reply";
import { signHpInquiry } from "@/lib/hp-inquiry/signature";
import { sanitizeAuditDetail } from "@/lib/audit-log-detail-safety";
import { normalizePublicSlug } from "@/lib/sale-dm-letter/lp-public";

// 2026-12-23 発注者「HP の査定フォームの申込を、社内システムの「査定の申込」にも入れる」: 受け口 POST /lp/hp-inquiry。

const SECRET = "test-secret-for-hp-inquiry-0123456789abcdef";
const db = prisma as unknown as { dmInquiry: { create: ReturnType<typeof vi.fn>; findUnique: ReturnType<typeof vi.fn> } };
const audit = writeAuditLog as unknown as ReturnType<typeof vi.fn>;
const notify = startInquiryNotify as unknown as ReturnType<typeof vi.fn>;
const autoReply = startInquiryAutoReply as unknown as ReturnType<typeof vi.fn>;

const PII = { name: "見本 太郎", phone: "090-1234-5678", email: "mihon@example.com", message: "売却を考えています", propertyAddress: "〇〇区〇〇1丁目" };

function body(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: 1, id: "555", submittedAt: new Date(Date.now() - 30_000).toISOString(),
    ...PII, contactPref: "either", contactTime: "平日の午後", sourcePage: "売却査定",
    ad: { utm_source: "chatgpt", gclid: "Cj0KCQ-abc_123" },
    review: { suspect: false, reasons: [], recaptchaScore: 0.9, recaptchaUnverified: null },
    autoReplySent: true,
    ...over,
  });
}

let seq = 0;
function post(raw: string, opts: { ts?: number; secret?: string; sig?: string | null; contentType?: string } = {}) {
  seq += 1;
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    "content-type": opts.contentType ?? "application/json",
    "x-real-ip": `10.20.${Math.floor(seq / 250)}.${seq % 250}`,
    "x-ligare-timestamp": ts,
  };
  const sig = opts.sig === undefined ? `v1=${signHpInquiry(opts.secret ?? SECRET, ts, raw)}` : opts.sig;
  if (sig !== null) headers["x-ligare-signature"] = sig;
  return POST(new Request("http://localhost:3000/lp/hp-inquiry", { method: "POST", headers, body: raw }) as never);
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
const ENV_BACKUP = process.env.HP_INQUIRY_SECRET;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.HP_INQUIRY_SECRET = SECRET;
  db.dmInquiry.create.mockResolvedValue({ id: "inq-1" });
  db.dmInquiry.findUnique.mockResolvedValue(null);
});
afterEach(() => {
  if (ENV_BACKUP === undefined) delete process.env.HP_INQUIRY_SECRET;
  else process.env.HP_INQUIRY_SECRET = ENV_BACKUP;
});

/** ログ・監査・応答に個人情報・鍵・署名が出ていないこと。 */
function expectNoSecretsLeaked(extra: string[] = []) {
  const logged = JSON.stringify([audit.mock.calls, errorSpy.mock.calls]);
  for (const v of [...Object.values(PII), SECRET, ...extra]) expect(logged).not.toContain(v);
}

describe("POST /lp/hp-inquiry: 受け付ける", () => {
  it("正しい署名=記録して accepted・通知メールを起動・受付メールは送らない(HP が送る)", async () => {
    const res = await post(body());
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ result: "accepted" });
    expect(db.dmInquiry.create).toHaveBeenCalledTimes(1);
    const data = db.dmInquiry.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ source: "hp", externalId: "555", name: PII.name, gclid: "Cj0KCQ-abc_123", autoReplyStatus: "sent_by_hp" });
    expect(notify).toHaveBeenCalledWith("inq-1");
    expect(autoReply).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "hp_inquiry_submit", targetId: "inq-1",
      detail: expect.objectContaining({ result: "accepted", externalId: "555", suspect: false }),
    }));
    expectNoSecretsLeaked();
  });
  it("監査の detail は許可リストのキーだけ(画面に出しても中身が漏れない)", async () => {
    await post(body());
    const detail = audit.mock.calls[0][0].detail as Record<string, unknown>;
    expect(sanitizeAuditDetail("hp_inquiry_submit", detail)).toEqual(detail);
  });
  it("要確認で届いた申込も記録する(要確認のまま・受付メールなし・通知メールは送る=件名に【要確認】)", async () => {
    const res = await post(body({ review: { suspect: true, reasons: ["no_js"], recaptchaScore: null, recaptchaUnverified: null } }));
    expect(await json(res)).toEqual({ result: "accepted" });
    expect(db.dmInquiry.create.mock.calls[0][0].data).toMatchObject({ spamSuspect: true, spamReason: "hp_no_js", autoReplyStatus: "skipped" });
    expect(notify).toHaveBeenCalledWith("inq-1");
    expect(audit.mock.calls[0][0].detail).toMatchObject({ suspect: true });
  });
});

describe("POST /lp/hp-inquiry: 同じ申込の再送", () => {
  it("同じ番号・同じ中身=duplicate(増やさない・通知も2回目は送らない)", async () => {
    const raw = body();
    await post(raw);
    const first = db.dmInquiry.create.mock.calls[0][0].data as { requestFingerprint: string };
    db.dmInquiry.create.mockRejectedValueOnce({ code: "P2002" });
    db.dmInquiry.findUnique.mockResolvedValueOnce({ id: "inq-1", requestFingerprint: first.requestFingerprint });
    notify.mockClear();
    const res = await post(raw);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ result: "duplicate" });
    expect(notify).not.toHaveBeenCalled();
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: "hp_inquiry_submit", detail: expect.objectContaining({ result: "duplicate" }) }));
  });
  it("同じ番号で中身が違う=409 rejected(理由は外に出さない・監査に conflict)", async () => {
    db.dmInquiry.create.mockRejectedValueOnce({ code: "P2002" });
    db.dmInquiry.findUnique.mockResolvedValueOnce({ id: "inq-1", requestFingerprint: "0".repeat(64) });
    const res = await post(body());
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ result: "rejected" });
    expect(notify).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "hp_inquiry_rejected", detail: expect.objectContaining({ reason: "conflict", externalId: "555" }) }));
    expectNoSecretsLeaked();
  });
});

describe("POST /lp/hp-inquiry: 受けない", () => {
  it("鍵が無い=503 unavailable(何も記録しない)", async () => {
    delete process.env.HP_INQUIRY_SECRET;
    const res = await post(body());
    expect(res.status).toBe(503);
    expect(await json(res)).toEqual({ result: "unavailable" });
    expect(db.dmInquiry.create).not.toHaveBeenCalled();
  });
  it("署名が違う鍵・署名なし・本文を書き換えた=401 rejected(監査は理由だけ)", async () => {
    const raw = body();
    const forged = `v1=${signHpInquiry("another-secret-for-hp-inquiry-0123456789", String(Math.floor(Date.now() / 1000)), raw)}`;
    for (const res of [await post(raw, { sig: forged }), await post(raw, { sig: null })]) {
      expect(res.status).toBe(401);
      expect(await json(res)).toEqual({ result: "rejected" });
    }
    const ts = Math.floor(Date.now() / 1000);
    const good = `v1=${signHpInquiry(SECRET, String(ts), raw)}`;
    const tampered = await post(body({ name: "別人" }), { ts, sig: good });
    expect(tampered.status).toBe(401);
    expect(db.dmInquiry.create).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "hp_inquiry_rejected", detail: expect.objectContaining({ reason: "signature", externalId: null }) }));
    expectNoSecretsLeaked([forged.slice(3), good.slice(3)]);
  });
  it("6分前に署名した要求(古い要求の再送)=401・監査に stale", async () => {
    const res = await post(body(), { ts: Math.floor(Date.now() / 1000) - 6 * 60 });
    expect(res.status).toBe(401);
    expect(db.dmInquiry.create).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "hp_inquiry_rejected", detail: expect.objectContaining({ reason: "stale" }) }));
  });
  it("JSON でない content-type=415・大きすぎる本文=413", async () => {
    expect((await post(body(), { contentType: "application/x-www-form-urlencoded" })).status).toBe(415);
    expect((await post(body({ message: "x".repeat(40 * 1024) }))).status).toBe(413);
    expect(db.dmInquiry.create).not.toHaveBeenCalled();
  });
  it("署名は正しいが形が違う(名前なし・JSON でない)=422 invalid(入力値は返さない)", async () => {
    const bad = await post(body({ name: "" }));
    expect(bad.status).toBe(422);
    expect(await json(bad)).toEqual({ result: "invalid" });
    const notJson = await post("not json");
    expect(notJson.status).toBe(422);
    expect(db.dmInquiry.create).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "hp_inquiry_rejected", detail: expect.objectContaining({ reason: "invalid", externalId: "555" }) }));
    expectNoSecretsLeaked();
  });
  it("DB の失敗=503 busy(HP は送り直す)・ログはエラーの種類だけ", async () => {
    db.dmInquiry.create.mockRejectedValueOnce(Object.assign(new Error(`failed for ${PII.name} ${PII.phone}`), { name: "PrismaClientUnknownRequestError" }));
    const res = await post(body());
    expect(res.status).toBe(503);
    expect(await json(res)).toEqual({ result: "busy" });
    expect(errorSpy).toHaveBeenCalledWith("[hp_inquiry] record failed", { name: "PrismaClientUnknownRequestError" });
    expectNoSecretsLeaked();
  });
});

describe("公開名 hp-inquiry は使えない(受け口の固定の道と重なる)", () => {
  it("normalizePublicSlug は invalid", () => {
    expect(normalizePublicSlug("hp-inquiry")).toEqual({ kind: "invalid" });
    expect(normalizePublicSlug("HP-Inquiry")).toEqual({ kind: "invalid" });
    expect(normalizePublicSlug("hp-inquiry2")).toEqual({ kind: "ok", value: "hp-inquiry2" });
  });
});
