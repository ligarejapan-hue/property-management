import { vi, describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 電話で受けた申込の手での登録・一括査定サイトの反響を「査定の申込」の画面に並べる(2026-12-24 発注者承認)。
// 権限は本物の route-guard(requireSaleDmAccess / requireSaleDmWriteAccess)を通す。

vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  class MockNextResponse extends Response {
    static json = (b: unknown, init?: ResponseInit) => Response.json(b, init);
  }
  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse };
});

const h = vi.hoisted(() => {
  class MockApiError extends Error {
    status: number;
    code: string;
    constructor(s: number, m: string, c = "ERROR") {
      super(m);
      this.status = s;
      this.code = c;
    }
  }
  const state = {
    session: { id: "u1", role: "admin" } as { id: string; role: string } | null,
    canWrite: true,
    phoneLevel: "full",
    properties: [] as Array<Record<string, unknown>>,
  };
  return {
    MockApiError,
    state,
    create: vi.fn(async () => ({ id: "inq-phone-1" })),
    findMany: vi.fn(async () => state.properties),
  };
});

vi.mock("@/lib/api-helpers", () => ({
  ApiError: h.MockApiError,
  getApiSession: vi.fn(async () => {
    if (!h.state.session) throw new h.MockApiError(401, "ログインが必要です", "UNAUTHORIZED");
    return h.state.session;
  }),
  getUserPermissions: vi.fn(async () => []),
  getOwnerDisplayConfig: vi.fn(async () => ({ name: "full", zip: "full", address: "full", phone: h.state.phoneLevel, email: "full" })),
  parseJsonBody: async (r: Request) => r.json(),
  handleApiError: (e: unknown) => {
    const x = e as { status?: unknown; code?: unknown; issues?: unknown; message?: string };
    if (typeof x?.status === "number") return Response.json({ error: { code: x.code, message: x.message } }, { status: x.status });
    if (Array.isArray(x?.issues)) return Response.json({ error: { code: "VALIDATION_ERROR" } }, { status: 422 });
    return Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
  },
}));
vi.mock("@/lib/permissions", () => ({
  hasPermission: (_p: unknown, res: string, act: string) => (res === "property" && act === "write" ? h.state.canWrite : true),
}));
vi.mock("@/lib/dm-export", () => ({ isPlainOwnerLevel: (l: string) => l === "full" }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  default: { dmInquiry: { create: h.create }, property: { findMany: h.findMany } },
}));

import { POST } from "@/app/api/properties/sale-dm/inquiries/phone/route";
import { GET } from "@/app/api/properties/sale-dm/inquiries/bulk-assessment/route";
import { writeAuditLog } from "@/lib/audit";
import { sanitizeAuditDetail } from "@/lib/audit-log-detail-safety";
import { checkPhoneReceivedAt } from "@/lib/sale-dm-letter/inquiry-phone";
import { AD_INTAKE_SOURCES, INQUIRY_SOURCES, isAdIntakeSource, isSpamReviewSource, NOTIFY_NOT_NEEDED } from "@/lib/sale-dm-letter/inquiry-source";
import { parseInquiryListFilter, inquiryListFilterWhere } from "@/lib/sale-dm-letter/inquiry-list-filter";

const audit = writeAuditLog as unknown as ReturnType<typeof vi.fn>;
const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

