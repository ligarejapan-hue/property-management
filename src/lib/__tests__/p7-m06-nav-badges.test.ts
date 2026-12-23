import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 画面の動きの改善 M06(2026-12-24): ベル・サイドバーに件数の丸。件数の窓口に「確認待ちの提出書類」「名義の食い違い」を足す。

const { hadSecret } = vi.hoisted(() => {
  const had = process.env.NEXTAUTH_SECRET !== undefined;
  if (!had) process.env.NEXTAUTH_SECRET = "test-secret-for-m06";
  return { hadSecret: had };
});
afterAll(() => {
  if (!hadSecret) delete process.env.NEXTAUTH_SECRET;
});
vi.mock("next/server", async () => (await import("./agent-inquiry-route-mocks")).nextServerMock());
vi.mock("@/lib/api-helpers", async () => (await import("./agent-inquiry-route-mocks")).apiHelpersMock());
vi.mock("@/lib/sale-dm-letter/route-guard", () => ({ checkSaleDmAccessFor: vi.fn(async () => ({ ok: false })) }));
vi.mock("@/lib/prisma", () => ({
  default: {
    nextAction: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
    dmInquiry: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
    user: { findUnique: vi.fn(async () => ({ isActive: true, inquiryNotifyEnabled: false })) },
    registryFetchJob: { findMany: vi.fn(async () => []) },
    registryFetchJobItem: { findMany: vi.fn(async () => []) },
    driveConnection: { findUnique: vi.fn(async () => null) },
    dealScheduleItem: { findMany: vi.fn(async () => []) },
    dealDocRequest: { count: vi.fn(async () => 4) },
    registryOwnerCheck: { count: vi.fn(async () => 7) },
  },
}));

import prismaMock from "@/lib/prisma";
import { getApiSession, getUserPermissions } from "@/lib/api-helpers";
import { GET } from "../../app/api/notifications/summary/route";
import {
  formatNavBadgeCount,
  navBadgeCountsFrom,
  navBadgeFor,
  getNavBadgeCounts,
  setNavBadgeCounts,
  subscribeNavBadgeCounts,
} from "../notifications/nav-badge-store";
import { nextCountBump } from "../ui/count-bump";

type Fn = ReturnType<typeof vi.fn>;
const pm = prismaMock as never as { dealDocRequest: { count: Fn }; registryOwnerCheck: { count: Fn } };
const U = "11111111-1111-4111-8111-111111111111";
const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

const DEAL_READ = [{ resource: "deal", action: "read", granted: true }];
const OWNER_REVIEW_VIEW = [
  { resource: "property", action: "read", granted: true },
  { resource: "owner", action: "read", granted: true },
  { resource: "owner_name", action: "full", granted: true },
  { resource: "registry_pdf", action: "preview", granted: true },
];
const call = async () => {
  const res = await GET(new Request("http://x/api/notifications/summary") as never);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await res.json()) as Record<string, any>;
};

beforeEach(() => {
  vi.clearAllMocks();
  (getApiSession as Fn).mockResolvedValue({ id: U, role: "office_staff" });
  (getUserPermissions as Fn).mockResolvedValue([...DEAL_READ, ...OWNER_REVIEW_VIEW]);
  pm.dealDocRequest.count.mockResolvedValue(4);
  pm.registryOwnerCheck.count.mockResolvedValue(7);
});

describe("件数の窓口: 確認待ちの提出書類", () => {
  it("取引を見る権限があれば数を返す。止めたリンク・中止した取引の分は数えない", async () => {
    const b = await call();
    expect(b.dealDocReview).toEqual({ submitted: 4 });
    expect(pm.dealDocRequest.count).toHaveBeenCalledWith({
      where: { status: "submitted", link: { revokedAt: null, deal: { status: { not: "cancelled" } } } },
    });
  });
  it("取引を見る権限が無ければ null・数えない", async () => {
    (getUserPermissions as Fn).mockResolvedValue(OWNER_REVIEW_VIEW);
    const b = await call();
    expect(b.dealDocReview).toBeNull();
    expect(pm.dealDocRequest.count).not.toHaveBeenCalled();
  });
});

