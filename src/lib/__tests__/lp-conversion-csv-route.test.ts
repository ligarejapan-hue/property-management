import { vi, describe, it, expect, beforeEach } from "vitest";

// Google 広告のオフラインコンバージョン用 CSV の出力(2026-12-20 発注者)。
// 権限の判定は本物の route-guard(requireSaleDmAccess=今ある売却DMの CSV 出力と同じ)を通す。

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
    canRead: true,
    display: "full",
    rows: [] as Array<Record<string, unknown>>,
  };
  return { MockApiError, state, findMany: vi.fn(async () => state.rows) };
});

vi.mock("@/lib/api-helpers", () => ({
  ApiError: h.MockApiError,
  getApiSession: vi.fn(async () => {
    if (!h.state.session) throw new h.MockApiError(401, "ログインが必要です", "UNAUTHORIZED");
    return h.state.session;
  }),
  getUserPermissions: vi.fn(async () => []),
  getOwnerDisplayConfig: vi.fn(async () => ({ name: h.state.display, zip: h.state.display, address: h.state.display, phone: "full", email: "full" })),
  handleApiError: (e: unknown) => {
    const x = e as { status?: unknown; code?: unknown };
    if (typeof x?.status === "number") return Response.json({ error: { code: x.code } }, { status: x.status });
    return Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
  },
}));
vi.mock("@/lib/permissions", () => ({ hasPermission: () => h.state.canRead }));
vi.mock("@/lib/dm-export", () => ({ isPlainOwnerLevel: (l: string) => l === "full" }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ default: { dmInquiry: { findMany: h.findMany } } }));

import { GET } from "@/app/api/properties/sale-dm/inquiries/conversions-csv/route";
import { writeAuditLog } from "@/lib/audit";

const audit = writeAuditLog as unknown as ReturnType<typeof vi.fn>;
function call(q = "") {
  return GET(new Request(`http://localhost/api/properties/sale-dm/inquiries/conversions-csv${q}`) as never);
}
const PII = {
  name: "山田太郎", phone: "09012345678", email: "taro@example.com",
  propertyAddress: "世田谷区桜1-2-3", message: "要望の本文", handleNote: "対応メモ",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.state.session = { id: "u1", role: "admin" };
  h.state.canRead = true;
  h.state.display = "full";
  // findMany の戻りに(仮に)個人情報が混ざっても CSV に出ないことを確かめるため、わざと載せる。
  h.state.rows = [{
    ...PII,
    gclid: "Cj0KCQiAtest_123", gbraid: "GBRAIDxyz", wbraid: null,
    appraisedAt: new Date("2026-12-02T03:04:05.000Z"), mediationAt: null, closedAt: new Date("2026-12-15T00:00:00.000Z"),
    draft: null,
  }];
});

describe("GET .../inquiries/conversions-csv", () => {
  it("Google のテンプレートの形(TimeZone 行+3列)・段階ごとに1行・日本時間・UTF-8 の CSV で返す", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="google-ads-conversions-\d{8}\.csv"$/);
    const text = await res.text();
    expect(text).toBe(
      "Parameters:TimeZone=Asia/Tokyo\r\n" +
      "Google Click ID,Conversion Name,Conversion Time\r\n" +
      "Cj0KCQiAtest_123,査定実施,2026-12-02 12:04:05\r\n" +
      "Cj0KCQiAtest_123,成約,2026-12-15 09:00:00\r\n",
    );
  });
  it("個人情報(氏名・電話・メール・住所・要望・メモ)と gbraid は出さない。読み出しにも個人情報の列を入れない", async () => {
    const text = await (await call()).text();
    for (const v of [...Object.values(PII), "GBRAIDxyz"]) expect(text).not.toContain(v);
    const arg = (h.findMany.mock.calls[0] as unknown[])[0] as { select: Record<string, unknown>; where: Record<string, unknown> };
    for (const k of ["name", "phone", "email", "propertyAddress", "message", "handleNote", "contactTime", "contactPref"]) {
      expect(arg.select).not.toHaveProperty(k);
    }
    // 広告から来た反響(広告用の公開ページ・HP の査定フォーム・2026-12-23)。要確認は除く。
    expect(arg.where).toMatchObject({ source: { in: ["public", "hp", "phone"] }, spamSuspect: false, gclid: { not: null } });
  });
  it("監査は件数・条件・実行者だけ", async () => {
    await call("?from=2026-12-01&to=2026-12-31");
    expect(audit).toHaveBeenCalledWith({
      userId: "u1", action: "sale_dm_conversion_csv_export", targetTable: "dm_inquiries",
      detail: { count: 2, inquiryCount: 1, from: "2026-12-01", to: "2026-12-31", format: "google_ads_click" },
    });
    expect(JSON.stringify(audit.mock.calls[0][0])).not.toContain("Cj0KCQiAtest_123");
  });
  it("期間で絞る(段階の日時・日本時間の日付)", async () => {
    const text = await (await call("?from=2026-12-10")).text();
    expect(text).not.toContain("査定実施");
    expect(text).toContain("成約,2026-12-15 09:00:00");
  });
  it("期間の形が違う・始めが終わりより後は 400", async () => {
    expect((await call("?from=2026/12/01")).status).toBe(400);
    expect((await call("?from=2026-12-31&to=2026-12-01")).status).toBe(400);
    expect((await call("?to=2026-02-30")).status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
  });
  it("ログインなし=401・売却DMを使えない=403・所有者情報の表示が足りない=403(CSV も監査も出さない)", async () => {
    h.state.session = null;
    expect((await call()).status).toBe(401);
    h.state.session = { id: "u2", role: "office_staff" };
    h.state.canRead = false;
    expect((await call()).status).toBe(403);
    h.state.canRead = true;
    h.state.display = "masked";
    expect((await call()).status).toBe(403);
    expect(h.findMany).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });
  it("現地担当: 物件の無い公開ページの申込は担当範囲の外=見出しだけの CSV", async () => {
    h.state.session = { id: "f1", role: "field_staff" };
    const text = await (await call()).text();
    expect(text).toBe("Parameters:TimeZone=Asia/Tokyo\r\nGoogle Click ID,Conversion Name,Conversion Time\r\n");
    expect(audit.mock.calls[0][0].detail.count).toBe(0);
  });
});
