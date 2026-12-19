import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("next/server", async () => (await import("./route-mocks")).nextServerMock());
vi.mock("@/lib/api-helpers", async () => (await import("./route-mocks")).apiHelpersMock());
const h = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  loadMailSendConfig: vi.fn(),
  send: vi.fn(),
  read: vi.fn(),
  authorize: vi.fn(),
  meta: vi.fn(),
}));
vi.mock("@/lib/uploads-authorization", async (orig) => ({
  ...(await orig<typeof import("@/lib/uploads-authorization")>()),
  authorizeUploadAccess: h.authorize,
  resolveProtectedServeMeta: h.meta,
}));
vi.mock("@/lib/audit", () => ({ writeAuditLog: h.writeAuditLog }));
vi.mock("@/lib/mail/mail-config", () => ({ loadMailSendConfig: h.loadMailSendConfig, MAIL_CONFIG_ID: "singleton" }));
vi.mock("@/lib/mail/transport", () => ({ sendMailWithAttachments: h.send }));
vi.mock("@/lib/storage", () => ({ getStorage: () => ({ read: h.read }) }));
vi.mock("@/lib/sales-sheet/company-profile-store", () => ({ loadCompanyProfile: vi.fn(async () => ({ nameJa: "サンプル不動産" })) }));
vi.mock("@/lib/prisma", () => {
  const db: Record<string, unknown> = {
    deal: { findUnique: vi.fn(), findMany: vi.fn(async () => []) },
    property: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    dealDocument: { findMany: vi.fn(async () => []) },
    attachment: { findMany: vi.fn(async () => []) },
    propertyPhoto: { findMany: vi.fn(async () => []) },
    buildingPhoto: { findMany: vi.fn(async () => []) },
    fieldSurveyPinPhoto: { findMany: vi.fn(async () => []) },
    agent: { findMany: vi.fn(async () => []) },
    dealMailSend: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []), create: vi.fn() },
    dealMailSendRecipient: { updateMany: vi.fn(async () => ({ count: 1 })), findMany: vi.fn(async () => []) },
    auditLog: { createMany: vi.fn(async () => ({ count: 1 })) },
  };
  db.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(db));
  return { default: db };
});

import prismaMock from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { DEAL_ID, PROP_ID, jsonRequest as json } from "./route-mocks";
import { POST, GET as HISTORY } from "../../../app/api/deals/[id]/mail-sends/route";
import { GET as CANDIDATES } from "../../../app/api/deals/[id]/mail-candidates/route";
import { GET as AGENTS } from "../../../app/api/deals/[id]/mail-agents/route";
import { DEAL_MAIL_LIMITS } from "../mail-send-limits";

type Fn = ReturnType<typeof vi.fn>;
const pm = prismaMock as never as {
  deal: { findUnique: Fn; findMany: Fn };
  property: { findUnique: Fn };
  user: { findUnique: Fn };
  dealDocument: { findMany: Fn };
  attachment: { findMany: Fn };
  agent: { findMany: Fn };
  dealMailSend: { findFirst: Fn; findMany: Fn; create: Fn };
  dealMailSendRecipient: { updateMany: Fn; findMany: Fn };
  auditLog: { createMany: Fn };
  $transaction: Fn;
};
const OTHER_DEAL = "99999999-9999-4999-8999-999999999999";
const OTHER_PID = "88888888-8888-4888-8888-888888888888";
const DOC = "44444444-4444-4444-8444-444444444444";
const A1 = "55555555-5555-4555-8555-555555555555";
const TOKEN = "77777777-7777-4777-8777-777777777777";
const ctx = { params: Promise.resolve({ id: DEAL_ID }) };
const g = (resource: string, action: string) => ({ resource, action, granted: true });
const READ_ONLY = [g("deal", "read"), g("property", "read")];
const REGISTRY = [...READ_ONLY, g("registry_pdf", "preview"), g("registry_pdf", "download")];
const OWNER_FIELDS = ["owner_name", "owner_name_kana", "owner_phone", "owner_zip", "owner_address", "owner_note", "owner_email", "owner_corporate_number"];
const IDENTITY_OK = [...READ_ONLY, g("owner", "read"), ...OWNER_FIELDS.map((f) => g(f, "full"))];
const grant = (p: { resource: string; action: string; granted: boolean }[]) => (getUserPermissions as Fn).mockResolvedValue(p);
const CONFIG = { host: "h", port: 465, secure: true, user: "u", pass: "p", from: "info@example.jp", appBaseUrl: null, inquiryMailDetail: "minimal" };