describe("件数の窓口: 名義の食い違い", () => {
  it("一覧と同じ条件で数える(食い違い・未判断・古くない・アーカイブしていない)", async () => {
    const b = await call();
    expect(b.ownerCheck).toEqual({ mismatch: 7 });
    expect(pm.registryOwnerCheck.count).toHaveBeenCalledWith({
      where: { result: "mismatch", decision: null, stale: false, property: { isArchived: false } },
    });
  });
  it("現地担当は見られる物件の分だけ", async () => {
    (getApiSession as Fn).mockResolvedValue({ id: U, role: "field_staff" });
    await call();
    expect(pm.registryOwnerCheck.count).toHaveBeenCalledWith({
      where: {
        result: "mismatch",
        decision: null,
        stale: false,
        property: { isArchived: false, AND: [{ OR: [{ createdBy: U }, { assignedTo: U }] }] },
      },
    });
  });
  it("名義の確認を見られない人(氏名が伏せ字・謄本を見られない)には null・数えない", async () => {
    (getUserPermissions as Fn).mockResolvedValue([
      ...DEAL_READ,
      ...OWNER_REVIEW_VIEW.filter((p) => p.resource !== "registry_pdf"),
    ]);
    expect((await call()).ownerCheck).toBeNull();
    (getUserPermissions as Fn).mockResolvedValue([
      ...DEAL_READ,
      ...OWNER_REVIEW_VIEW.filter((p) => p.resource !== "owner_name"),
      { resource: "owner_name", action: "masked", granted: true },
    ]);
    expect((await call()).ownerCheck).toBeNull();
    expect(pm.registryOwnerCheck.count).not.toHaveBeenCalled();
  });
});

describe("サイドバーの丸の数", () => {
  const c = navBadgeCountsFrom({ dealSchedule: { overdue: 2 }, dealDocReview: { submitted: 1 }, ownerCheck: { mismatch: 5 } });
  it("取引=段取りの期限切れ+確認待ちの書類(内訳つき)・謄本の名義の確認=食い違い・ほかは出さない", () => {
    expect(navBadgeFor("/deals", c)).toEqual({ count: 3, title: "段取りの期限切れ 2・確認待ちの書類 1" });
    expect(navBadgeFor("/properties/registry-owner-review", c)).toEqual({ count: 5, title: "まだ判断していない食い違い 5" });
    expect(navBadgeFor("/properties", c)).toBeNull();
    expect(navBadgeFor("/deals", null)).toBeNull();
  });
  it("0・権限が無くて返らない区分は丸を出さない", () => {
    const z = navBadgeCountsFrom({ dealSchedule: null, dealDocReview: undefined, ownerCheck: { mismatch: 0 } });
    expect(navBadgeFor("/deals", z)).toBeNull();
    expect(navBadgeFor("/properties/registry-owner-review", z)).toBeNull();
  });
  it("100以上は 99+", () => {
    expect(formatNavBadgeCount(99)).toBe("99");
    expect(formatNavBadgeCount(100)).toBe("99+");
  });
  it("同じ数なら知らせない・違えば知らせる・null で前の人の数を消す", () => {
    const fn = vi.fn();
    const off = subscribeNavBadgeCounts(fn);
    setNavBadgeCounts(c);
    setNavBadgeCounts({ ...c });
    expect(fn).toHaveBeenCalledTimes(1);
    setNavBadgeCounts({ ...c, ownerMismatch: 6 });
    expect(fn).toHaveBeenCalledTimes(2);
    setNavBadgeCounts(null);
    expect(getNavBadgeCounts()).toBeNull();
    off();
  });
});

describe("増えたときだけ弾む", () => {
  const s0 = { value: 2, ready: true, bump: 0 };
  it("増えたら1つ進める・減った/同じなら進めない", () => {
    expect(nextCountBump(s0, 3, true).bump).toBe(1);
    expect(nextCountBump(s0, 1, true).bump).toBe(0);
    expect(nextCountBump(s0, 2, true).bump).toBe(0);
  });
  it("画面を開いた直後(サーバーの値→端末の値)と、最初に数が届いたとき(null→数)は弾ませない", () => {
    expect(nextCountBump({ value: 0, ready: false, bump: 0 }, 5, true).bump).toBe(0);
    expect(nextCountBump({ value: null, ready: true, bump: 0 }, 5, true).bump).toBe(0);
  });
  it("動きは「動きを減らす」設定では止まる・ベルもサイドバーも増えた回だけ丸を作り直す", () => {
    const css = code("src/app/globals.css");
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{\n  \.pm-badge-pop \{/);
    expect(code("src/components/ui/notification-panel.tsx")).toContain("key={bump}");
    expect(code("src/components/layout/nav-count-badge.tsx")).toContain("key={bump}");
    expect(code("src/components/layout/sidebar.tsx")).toContain("<NavCountBadge href={item.href} mini={mini} />");
  });
  it("件数の取り込みでサイドバーの数を入れる・終わるときに消す", () => {
    const s = code("src/components/notifications/summary-poller.tsx");
    expect(s).toContain("setNavBadgeCounts(navBadgeCountsFrom(body))");
    expect(s).toContain("setNavBadgeCounts(null);");
  });
});
