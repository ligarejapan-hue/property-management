import { vi, describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 査定の申込の「どの広告から来たか」(2026-12-24 発注者承認)。
// 決め方・既存の行を埋める SQL との一致・絞り込み・手で直す窓口(本物の route-guard を通す)。

vi.mock("next/server", () => {
  class MockNextRequest extends Request {}
  class MockNextResponse extends Response {
    static json = (b: unknown, init?: ResponseInit) => Response.json(b, init);
  }
  return { NextRequest: MockNextRequest, NextResponse: MockNextResponse };
});

type Row = {
  source: string;
  adChannel: string;
  adChannelManual: boolean;
  utmSource: string | null;
  gclid: string | null;
  gbraid: string | null;
  wbraid: string | null;
  yclid: string | null;
  oppref: string | null;
  draft: null | { property: { createdBy: string | null; assignedTo: string | null } };
};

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
    display: "full",
    row: null as null | Row,
  };
  const update = vi.fn(async () => ({}));
  return {
    MockApiError,
    state,
    update,
    queryRaw: vi.fn(async () => (state.row ? [{ id: "x" }] : [])),
    findUnique: vi.fn(async () => state.row),
  };
});

vi.mock("@/lib/api-helpers", () => ({
  ApiError: h.MockApiError,
  getApiSession: vi.fn(async () => {
    if (!h.state.session) throw new h.MockApiError(401, "ログインが必要です", "UNAUTHORIZED");
    return h.state.session;
  }),
  getUserPermissions: vi.fn(async () => []),
  getOwnerDisplayConfig: vi.fn(async () => ({ name: h.state.display, zip: h.state.display, address: h.state.display, phone: "full", email: "full" })),
  parseJsonBody: async (r: Request) => r.json(),
  handleApiError: (e: unknown) => {
    const x = e as { status?: unknown; code?: unknown; issues?: unknown };
    if (typeof x?.status === "number") return Response.json({ error: { code: x.code } }, { status: x.status });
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
  default: {
    $transaction: async (fn: (tx: unknown) => unknown) =>
      fn({ $queryRaw: h.queryRaw, dmInquiry: { findUnique: h.findUnique, update: h.update } }),
  },
}));

import { PATCH } from "@/app/api/properties/sale-dm/inquiries/[inquiryId]/ad-channel/route";
import { writeAuditLog } from "@/lib/audit";
import { AD_CHANNELS, adChannelOf } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import {
  EMPTY_INQUIRY_LIST_FILTER,
  inquiryListFilterQuery,
  inquiryListFilterWhere,
  parseInquiryListFilter,
} from "@/lib/sale-dm-letter/inquiry-list-filter";
import { sanitizeAuditDetail } from "@/lib/audit-log-detail-safety";

/** その記録の中身が、消毒しても伏せられずにそのまま残るか(=許可リストに載っている)。 */
const keptAsIs = (action: string, detail: Record<string, unknown>) => expect(sanitizeAuditDetail(action, detail)).toEqual(detail);

const audit = writeAuditLog as unknown as ReturnType<typeof vi.fn>;
const ID = "11111111-2222-4333-8444-555555555555";
const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

function call(body: unknown, id = ID) {
  const req = new Request(`http://localhost/api/properties/sale-dm/inquiries/${id}/ad-channel`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return PATCH(req as never, { params: Promise.resolve({ inquiryId: id }) });
}
function row(over: Partial<Row> = {}): Row {
  return {
    source: "public", adChannel: "unknown", adChannelManual: false, utmSource: null,
    gclid: null, gbraid: null, wbraid: null, yclid: null, oppref: null, draft: null, ...over,
  };
}

describe("adChannelOf(どの広告から来たかの決め方)", () => {
  it("クリックIDが先: Google(gclid / gbraid / wbraid)→ Yahoo!(yclid)→ ChatGPT(oppref)の順", () => {
    expect(adChannelOf({ gclid: "G1abc" })).toBe("google");
    expect(adChannelOf({ wbraid: "WB1" })).toBe("google");
    expect(adChannelOf({ yclid: "YSS.1" })).toBe("yahoo");
    expect(adChannelOf({ oppref: "op1" })).toBe("chatgpt");
    expect(adChannelOf({ yclid: "Y1", gbraid: "GB1", oppref: "O1" })).toBe("google");
    expect(adChannelOf({ yclid: "Y1", oppref: "O1", utmSource: "smartnews" })).toBe("yahoo");
  });
  it("クリックIDが無ければ utm_source の頭(大文字・前後の空白は無視)", () => {
    expect(adChannelOf({ utmSource: " Google " })).toBe("google");
    expect(adChannelOf({ utmSource: "google_ads" })).toBe("google");
    expect(adChannelOf({ utmSource: "yahoo_ss" })).toBe("yahoo");
    expect(adChannelOf({ utmSource: "SmartNews" })).toBe("smartnews");
    expect(adChannelOf({ utmSource: "chatgpt.com" })).toBe("chatgpt");
    expect(adChannelOf({ utmSource: "openai" })).toBe("chatgpt");
  });
  it("規則外のクリックID(電話番号など)は使わず utm_source に回る・どちらも無ければ不明", () => {
    expect(adChannelOf({ gclid: "090-1234-5678", utmSource: "yahoo" })).toBe("yahoo");
    expect(adChannelOf({ utmSource: "test" })).toBe("unknown");
    expect(adChannelOf({ utmSource: "" })).toBe("unknown");
    expect(adChannelOf({})).toBe("unknown");
  });
});

describe("既存の行を埋める migration は、アプリと同じ決め方", () => {
  const sql = code("prisma/migrations/20261224000000_dm_inquiry_ad_channel/migration.sql");
  it("決まった5つの値の CHECK・既定 unknown・手で直した印は既定 false", () => {
    expect(sql).toContain(`CHECK ("ad_channel" IN ('google', 'yahoo', 'smartnews', 'chatgpt', 'unknown'))`);
    expect(sql).toContain(`ADD COLUMN "ad_channel" TEXT NOT NULL DEFAULT 'unknown'`);
    expect(sql).toContain(`ADD COLUMN "ad_channel_manual" BOOLEAN NOT NULL DEFAULT false`);
    expect([...AD_CHANNELS]).toEqual(["google", "yahoo", "smartnews", "chatgpt", "unknown"]);
  });
  it("順番: Google のクリックID → yclid → oppref → utm_source の頭(google / yahoo / smartnews / chatgpt・openai)", () => {
    const order = [`"gclid"`, `"yclid", '')), '') IS NOT NULL THEN 'yahoo'`, `"oppref", '')), '') IS NOT NULL THEN 'chatgpt'`,
      `LIKE 'google%' THEN 'google'`, `LIKE 'yahoo%' THEN 'yahoo'`, `LIKE 'smartnews%' THEN 'smartnews'`, `LIKE 'openai%' THEN 'chatgpt'`, `ELSE 'unknown'`];
    let at = -1;
    for (const part of order) {
      const i = sql.indexOf(part);
      expect(i, part).toBeGreaterThan(at);
      at = i;
    }
  });
  it("広告から来た申込だけを埋める・個人情報の列は読まない", () => {
    expect(sql).toContain(`WHERE "source" IN ('public', 'hp');`);
    for (const col of [`"name"`, `"phone"`, `"email"`, `"message"`, `"property_address"`]) expect(sql).not.toContain(col);
  });
  it("schema にも同じ列がある", () => {
    const schema = code("prisma/schema.prisma");
    expect(schema).toContain(`adChannel         String    @default("unknown") @map("ad_channel")`);
    expect(schema).toContain(`adChannelManual   Boolean   @default(false) @map("ad_channel_manual")`);
  });
});

describe("受け付けたときに決めて保存する", () => {
  it("広告ページ・HP の両方で adChannelOf を使う(手紙の QR は既定の unknown のまま)", () => {
    expect(code("src/lib/sale-dm-letter/lp-public-record.ts")).toContain("adChannel: adChannelOf(ad),");
    expect(code("src/lib/hp-inquiry/record.ts")).toContain("adChannel: adChannelOf(v.ad),");
    expect(code("src/lib/sale-dm-letter/inquiry-record.ts")).not.toContain("adChannel");
  });
  it("受け付けの記録には決まった値だけ(許可リストにも載っている)", () => {
    expect(code("src/app/lp/[slug]/inquiry/route.ts")).toContain("adChannel: adChannelOf(ad) },");
    expect(code("src/app/lp/hp-inquiry/route.ts")).toContain("adChannel: adChannelOf(v.ad),");
    keptAsIs("lp_public_inquiry_submit", { slug: "a", at: "2026-12-24T00:00:00.000Z", recaptcha: "ok", adChannel: "google" });
    keptAsIs("hp_inquiry_submit", { result: "accepted", externalId: "674", suspect: false, adChannel: "unknown", at: "2026-12-24T00:00:00.000Z" });
  });
});

describe("一覧の絞り込み", () => {
  const get = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
  it("決まった値だけを受け、知らない値は絞らない", () => {
    expect(parseInquiryListFilter(get({ channel: "yahoo", origin: "hp" }))).toEqual({ channel: "yahoo", origin: "hp" });
    expect(parseInquiryListFilter(get({ channel: "bing", origin: "x' OR 1=1" }))).toEqual(EMPTY_INQUIRY_LIST_FILTER);
    expect(parseInquiryListFilter(get({}))).toEqual(EMPTY_INQUIRY_LIST_FILTER);
  });
  it("広告の種類で絞ったら広告から来た反響だけ(「不明」に手紙の QR を混ぜない)", () => {
    expect(inquiryListFilterWhere({ channel: "unknown", origin: null })).toEqual({ adChannel: "unknown", source: { in: ["public", "hp", "phone"] } });
    expect(inquiryListFilterWhere({ channel: "google", origin: "hp" })).toEqual({ adChannel: "google", source: "hp" });
    expect(inquiryListFilterWhere({ channel: null, origin: "dm" })).toEqual({ source: "dm" });
    // 手紙の QR と広告の種類を同時に選んだら0件(既定の unknown の DM を混ぜない・@codex #893 P2)。
    expect(inquiryListFilterWhere({ channel: "unknown", origin: "dm" })).toEqual({ adChannel: "unknown", source: { in: [] } });
    expect(inquiryListFilterWhere({ channel: "google", origin: "dm" })).toEqual({ adChannel: "google", source: { in: [] } });
    expect(inquiryListFilterWhere(EMPTY_INQUIRY_LIST_FILTER)).toEqual({});
  });
  it("窓口へ付ける query", () => {
    expect(inquiryListFilterQuery({ channel: "smartnews", origin: "public" })).toBe("channel=smartnews&origin=public");
    expect(inquiryListFilterQuery(EMPTY_INQUIRY_LIST_FILTER)).toBe("");
  });
  it("一覧の窓口: 絞り込みは一覧と件数の両方に効く・監査は決まった値だけ", () => {
    const s = code("src/app/api/properties/sale-dm/inquiries/route.ts");
    expect(s).toContain("...inquiryListFilterWhere(listFilter),");
    expect(s).toContain('prisma.dmInquiry.groupBy({ by: ["handleStatus"], where: scopeWhere,');
    expect(s).toContain("filterChannel: listFilter.channel, filterOrigin: listFilter.origin");
    keptAsIs("sale_dm_inquiry_view", { count: 3, viewedAt: "2026-12-24T00:00:00.000Z", filterChannel: "yahoo", filterOrigin: "hp" });
  });
});

describe("PATCH /api/properties/sale-dm/inquiries/[id]/ad-channel(手で直す)", () => {
  beforeEach(() => {
    h.state.session = { id: "u1", role: "admin" };
    h.state.canWrite = true;
    h.state.display = "full";
    h.state.row = row({ utmSource: "smartnews" });
    h.update.mockClear();
    audit.mockClear();
  });

  it("直した値を入れ、手で直した印を付ける・監査は前と後と印だけ", async () => {
    const res = await call({ channel: "google" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ inquiry: { id: ID, adChannel: { channel: "google", manual: true } } });
    expect(h.update).toHaveBeenCalledWith({ where: { id: ID }, data: { adChannel: "google", adChannelManual: true } });
    const detail = audit.mock.calls[0][0].detail;
    expect(detail).toEqual({ before: "unknown", after: "google", manual: true, changed: true });
    keptAsIs("sale_dm_inquiry_ad_channel_update", detail);
  });

  it("「自動に戻す」(null): 手で直した印を外し、保存済みの印から決め直す", async () => {
    h.state.row = row({ adChannel: "google", adChannelManual: true, utmSource: "smartnews" });
    const res = await call({ channel: null });
    expect(await res.json()).toEqual({ inquiry: { id: ID, adChannel: { channel: "smartnews", manual: false } } });
    expect(h.update).toHaveBeenCalledWith({ where: { id: ID }, data: { adChannel: "smartnews", adChannelManual: false } });
  });

  it("同じ値なら書かない(changed=false)", async () => {
    h.state.row = row({ adChannel: "yahoo", adChannelManual: true });
    await call({ channel: "yahoo" });
    expect(h.update).not.toHaveBeenCalled();
    expect(audit.mock.calls[0][0].detail.changed).toBe(false);
  });

  it("手紙の QR の申込は 409・無い申込と形の違う番号は 404・知らない値は 422", async () => {
    h.state.row = row({ source: "dm" });
    expect((await call({ channel: "google" })).status).toBe(409);
    h.state.row = null;
    expect((await call({ channel: "google" })).status).toBe(404);
    expect((await call({ channel: "google" }, "not-a-uuid")).status).toBe(404);
    h.state.row = row();
    expect((await call({ channel: "bing" })).status).toBe(422);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("ログインなし・書き込み権限なしは拒否(何も書かない)", async () => {
    h.state.session = null;
    expect((await call({ channel: "google" })).status).toBe(401);
    h.state.session = { id: "u1", role: "admin" };
    h.state.canWrite = false;
    expect((await call({ channel: "google" })).status).toBe(403);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("現地担当には広告から来た申込は見えない(404)", async () => {
    h.state.session = { id: "u2", role: "field_staff" };
    expect((await call({ channel: "google" })).status).toBe(404);
    expect(h.update).not.toHaveBeenCalled();
  });

  it("行をロックしてから読み直して書く", () => {
    const s = code("src/app/api/properties/sale-dm/inquiries/[inquiryId]/ad-channel/route.ts");
    expect(s.indexOf("FOR UPDATE")).toBeGreaterThan(0);
    expect(s.indexOf("FOR UPDATE")).toBeLessThan(s.indexOf("tx.dmInquiry.update"));
  });
});

describe("画面", () => {
  it("一覧: 広告から来た申込にだけ「どこから来たか」の行・絞り込みの欄・読み込みに絞り込みを渡す", () => {
    const s = code("src/components/sale-dm/inquiry-list.tsx");
    expect(s).toContain('{mode === "all" && isAdIntakeSource(i.source) && i.adChannel ? (');
    expect(s).toContain("getAllSaleDmInquiries(null, filter)");
    expect(s).toContain("getAllSaleDmInquiries(nextCursor, filter)");
    expect(s).toContain("data-inquiry-filter");
  });
});
