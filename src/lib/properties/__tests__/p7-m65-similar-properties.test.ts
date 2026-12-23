import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// 画面の動きの改善 M65(2026-12-24): 物件の新規登録で、似た物件がすでにあれば知らせる。

vi.mock("next/server", () => ({ NextRequest: class extends Request {} }));

const h = vi.hoisted(() => {
  const state = {
    session: { id: "u1", role: "admin" } as { id: string; role: string } | null,
    canRead: true,
    rows: [] as Array<Record<string, unknown>>,
  };
  class MockApiError extends Error {
    status: number;
    constructor(s: number, m: string) {
      super(m);
      this.status = s;
    }
  }
  return { state, MockApiError, findMany: vi.fn(async () => state.rows) };
});

vi.mock("@/lib/api-helpers", () => ({
  getApiSession: vi.fn(async () => {
    if (!h.state.session) throw new h.MockApiError(401, "ログインが必要です");
    return h.state.session;
  }),
  getUserPermissions: vi.fn(async () => []),
  apiResponse: (b: unknown) => Response.json(b),
  handleApiError: (e: unknown) => {
    const x = e as { status?: number };
    return Response.json({ error: "x" }, { status: typeof x?.status === "number" ? x.status : 500 });
  },
}));
vi.mock("@/lib/permissions", () => ({
  hasPermission: (_p: unknown, res: string, act: string) => (res === "property" && act === "read" ? h.state.canRead : false),
}));
vi.mock("@/lib/prisma", () => ({ default: { property: { findMany: h.findMany } } }));

import { POST } from "@/app/api/properties/similar/route";
import { pickSimilarProperties, similarAddressKey, isSimilarSearchable } from "@/lib/properties/similar-properties";

const code = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/properties/similar", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as never,
  );
}

const row = (id: string, address: string, extra: Record<string, unknown> = {}) => ({
  id,
  address,
  lotNumber: null,
  buildingName: null,
  roomNo: null,
  ...extra,
});

beforeEach(() => {
  h.state.session = { id: "u1", role: "admin" };
  h.state.canRead = true;
  h.state.rows = [];
  h.findMany.mockClear();
});