const docRow = (o: Record<string, unknown> = {}) => ({
  id: DOC, dealId: DEAL_ID, docType: "funding_plan", variant: "", version: 1, pdfKey: `deals/${DEAL_ID}/f.pdf`,
  fileBaseName: "2099-0001_資金計画表_20261201", issuedAt: new Date("2026-12-01T00:00:00Z"), ...o,
});
const att = (o: Record<string, unknown> = {}) => ({
  id: A1, targetType: "property", targetId: PROP_ID, propertyId: PROP_ID, type: "general", isDeleted: false, fileName: "図面.pdf",
  fileSize: 1000, fileUrl: "/uploads/attachments/a.pdf", mimeType: "application/pdf", createdAt: new Date("2026-12-01T00:00:00Z"),
  docKind: null, dealId: null, dealCommon: false, docStage: null, ...o,
});
const body = (o: Record<string, unknown> = {}) => ({
  to: ["a@example.com"], subject: "件名", body: "本文", documentIds: [DOC], attachmentIds: [], sender: "info", clientToken: TOKEN, ...o,
});
const setAtts = (rows: Record<string, unknown>[]) =>
  pm.attachment.findMany.mockImplementation(async () => rows);
const sends = () => h.send.mock.calls.map((c) => c[1] as Record<string, unknown>);
const auditRows = (): { action: string; targetId: string; detail: Record<string, unknown> }[] => [
  ...pm.auditLog.createMany.mock.calls.flatMap((c) => c[0].data),
  ...h.writeAuditLog.mock.calls.map((c) => c[0]),
];

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as Fn).mockResolvedValue({ id: "u1", role: "office_staff" });
  grant(READ_ONLY);
  pm.deal.findUnique.mockResolvedValue({ id: DEAL_ID, dealNo: "2099-0001", name: "サンプル荘 101", propertyId: PROP_ID });
  pm.deal.findMany.mockResolvedValue([]);
  pm.property.findUnique.mockResolvedValue({ createdBy: "someone", assignedTo: null });
  pm.user.findUnique.mockResolvedValue({ name: "山田", email: "me@example.jp" });
  pm.dealDocument.findMany.mockReset().mockResolvedValue([docRow()]);
  setAtts([att()]);
  pm.dealMailSend.findFirst.mockReset().mockResolvedValue(null);
  pm.dealMailSend.create.mockReset().mockImplementation(async (a: { data: { recipients: { create: Record<string, unknown>[] } } }) => ({
    id: "s1",
    recipients: a.data.recipients.create.map((r, i) => ({ id: `r${i}`, ...r })),
  }));
  pm.dealMailSendRecipient.updateMany.mockReset().mockResolvedValue({ count: 1 });
  pm.$transaction.mockReset().mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prismaMock));
  pm.auditLog.createMany.mockReset().mockResolvedValue({ count: 1 });
  h.loadMailSendConfig.mockResolvedValue(CONFIG);
  h.read.mockResolvedValue({ body: Buffer.from("pdf"), contentType: "application/pdf", size: 3 });
  h.send.mockReset().mockResolvedValue({ ok: true });
  h.authorize.mockReset().mockResolvedValue("ok");
  h.meta.mockReset().mockResolvedValue(null);
});

const post = async (b: Record<string, unknown>) => POST(json("POST", b), ctx);
const codeOf = async (res: Response) => (await res.json()).error?.code;

describe("権限", () => {
  it("取引を見る権限が無ければ 403・送らない", async () => {
    grant([g("property", "read")]);
    const res = await post(body());
    expect(res.status).toBe(403);
    expect(h.send).not.toHaveBeenCalled();
  });
  it("取引を見るだけの人(書き込み権限なし)も送れる", async () => {
    const res = await post(body());
    expect(res.status).toBe(201);
    expect(sends()).toHaveLength(2); // 宛先1通+控え1通
  });
});