const OK_BODY = {
  name: "山田 太郎",
  phone: "090-1234-5678",
  email: null,
  contactTime: "平日の夕方",
  message: "世田谷の戸建てを売りたい",
  propertyAddress: "世田谷区経堂1-2-3",
  adChannel: "yahoo",
  receivedAt: null as string | null,
};
function post(body: unknown) {
  const req = new Request("http://localhost/api/properties/sale-dm/inquiries/phone", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return POST(req as never);
}

beforeEach(() => {
  h.state.session = { id: "u1", role: "admin" };
  h.state.canWrite = true;
  h.state.phoneLevel = "full";
  h.state.properties = [];
  h.create.mockClear();
  h.findMany.mockClear();
  audit.mockClear();
});

describe("出どころ「電話」", () => {
  it("広告から来た反響の仲間(段階・どの広告から・絞り込み)だが、要確認(営業よけ)の対象ではない", () => {
    expect(INQUIRY_SOURCES).toContain("phone");
    expect(AD_INTAKE_SOURCES).toContain("phone");
    expect(isAdIntakeSource("phone")).toBe(true);
    expect(isSpamReviewSource("phone")).toBe(false);
    expect(isSpamReviewSource("public")).toBe(true);
    expect(isSpamReviewSource("hp")).toBe(true);
  });
  it("絞り込み: 出どころ=電話・広告の種類と重ねても電話が残る", () => {
    expect(parseInquiryListFilter({ get: (k) => (k === "origin" ? "phone" : null) })).toEqual({ channel: null, origin: "phone" });
    expect(inquiryListFilterWhere({ channel: "yahoo", origin: "phone" })).toEqual({ adChannel: "yahoo", source: "phone" });
  });
  it("migration: CHECK に「または source='phone'」を足すだけ(列は足さない・行は書き換えない)", () => {
    const sql = code("prisma/migrations/20261224010000_dm_inquiry_phone_source/migration.sql");
    expect(sql).toContain(`CHECK ("draft_id" IS NOT NULL OR "scenario_id" IS NOT NULL OR ("source" = 'hp' AND "external_id" IS NOT NULL) OR "source" = 'phone');`);
    expect(sql).not.toMatch(/ADD COLUMN|UPDATE "dm_inquiries"/);
  });
  it("要確認の切り替えの窓口は電話の申込を受けない", () => {
    const s = code("src/app/api/properties/sale-dm/inquiries/[inquiryId]/review/route.ts");
    expect(s).toContain("if (!isSpamReviewSource(found.source)) {");
  });
});

describe("受けた日時の決まり", () => {
  const now = new Date("2026-12-24T03:00:00.000Z");
  it("今・少し前・1年以内は通す", () => {
    expect(checkPhoneReceivedAt(now, now)).toEqual({ ok: true });
    expect(checkPhoneReceivedAt(new Date("2026-01-01T00:00:00.000Z"), now)).toEqual({ ok: true });
    expect(checkPhoneReceivedAt(new Date(now.getTime() + 4 * 60 * 1000), now)).toEqual({ ok: true });
  });
  it("先の日時・1年より前・壊れた日時は断る", () => {
    expect(checkPhoneReceivedAt(new Date(now.getTime() + 60 * 60 * 1000), now)).toEqual({ ok: false, reason: "future" });
    expect(checkPhoneReceivedAt(new Date("2025-12-01T00:00:00.000Z"), now)).toEqual({ ok: false, reason: "too_old" });
    expect(checkPhoneReceivedAt(new Date("x"), now)).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("POST /api/properties/sale-dm/inquiries/phone(電話で受けた申込を登録)", () => {
  it("登録: source=phone・通知メールは送らない印・選んだ広告は「手で直した」印つき", async () => {
    const res = await post(OK_BODY);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ inquiry: { id: "inq-phone-1" } });
    const data = (h.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data).toMatchObject({
      source: "phone",
      name: "山田 太郎",
      phone: "090-1234-5678",
      propertyAddress: "世田谷区経堂1-2-3",
      adChannel: "yahoo",
      adChannelManual: true,
      notifyStatus: NOTIFY_NOT_NEEDED,
    });
    // 受付メール・追客メールの入口(autoReplyStatus=sent)は作らない=既定の none のまま。
    expect(data).not.toHaveProperty("autoReplyStatus");
    expect(data).not.toHaveProperty("draftId");
  });

  it("広告が分からない(unknown)なら「手で直した」印は付けない", async () => {
    await post({ ...OK_BODY, adChannel: "unknown" });
    const data = (h.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data).toMatchObject({ adChannel: "unknown", adChannelManual: false });
  });

  it("監査は どの広告から・受けた日時・結果 だけ(名前・電話・要望・所在地は書かない)", async () => {
    await post({ ...OK_BODY, receivedAt: "2026-12-24T01:00:00+09:00" });
    const a = audit.mock.calls[0][0];
    expect(a).toMatchObject({ action: "sale_dm_inquiry_phone_create", targetTable: "dm_inquiries", targetId: "inq-phone-1" });
    expect(a.detail).toEqual({
      adChannel: "yahoo",
      receivedAt: "2026-12-23T16:00:00.000Z",
      result: "created",
    });
    expect(sanitizeAuditDetail("sale_dm_inquiry_phone_create", a.detail)).toEqual(a.detail);
    const text = JSON.stringify(a);
    for (const pii of ["山田", "090", "世田谷", "夕方"]) expect(text).not.toContain(pii);
  });

  it("入力の決まりは公開ページと同じ(名前に数字・電話が短い は 400)・先の日時も 400", async () => {
    expect((await post({ ...OK_BODY, name: "山田090" })).status).toBe(400);
    expect((await post({ ...OK_BODY, phone: "123" })).status).toBe(400);
    expect((await post({ ...OK_BODY, receivedAt: "2099-01-01T00:00:00Z" })).status).toBe(400);
    expect((await post({ ...OK_BODY, adChannel: "bing" })).status).toBe(422);
    expect(h.create).not.toHaveBeenCalled();
  });

  it("ログインなし・書き込み権限なし・現地担当・電話を平文で見られない人は登録できない", async () => {
    h.state.session = null;
    expect((await post(OK_BODY)).status).toBe(401);
    h.state.session = { id: "u1", role: "admin" };
    h.state.canWrite = false;
    expect((await post(OK_BODY)).status).toBe(403);
    h.state.canWrite = true;
    h.state.session = { id: "u2", role: "field_staff" };
    expect((await post(OK_BODY)).status).toBe(403);
    h.state.session = { id: "u1", role: "office_staff" };
    h.state.phoneLevel = "masked";
    expect((await post(OK_BODY)).status).toBe(403);
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe("GET /api/properties/sale-dm/inquiries/bulk-assessment(一括査定サイトの反響・読むだけ)", () => {
  const BULK = { OR: [{ bulkAssessmentSite: { not: null } }, { introductionRoute: "bulk_assessment", bulkAssessmentSite: null }] };
  it("一括査定サイトの物件(サイト不明も含む)・アーカイブは除く・新しい順に50件・所在は丸めて返す", async () => {
    h.state.properties = [
      { id: "p1", bulkAssessmentSite: "home4u", createdAt: new Date("2026-12-20T00:00:00.000Z"), address: "東京都世田谷区経堂一丁目2番3号", propertyType: "house" },
      { id: "p2", bulkAssessmentSite: "zzz", createdAt: new Date("2026-12-19T00:00:00.000Z"), address: null, propertyType: null },
      { id: "p3", bulkAssessmentSite: null, createdAt: new Date("2026-12-18T00:00:00.000Z"), address: null, propertyType: null },
    ];
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.limit).toBe(50);
    expect(body.leads[0]).toMatchObject({ propertyId: "p1", siteLabel: "HOME4U", createdAt: "2026-12-20T00:00:00.000Z" });
    expect(body.leads[0].location).not.toContain("2番3号");
    expect(body.leads[1]).toMatchObject({ propertyId: "p2", siteLabel: "その他", location: null });
    // 導入ルートが一括査定でサイトが空(@codex #895 P2)。
    expect(body.leads[2]).toMatchObject({ propertyId: "p3", siteLabel: "一括査定（サイト不明）" });
    const args = (h.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown>; take: number; select: Record<string, unknown> }])[0];
    expect(args.where).toEqual({ isArchived: false, AND: [BULK] });
    expect(args.take).toBe(50);
    // 所有者・備考など個人情報になり得るものは読まない。
    expect(Object.keys(args.select).sort()).toEqual(["address", "bulkAssessmentSite", "createdAt", "id", "propertyType"]);
  });

  it("現地担当は自分が作った・担当の物件だけ", async () => {
    h.state.session = { id: "u2", role: "field_staff" };
    await GET();
    const args = (h.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0];
    expect(args.where).toEqual({ isArchived: false, AND: [BULK, { OR: [{ createdBy: "u2" }, { assignedTo: "u2" }] }] });
  });

  it("ログインなしは 401", async () => {
    h.state.session = null;
    expect((await GET()).status).toBe(401);
  });
});

describe("画面", () => {
  it("申込の一覧: 電話の申込の札・絞り込みの選択肢・登録の欄・要確認の行は外から届く申込だけ", () => {
    const s = code("src/components/sale-dm/inquiry-list.tsx");
    expect(s).toContain('data-inquiry-source="phone"');
    expect(s).toContain('<option value="phone">{PHONE_SOURCE_LABEL}</option>');
    expect(s).toContain("<InquiryPhoneForm onCreated={load} />");
    expect(s).toContain('{mode === "all" && isSpamReviewSource(i.source) && i.review ? (');
  });
  it("査定の申込の画面: 一括査定サイトの反響を下に並べる", () => {
    expect(code("src/app/(dashboard)/properties/sale-dm/inquiries/page.tsx")).toContain("<BulkAssessmentLeads />");
  });
});
