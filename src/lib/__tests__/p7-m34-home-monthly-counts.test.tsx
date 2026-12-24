import { vi, describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";

// 画面の動きの改善 P7(M34・M59): ホームの月ごとの件数の札(業者からの反響・売主からの査定の申込)。

vi.mock("next/server", () => {
  class MockNextResponse extends Response {
    static json = (b: unknown, init?: ResponseInit) => Response.json(b, init);
  }
  return { NextResponse: MockNextResponse };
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
  return {
    MockApiError,
    state: { agentOk: true, dmOk: true, role: "admin" },
    agentCount: vi.fn(async () => 2),
    dmCount: vi.fn(async () => 3),
  };
});

vi.mock("@/lib/api-helpers", () => ({
  handleApiError: (e: unknown) => {
    const x = e as { status?: unknown; code?: unknown; message?: string };
    if (typeof x?.status === "number") return Response.json({ error: { code: x.code } }, { status: x.status });
    return Response.json({ error: { code: "INTERNAL_ERROR" } }, { status: 500 });
  },
}));
vi.mock("@/lib/agent-inquiry/guard", () => ({
  requireAgentInquiry: vi.fn(async () => {
    if (!h.state.agentOk) throw new h.MockApiError(403, "反響の受付の権限がありません", "FORBIDDEN");
    return { session: { id: "u1", role: h.state.role }, perms: [] };
  }),
}));
vi.mock("@/lib/sale-dm-letter/route-guard", () => ({
  requireSaleDmAccess: vi.fn(async () => {
    if (!h.state.dmOk) throw new h.MockApiError(403, "権限がありません", "FORBIDDEN");
    return { session: { id: "u1", role: h.state.role }, ownerDisplayConfig: {} };
  }),
}));
vi.mock("@/lib/prisma", () => ({
  default: { agentInquiry: { count: h.agentCount }, dmInquiry: { count: h.dmCount } },
}));

import { GET as agentGET } from "@/app/api/agent-inquiries/monthly-counts/route";
import { GET as dmGET } from "@/app/api/properties/sale-dm/inquiries/monthly-counts/route";
import {
  HOME_MONTHLY_MONTHS,
  jstMonthBuckets,
  monthLabel,
  parseMonthlyCounts,
  summarizeMonthly,
} from "@/lib/home/monthly-counts";
import { HomeMonthlyCountsView, barHeightPct, monthlyDeltaText } from "@/components/home/home-monthly-counts";

const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const six = (counts: number[]) => counts.map((count, i) => ({ month: `2026-${String(7 + i).padStart(2, "0")}`, count }));

beforeEach(() => {
  h.state.agentOk = true;
  h.state.dmOk = true;
  h.state.role = "admin";
  h.agentCount.mockClear();
  h.dmCount.mockClear();
});

describe("月の区切り(日本時間)", () => {
  it("日本時間の1日 0:00 で月が変わる(UTC ではまだ前の月の夜)", () => {
    const b = jstMonthBuckets(new Date("2026-11-30T15:30:00Z")); // JST 12/1 0:30
    expect(b).toHaveLength(HOME_MONTHLY_MONTHS);
    expect(b.at(-1)!.month).toBe("2026-12");
    expect(b.at(-1)!.from.toISOString()).toBe("2026-11-30T15:00:00.000Z");
    expect(b.at(-1)!.to.toISOString()).toBe("2026-12-31T15:00:00.000Z");
    expect(b[0].month).toBe("2026-07");
  });
  it("JST 11/30 23:59 はまだ11月", () => {
    expect(jstMonthBuckets(new Date("2026-11-30T14:59:00Z")).at(-1)!.month).toBe("2026-11");
  });
  it("年をまたいでも古い順に続く・すき間も重なりも無い", () => {
    const b = jstMonthBuckets(new Date("2027-02-10T03:00:00Z"));
    expect(b.map((x) => x.month)).toEqual(["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]);
    for (let i = 1; i < b.length; i++) expect(b[i].from.getTime()).toBe(b[i - 1].to.getTime());
  });
  it("月の名前", () => {
    expect(monthLabel("2026-07")).toBe("7月");
    expect(monthLabel("2026-12")).toBe("12月");
  });
});

describe("今月と先月の比べ", () => {
  it("増えた・減った・同じ", () => {
    expect(summarizeMonthly(six([1, 2, 3, 4, 5, 8]))).toMatchObject({ current: 8, previous: 5, delta: 3, direction: "up", max: 8 });
    expect(summarizeMonthly(six([0, 0, 0, 0, 5, 2])).direction).toBe("down");
    expect(summarizeMonthly(six([0, 0, 0, 0, 0, 0]))).toMatchObject({ delta: 0, direction: "same", max: 0 });
  });
  it("矢印と読み上げの文", () => {
    expect(monthlyDeltaText(3)).toEqual({ arrow: "↑", text: "3件", spoken: "先月より3件多い" });
    expect(monthlyDeltaText(-2)).toEqual({ arrow: "↓", text: "2件", spoken: "先月より2件少ない" });
    expect(monthlyDeltaText(0).spoken).toBe("先月と同じ");
  });
  it("棒の高さ: いちばん多い月が100・少なくても見える・0件は0", () => {
    expect(barHeightPct(10, 10)).toBe(100);
    expect(barHeightPct(1, 100)).toBe(6);
    expect(barHeightPct(0, 10)).toBe(0);
    expect(barHeightPct(0, 0)).toBe(0);
  });
  it("壊れた返事は札を出さない(null)", () => {
    expect(parseMonthlyCounts(null)).toBeNull();
    expect(parseMonthlyCounts({ months: [] })).toBeNull();
    expect(parseMonthlyCounts({ months: [{ month: "2026-12", count: -1 }] })).toBeNull();
    expect(parseMonthlyCounts({ months: [{ month: "2026-12", count: "3" }] })).toBeNull();
    expect(parseMonthlyCounts({ months: [{ month: "2026-12", count: 3 }] })).toEqual([{ month: "2026-12", count: 3 }]);
  });
});

describe("業者からの反響の窓口", () => {
  it("権限が無ければ 403・数えない", async () => {
    h.state.agentOk = false;
    const res = await agentGET();
    expect(res.status).toBe(403);
    expect(h.agentCount).not.toHaveBeenCalled();
  });
  it("6か月分を届いた日で数え、件数だけを返す", async () => {
    const res = await agentGET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as { months: { month: string; count: number }[] };
    expect(body.months).toHaveLength(HOME_MONTHLY_MONTHS);
    expect(Object.keys(body)).toEqual(["months"]);
    for (const m of body.months) expect(Object.keys(m).sort()).toEqual(["count", "month"]);
    expect(h.agentCount).toHaveBeenCalledTimes(HOME_MONTHLY_MONTHS);
    const where = (h.agentCount.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(Object.keys(where)).toEqual(["receivedAt"]);
  });
});

describe("売主からの査定の申込の窓口", () => {
  it("一覧を見られない人は 403・数えない", async () => {
    h.state.dmOk = false;
    const res = await dmGET();
    expect(res.status).toBe(403);
    expect(h.dmCount).not.toHaveBeenCalled();
  });
  it("迷惑の疑いを除き、申込の日で数える(管理者は全部)", async () => {
    const res = await dmGET();
    expect(res.status).toBe(200);
    const where = (h.dmCount.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where.spamSuspect).toBe(false);
    expect(where.submittedAt).toBeDefined();
    expect(where.draft).toBeUndefined();
  });
  it("現地担当は一覧と同じく、自分が作った物件か担当の物件の分だけ", async () => {
    h.state.role = "field_staff";
    await dmGET();
    for (const call of h.dmCount.mock.calls as unknown as [{ where: Record<string, unknown> }][]) {
      expect(call[0].where.draft).toEqual({ property: { OR: [{ createdBy: "u1" }, { assignedTo: "u1" }] } });
    }
  });
  it("一覧の窓口と同じ守り・同じ現地担当の絞り込みを使う(書き方がずれていない)", () => {
    const list = code("src/app/api/properties/sale-dm/inquiries/route.ts");
    const monthly = code("src/app/api/properties/sale-dm/inquiries/monthly-counts/route.ts");
    const scope = '{ draft: { property: { OR: [{ createdBy: session.id }, { assignedTo: session.id }] } } }';
    expect(list).toContain(scope);
    expect(monthly).toContain(scope);
    expect(monthly).toContain("await requireSaleDmAccess()");
    expect(monthly).not.toMatch(/writeAuditLog|name:|phone:|email:/);
  });
});

describe("ホームの札(見た目)", () => {
  it("どちらも読めなければ何も出さない", () => {
    expect(renderToStaticMarkup(<HomeMonthlyCountsView data={{ agent: null, dm: null }} />)).toBe("");
  });
  it("読めた札だけを出す・今月の件数と増え減り・読み上げ用の表", () => {
    const html = renderToStaticMarkup(<HomeMonthlyCountsView data={{ agent: six([1, 0, 2, 3, 4, 6]), dm: null }} />);
    expect(html).toContain("業者からの反響");
    expect(html).not.toContain("売主からの査定の申込");
    expect(html).toContain("先月より2件多い");
    expect(html).toContain("<caption>業者からの反響の月ごとの件数</caption>");
    expect(html.match(/data-pm-bar/g)).toHaveLength(6);
    expect(html).toContain("--pm-i:5");
  });
  it("両方読めたら2枚並べる", () => {
    const html = renderToStaticMarkup(<HomeMonthlyCountsView data={{ agent: six([0, 0, 0, 0, 0, 1]), dm: six([3, 3, 3, 3, 3, 1]) }} />);
    expect(html).toContain("sm:grid-cols-2");
    expect(html).toContain("先月より2件少ない");
  });
  it("棒は下から順に伸びる・視差効果を減らす人には動かさない", () => {
    const css = code("src/app/globals.css");
    const block = /@media \(prefers-reduced-motion: no-preference\) \{\n  \.pm-bar \{\n    animation: pm-bar-grow var\(--pm-dur-grow\) var\(--ease-out-soft\) both;\n    animation-delay: calc\(var\(--pm-stagger\) \* var\(--pm-i, 0\)\);/;
    expect(css).toMatch(block);
    expect(css).toMatch(/\.pm-bar \{\n  transform-origin: bottom;\n\}/);
  });
  it("ホームに組み込まれている", () => {
    expect(code("src/components/home/HomeContent.tsx")).toContain("<HomeMonthlyCounts />");
  });
});