describe("入力の形(厳しめ)", () => {
  it("知らない項目(cc・bcc など)は 422", async () => {
    expect((await post({ ...body(), cc: ["x@example.com"] })).status).toBe(422);
    expect((await post({ ...body(), bcc: "x@example.com" })).status).toBe(422);
  });
  it("件名の改行・宛先の数・形", async () => {
    expect((await post(body({ subject: "a\r\nBcc: x@example.com" }))).status).toBe(422);
    expect((await post(body({ to: [] }))).status).toBe(422);
    expect((await post(body({ to: Array.from({ length: 6 }, (_, i) => `u${i}@example.com`) }))).status).toBe(422);
    const bad = await post(body({ to: ["a@example.com, b@example.com"] }));
    expect(bad.status).toBe(400);
    expect(await codeOf(bad)).toBe("INVALID_ADDRESS");
    expect(await codeOf(await post(body({ to: ["a@example.com", "A@example.com"] })))).toBe("DUPLICATE_RECIPIENT");
    expect(h.send).not.toHaveBeenCalled();
  });
  it("メール設定が無ければ 409", async () => {
    h.loadMailSendConfig.mockResolvedValue(null);
    expect(await codeOf(await post(body()))).toBe("MAIL_NOT_CONFIGURED");
  });
});

describe("押し直し", () => {
  const prev = (dealId: string) => ({
    id: "s0", dealId, createdAt: new Date(),
    recipients: [
      { id: "r0", toAddress: "a@example.com", isSelfCopy: false, result: "sent", errorCode: null },
      { id: "r1", toAddress: "me@example.jp", isSelfCopy: true, result: "sent", errorCode: null },
    ],
  });
  it("同じ鍵=前の結果を返す(送らない)", async () => {
    pm.dealMailSend.findFirst.mockResolvedValue(prev(DEAL_ID));
    const res = await post(body());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j).toMatchObject({ id: "s0", replayed: true, selfCopy: "sent", results: [{ recipientId: "r0", state: "sent" }] });
    expect(h.send).not.toHaveBeenCalled();
  });
  it("別の取引の鍵=409 CLIENT_TOKEN_MISMATCH", async () => {
    pm.dealMailSend.findFirst.mockResolvedValue(prev(OTHER_DEAL));
    const res = await post(body());
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("CLIENT_TOKEN_MISMATCH");
  });
  it("予約で一意制約に当たった(同時に押した)=前の結果を返す", async () => {
    pm.dealMailSend.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(prev(DEAL_ID));
    pm.dealMailSend.create.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    const res = await post(body());
    expect((await res.json()).replayed).toBe(true);
    expect(h.send).not.toHaveBeenCalled();
  });
});