describe("似ているかの判定(純関数)", () => {
  it("表記ゆれを吸収する: 全角半角・丁目と「-」・番地・号・都道府県の有無・郵便番号・外N", () => {
    const k = similarAddressKey("東京都世田谷区経堂1-2-3");
    expect(similarAddressKey("世田谷区経堂１丁目２番３号")).toBe(k);
    expect(similarAddressKey("〒156-0052 東京都世田谷区経堂一丁目2番地3")).toBe(k);
    expect(similarAddressKey("東京都世田谷区経堂1-2-3 外2")).toBe(k);
    expect(similarAddressKey("東京都世田谷区経堂1-2-4")).not.toBe(k);
  });

  it("6文字未満では探さない", () => {
    expect(isSimilarSearchable("世田谷区経")).toBe(false);
    expect(isSimilarSearchable("世田谷区経堂")).toBe(true);
    expect(pickSimilarProperties({ address: "経堂1-2" }, [row("p1", "経堂1-2")])).toEqual([]);
  });

  it("地番: 両方にあって違えば別・片方が空なら住所だけで似ている", () => {
    const c = [
      row("a", "世田谷区経堂1-2-3", { lotNumber: "100番1" }),
      row("b", "世田谷区経堂1-2-3", { lotNumber: "200-1" }),
      row("c", "世田谷区経堂1-2-3"),
    ];
    expect(pickSimilarProperties({ address: "世田谷区経堂1-2-3", lotNumber: "100-1" }, c).map((x) => x.id)).toEqual(["a", "c"]);
    expect(pickSimilarProperties({ address: "世田谷区経堂1-2-3" }, c).map((x) => x.id)).toEqual(["a", "b", "c"]);
  });

  it("部屋番号を打ったら同じ部屋番号だけ(「号室」の有無は見ない)", () => {
    const c = [
      row("a", "世田谷区経堂1-2-3", { roomNo: "305号室" }),
      row("b", "世田谷区経堂1-2-3", { roomNo: "306" }),
      row("c", "世田谷区経堂1-2-3"),
    ];
    expect(pickSimilarProperties({ address: "世田谷区経堂1-2-3", roomNo: "３０５" }, c).map((x) => x.id)).toEqual(["a"]);
  });

  it("最大3件・候補の並び順のまま", () => {
    const c = ["a", "b", "c", "d"].map((id) => row(id, "世田谷区経堂1-2-3"));
    expect(pickSimilarProperties({ address: "世田谷区経堂1-2-3" }, c).map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
});

describe("POST /api/properties/similar", () => {
  it("似た物件の住所・地番・建物名・部屋番号だけを返す", async () => {
    h.state.rows = [row("p1", "東京都世田谷区経堂一丁目2番3号", { buildingName: "〇〇マンション", roomNo: "305" }), row("p2", "東京都世田谷区経堂1-9-9")];
    const res = await post({ address: "世田谷区経堂1-2-3" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [{ id: "p1", address: "東京都世田谷区経堂一丁目2番3号", lotNumber: null, buildingName: "〇〇マンション", roomNo: "305" }],
    });
    const args = (h.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown>; select: Record<string, unknown>; take: number }])[0];
    // アーカイブは出さない・先頭の漢字の部分で広めに取る・所有者は読まない。
    expect(args.where).toEqual({ isArchived: false, address: { contains: "世田谷区経堂" }, AND: [] });
    expect(Object.keys(args.select).sort()).toEqual(["address", "buildingName", "id", "lotNumber", "roomNo"]);
    expect(args.take).toBe(300);
  });

  it("現地担当は自分が作った・担当の物件の中だけで探す(候補を取る時点で絞る)", async () => {
    h.state.session = { id: "u2", role: "field_staff" };
    await post({ address: "世田谷区経堂1-2-3" });
    const args = (h.findMany.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0];
    expect(args.where.AND).toEqual([{ OR: [{ createdBy: "u2" }, { assignedTo: "u2" }] }]);
  });

  it("物件を見る権限が無い人・6文字未満は DB を見ずに空を返す", async () => {
    h.state.canRead = false;
    expect(await (await post({ address: "世田谷区経堂1-2-3" })).json()).toEqual({ data: [] });
    h.state.canRead = true;
    expect(await (await post({ address: "経堂1-2" })).json()).toEqual({ data: [] });
    expect(await (await post({ address: 123 })).json()).toEqual({ data: [] });
    expect(h.findMany).not.toHaveBeenCalled();
  });

  it("ログインなしは 401", async () => {
    h.state.session = null;
    expect((await post({ address: "世田谷区経堂1-2-3" })).status).toBe(401);
  });

  it("操作の記録(AuditLog)は残さない・所有者は探さない", () => {
    const s = code("src/app/api/properties/similar/route.ts");
    expect(s).not.toContain("writeAuditLog");
    expect(s).not.toMatch(/propertyOwners|owner:/);
  });
});

describe("画面", () => {
  it("新規登録の小窓に知らせを置く(区分のときだけ部屋番号を渡す)", () => {
    const s = code("src/components/properties/new-property-modal.tsx");
    expect(s).toContain("<SimilarPropertiesNotice");
    expect(s).toContain('roomNo={propertyType === "apartment_unit" ? roomNo : null}');
  });
  it("知らせ: 0.5秒待つ・古い問い合わせを打ち切る・別のタブで開く・登録を止めない", () => {
    const s = code("src/components/properties/similar-properties-notice.tsx");
    expect(s).toContain("SIMILAR_PROPERTY_DEBOUNCE_MS = 500");
    expect(s).toContain("ctrl.abort()");
    expect(s).toContain('target="_blank"');
    expect(s).toContain("このまま登録もできます");
  });
});