describe("送れるファイル", () => {
  it("別の取引の書類は NOT_SELECTABLE", async () => {
    pm.dealDocument.findMany.mockResolvedValue([docRow({ dealId: OTHER_DEAL })]);
    expect(await codeOf(await post(body()))).toBe("NOT_SELECTABLE");
    expect(h.send).not.toHaveBeenCalled();
  });
  it("書類の置き場所が別の取引なら送らない", async () => {
    pm.dealDocument.findMany.mockResolvedValue([docRow({ pdfKey: `deals/${OTHER_DEAL}/f.pdf` })]);
    expect(await codeOf(await post(body()))).toBe("NOT_SELECTABLE");
  });
  it("書類は取引に縛って読む", async () => {
    await post(body());
    expect(pm.dealDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ dealId: DEAL_ID, id: { in: [DOC] } }),
    }));
  });
  it("別の物件の添付は NOT_SELECTABLE", async () => {
    setAtts([att({ targetId: OTHER_PID })]);
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
  });
  it("同じファイルを別の物件の記録が指していれば送らない", async () => {
    pm.attachment.findMany.mockImplementation(async (a: { where: Record<string, unknown> }) =>
      "OR" in a.where ? [att(), att({ id: "x", targetId: OTHER_PID, propertyId: OTHER_PID })] : [att()],
    );
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
  });
  it("物件を見られない人(担当外)は添付を送れない", async () => {
    (getApiSession as Fn).mockResolvedValue({ id: "u1", role: "field_staff" });
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
    expect(h.send).not.toHaveBeenCalled();
  });
  it("/uploads の守りで断られたら送らない(ダウンロードの扱いで聞く)", async () => {
    h.authorize.mockResolvedValue("forbidden");
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
    expect(h.authorize).toHaveBeenCalledWith(expect.objectContaining({ downloadIntent: true }));
  });
  it("謄本は ダウンロードの権限が無ければ送らない・あれば送って謄本の監査を残す", async () => {
    setAtts([att({ type: "registry" })]);
    grant([...READ_ONLY, g("registry_pdf", "preview")]);
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
    grant(REGISTRY);
    h.meta.mockResolvedValue({ kind: "registry", isRegistry: true, attachmentId: A1, propertyId: PROP_ID, certificateType: null, createdAt: null });
    const res = await post(body({ documentIds: [], attachmentIds: [A1] }));
    expect(res.status).toBe(201);
    expect(auditRows().find((a) => a.action === "registry_pdf_mail_send")).toMatchObject({ targetId: A1, detail: { dealId: DEAL_ID, sendId: "s1" } });
  });
  it("本人確認書類: 開けない人は送れない・開ける人は送れて本人確認書類の監査を残す", async () => {
    setAtts([att({ docKind: "identity_document" })]);
    h.meta.mockResolvedValue({ kind: "identity", attachmentId: A1, propertyId: PROP_ID, createdAt: null });
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
    grant(IDENTITY_OK);
    const res = await post(body({ documentIds: [], attachmentIds: [A1] }));
    expect(res.status).toBe(201);
    expect(auditRows().find((a) => a.action === "identity_document_mail_send")).toMatchObject({
      targetId: A1, detail: { dealId: DEAL_ID, sendId: "s1" },
    });
    const rec = pm.dealMailSend.create.mock.calls[0][0].data.attachments;
    expect(rec[0]).toMatchObject({ kind: "attachment", type: "identity" });
  });
  it("謄本の行に本人確認書類の記録も重なるファイルは、記録に両方の印を残す(@codex P1)", async () => {
    setAtts([att({ type: "registry", docKind: "identity_document" })]);
    grant([...IDENTITY_OK, g("registry_pdf", "preview"), g("registry_pdf", "download")]);
    h.meta.mockResolvedValue({ kind: "registry", isRegistry: true, attachmentId: A1, propertyId: PROP_ID, certificateType: null, createdAt: null });
    const res = await post(body({ documentIds: [], attachmentIds: [A1] }));
    expect(res.status).toBe(201);
    const rec = pm.dealMailSend.create.mock.calls[0][0].data.attachments;
    expect(rec[0]).toMatchObject({ kind: "attachment", type: "registry", identity: true });
  });
  it("反響資料・査定報告書は、本人確認書類を開ける人でも送らない(記録が同じファイルを指すときも)", async () => {
    grant(IDENTITY_OK);
    setAtts([att({ type: "referral" })]);
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
    pm.attachment.findMany.mockImplementation(async (a: { where: Record<string, unknown> }) =>
      "OR" in a.where ? [att(), att({ id: "x", type: "report" })] : [att()],
    );
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
    h.meta.mockResolvedValue({ kind: "report", attachmentId: "x", propertyId: PROP_ID, createdAt: null });
    setAtts([att()]);
    expect(await codeOf(await post(body({ documentIds: [], attachmentIds: [A1] })))).toBe("NOT_SELECTABLE");
    expect(h.send).not.toHaveBeenCalled();
  });
  it("実際に読んだ大きさで 20MB を超えたら TOO_LARGE(送らない)", async () => {
    h.read.mockResolvedValue({ body: Buffer.alloc(DEAL_MAIL_LIMITS.maxTotalBytes + 1), contentType: "application/pdf", size: 0 });
    expect(await codeOf(await post(body()))).toBe("TOO_LARGE");
    expect(h.send).not.toHaveBeenCalled();
    expect(pm.dealMailSend.create).not.toHaveBeenCalled();
  });
  it("ファイルが読めなければ 409 FILE_UNAVAILABLE", async () => {
    h.read.mockResolvedValue(null);
    expect(await codeOf(await post(body()))).toBe("FILE_UNAVAILABLE");
  });
});

describe("送り方", () => {
  it("1人ずつ別のメール・同じファイル・cc/bcc なし・最後に控え(ファイルなし)", async () => {
    const res = await post(body({ to: ["a@example.com", "b@example.com"] }));
    expect(res.status).toBe(201);
    const s = sends();
    expect(s.map((m) => m.to)).toEqual(["a@example.com", "b@example.com", "me@example.jp"]);
    for (const m of s) {
      expect(m).not.toHaveProperty("cc");
      expect(m).not.toHaveProperty("bcc");
      expect(typeof m.to).toBe("string");
    }
    expect((s[0].attachments as unknown[]).length).toBe(1);
    expect(s[0].attachments).toBe(s[1].attachments);
    expect((s[0].attachments as { filename: string }[])[0].filename).toBe("2099-0001_資金計画表_20261201.pdf");
    expect(s[2].subject).toBe("【控え】件名");
    expect(s[2].attachments).toEqual([]);
    expect(s[2].text).toContain("・a@example.com（送信済み）");
    const created = pm.dealMailSend.create.mock.calls[0][0].data;
    expect(created.recipients.create).toEqual([
      { toAddress: "a@example.com", sortOrder: 0, isSelfCopy: false },
      { toAddress: "b@example.com", sortOrder: 1, isSelfCopy: false },
      { toAddress: "me@example.jp", sortOrder: 2, isSelfCopy: true },
    ]);
    expect(created).not.toHaveProperty("body");
  });
  it("宛先に自分が入っていれば控えは送らない", async () => {
    const res = await post(body({ to: ["ME@example.jp"] }));
    expect((await res.json()).selfCopy).toBe("skipped");
    expect(sends()).toHaveLength(1);
  });
  it("一部送れなかった=200 partial・送れなかった行は failed", async () => {
    h.send.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, code: "EENVELOPE" }).mockResolvedValue({ ok: true });
    const res = await post(body({ to: ["a@example.com", "b@example.com"] }));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.partial).toBe(true);
    expect(j.results.map((r: { state: string }) => r.state)).toEqual(["sent", "failed"]);
    expect(pm.dealMailSendRecipient.updateMany).toHaveBeenCalledWith({
      where: { id: "r1", result: "sending", errorCode: null },
      data: expect.objectContaining({ result: "failed", errorCode: "EENVELOPE" }),
    });
  });
  it("送れたか分からない=送信中のまま失敗の印だけ(結果は書かない)", async () => {
    h.send.mockResolvedValueOnce({ ok: false, code: "ETIMEDOUT" }).mockResolvedValue({ ok: true });
    const res = await post(body());
    expect(res.status).toBe(200);
    const data = pm.dealMailSendRecipient.updateMany.mock.calls[0][0].data;
    expect(data.errorCode).toBe("ETIMEDOUT");
    expect(data).not.toHaveProperty("result");
    expect(auditRows().find((a) => a.action === "deal_mail_send")?.detail).toMatchObject({ unknown: 1 });
  });
  it("全部はっきり送れなかった=502・監査なし", async () => {
    h.send.mockResolvedValue({ ok: false, code: "EAUTH" });
    const res = await post(body());
    expect(res.status).toBe(502);
    expect(await codeOf(res)).toBe("SEND_FAILED");
    expect(auditRows()).toEqual([]);
  });
  it("控えが送れなくても全体は成功のまま", async () => {
    h.send.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, code: "EAUTH" });
    const res = await post(body());
    expect(res.status).toBe(201);
    expect((await res.json()).selfCopy).toBe("failed");
  });
  it("差出人=自分: 表示名「名前（会社名）」と返信先/info: 何も足さない", async () => {
    await post(body({ sender: "self" }));
    expect(sends()[0]).toMatchObject({ fromName: "山田（サンプル不動産）", replyTo: "me@example.jp" });
    h.send.mockClear();
    await post(body({ sender: "info", clientToken: "77777777-7777-4777-8777-777777777778" }));
    expect(sends()[0]).not.toHaveProperty("fromName");
    expect(sends()[0]).not.toHaveProperty("replyTo");
  });
  it("監査: 件数と ID だけ(宛先の @・ファイル名・件名は入らない)", async () => {
    setAtts([att({ type: "registry" })]);
    grant(REGISTRY);
    await post(body({ to: ["a@example.com", "b@example.com"], attachmentIds: [A1], subject: "秘密の件名" }));
    const rows = auditRows();
    const main = rows.find((a) => a.action === "deal_mail_send")!;
    expect(main).toMatchObject({ targetId: DEAL_ID, detail: { sendId: "s1", recipients: 2, sent: 2, documents: 1, attachments: 1, files: 2, selfCopy: "sent", sender: "info" } });
    const text = JSON.stringify(rows);
    expect(text).not.toContain("@");
    expect(text).not.toContain("図面");
    expect(text).not.toContain("資金計画表");
    expect(text).not.toContain("秘密の件名");
  });
  it("監査が取引で書けなければ 1 行ずつ書く", async () => {
    pm.auditLog.createMany.mockRejectedValue(new Error("db"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    await post(body());
    expect(h.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "deal_mail_send" }));
  });
  it("console に宛先・ファイル名を出さない", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    pm.dealMailSendRecipient.updateMany.mockRejectedValue(new Error("a@example.com 図面.pdf"));
    await post(body());
    const text = JSON.stringify(err.mock.calls);
    expect(text).not.toContain("@");
    expect(text).not.toContain("図面");
  });
});

describe("候補の一覧", () => {
  it("物件を見られない人には添付を出さない(書類は出す)", async () => {
    (getApiSession as Fn).mockResolvedValue({ id: "u1", role: "field_staff" });
    const j = await (await CANDIDATES(new Request("http://x"), ctx)).json();
    expect(j.attachments).toEqual([]);
    expect(j.documents).toHaveLength(1);
    expect(j.me).toEqual({ name: "山田", email: "me@example.jp" });
    expect(j.limits.maxRecipients).toBe(5);
    expect(j.subject).toBe("【書類のご送付】サンプル荘 101（取引番号 2099-0001）");
  });
  it("見られる人には添付・本人確認書類は開ける人だけ注意つきで", async () => {
    setAtts([att(), att({ id: "id1", docKind: "identity_document", fileUrl: "/uploads/attachments/b.pdf" })]);
    let j = await (await CANDIDATES(new Request("http://x"), ctx)).json();
    expect(j.attachments.map((a: { id: string }) => a.id)).toEqual([A1]);
    grant(IDENTITY_OK);
    j = await (await CANDIDATES(new Request("http://x"), ctx)).json();
    expect(j.attachments.find((a: { id: string }) => a.id === "id1")).toMatchObject({
      type: "identity", warning: "本人確認書類です。送ってよい相手か確かめてください",
    });
  });
  it("取引を見る権限が無ければ 403", async () => {
    grant([g("property", "read")]);
    expect((await CANDIDATES(new Request("http://x"), ctx)).status).toBe(403);
  });
});

describe("業者一覧の候補", () => {
  it("反響を見る権限が無ければ空(問い合わせもしない)", async () => {
    const j = await (await AGENTS(new Request("http://x/?q=サンプル"), ctx)).json();
    expect(j.agents).toEqual([]);
    expect(pm.agent.findMany).not.toHaveBeenCalled();
  });
  it("見られる人には会社名で探す(保管した業者・メールの無い業者は出さない)", async () => {
    grant([...READ_ONLY, g("agent_inquiry", "read")]);
    pm.agent.findMany.mockResolvedValue([{ id: "g1", companyName: "サンプル不動産", branchName: null, email: "x@example.com" }]);
    const j = await (await AGENTS(new Request("http://x/?q=サンプル"), ctx)).json();
    expect(j.agents).toHaveLength(1);
    expect(pm.agent.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ isArchived: false, email: { not: null } }),
      take: 20,
    }));
  });
});

describe("送付履歴", () => {
  const row = () => ({
    id: "s1", createdAt: new Date(), subject: "件名", senderMode: "self", totalSize: 10, sentBy: { name: "山田" },
    attachments: [
      { kind: "attachment", id: "a", fileName: "登記_元の名前.pdf", fileSize: 1, type: "registry" },
      { kind: "attachment", id: "b", fileName: "免許証_元の名前.jpg", fileSize: 1, type: "identity" },
      { kind: "document", id: "c", fileName: "資金計画表.pdf", fileSize: 1, type: "document" },
    ],
    recipients: [{ id: "r0", toAddress: "a@example.com", isSelfCopy: false, result: "sent", errorCode: null }],
  });
  it("謄本・本人確認書類の名前は見る権限の無い人に出さない", async () => {
    pm.dealMailSend.findMany.mockResolvedValue([row()]);
    const j = await (await HISTORY(new Request("http://x"), ctx)).json();
    expect(j.items[0].attachments.map((a: { fileName: string }) => a.fileName)).toEqual(["謄本PDF", "本人確認書類", "資金計画表.pdf"]);
    expect(j.items[0].recipients[0]).toMatchObject({ to: "a@example.com", state: "送信済み" });
  });
  it("見られる人には元の名前", async () => {
    grant([...IDENTITY_OK, g("registry_pdf", "preview")]);
    pm.dealMailSend.findMany.mockResolvedValue([row()]);
    const j = await (await HISTORY(new Request("http://x"), ctx)).json();
    expect(j.items[0].attachments.map((a: { fileName: string }) => a.fileName)).toEqual(["登記_元の名前.pdf", "免許証_元の名前.jpg", "資金計画表.pdf"]);
  });
  it("謄本かつ本人確認書類のファイルは、両方の権限がそろうときだけ元の名前(@codex P1)", async () => {
    const both = { kind: "attachment", id: "e", fileName: "重なり_元の名前.pdf", fileSize: 1, type: "registry", identity: true };
    pm.dealMailSend.findMany.mockResolvedValue([{ ...row(), attachments: [both] }]);
    grant([...READ_ONLY, g("registry_pdf", "preview")]);
    let j = await (await HISTORY(new Request("http://x"), ctx)).json();
    expect(j.items[0].attachments[0].fileName).toBe("本人確認書類");
    grant(IDENTITY_OK);
    j = await (await HISTORY(new Request("http://x"), ctx)).json();
    expect(j.items[0].attachments[0].fileName).toBe("謄本PDF");
    grant([...IDENTITY_OK, g("registry_pdf", "preview")]);
    j = await (await HISTORY(new Request("http://x"), ctx)).json();
    expect(j.items[0].attachments[0].fileName).toBe("重なり_元の名前.pdf");
  });
  it("物件を見られない人には、添付の名前を出さない(発行した書類の名前は出す)", async () => {
    grant([g("deal", "read"), g("registry_pdf", "preview"), g("owner", "read"), ...OWNER_FIELDS.map((f) => g(f, "full"))]);
    pm.dealMailSend.findMany.mockResolvedValue([
      { ...row(), attachments: [...row().attachments, { kind: "attachment", id: "d", fileName: "図面_元の名前.pdf", fileSize: 1, type: "general" }] },
    ]);
    const j = await (await HISTORY(new Request("http://x"), ctx)).json();
    expect(j.items[0].attachments.map((a: { fileName: string }) => a.fileName)).toEqual([
      "物件の添付ファイル", "物件の添付ファイル", "資金計画表.pdf", "物件の添付ファイル",
    ]);
  });
  it("物件がない取引でも履歴は読める", async () => {
    pm.deal.findUnique.mockResolvedValue({ id: DEAL_ID, dealNo: "2099-0001", name: "サンプル", propertyId: null });
    pm.dealMailSend.findMany.mockResolvedValue([]);
    const res = await HISTORY(new Request("http://x"), ctx);
    expect(res.status).toBe(200);
  });
});
