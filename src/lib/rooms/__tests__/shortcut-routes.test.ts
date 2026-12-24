import { beforeEach, describe, expect, it, vi } from "vitest";

// iPhone のショートカットから間取り図を送る API(2026-12-25 発注者)。DB と置き場は作り物。
// PDF の読み取り(pdf-parse を別の糸で動かす)は、このファイルでは「本物が見本の PDF を読んだ結果」を返す作り物にする。
// ⚠本物の読み取りと作り物を同じテストのプロセスで動かすと、手元(Windows)でテストのプロセスごと落ちた(139)。
//   本物で見本の PDF を読む確かめは shortcut-sample-pdf.test.ts(同じ見本・同じ受け取りの部品)。

vi.mock("@/lib/api-helpers", () => ({
  ApiError: class extends Error {
    status: number;
    code: string;
    constructor(status: number, message: string, code = "ERROR") {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  getApiSession: vi.fn(async () => {
    throw Object.assign(new Error("cookie では入れない"), { status: 401 });
  }),
  getUserPermissions: vi.fn(),
  apiResponse: vi.fn((body: unknown, status = 200) => Response.json(body as object, { status })),
  handleApiError: vi.fn((e: { status?: number; message?: string; code?: string }) =>
    Response.json({ error: { message: e?.message, code: e?.code } }, { status: e?.status ?? 500 }),
  ),
}));
vi.mock("@/lib/permissions", () => ({
  hasPermission: (perms: { resource: string; action: string }[], r: string, a: string) =>
    perms.some((p) => p.resource === r && p.action === a),
}));
vi.mock("@/lib/property-access", () => ({ canAccessPropertyRecord: vi.fn(() => true) }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/property-record-guard", () => ({ lockPropertyRecordForWrite: vi.fn() }));
vi.mock("@/lib/mail/mail-config", () => ({ MAIL_CONFIG_ID: "singleton" }));
vi.mock("@/lib/rooms/pdf-read", () => ({ readFloorplanPdf: vi.fn() }));

/** テスト用のトークン(本物ではない)。これ以外は 401。 */
const GOOD = "pmt_test-token-value";
vi.mock("@/lib/api-token/server", async () => {
  const { ApiError } = await import("@/lib/api-helpers");
  return {
    resolveApiTokenSession: vi.fn(async (headers: Headers) => {
      if (headers.get("authorization") !== `Bearer ${GOOD}`) {
        throw new ApiError(401, "トークンが正しくないか、無効になっています", "UNAUTHORIZED");
      }
      return { id: "0b6f6c1e-0000-4000-8000-0000000000aa", email: "a@example.com", name: "甲", role: "office_staff" };
    }),
  };
});
const storage = vi.hoisted(() => ({ upload: vi.fn(), delete: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/storage", () => ({ getStorage: () => storage }));

const db = vi.hoisted(() => ({
  property: { findUnique: vi.fn(), findMany: vi.fn() },
  propertyRoom: { count: vi.fn(), aggregate: vi.fn(), create: vi.fn() },
  propertyRoomFile: { create: vi.fn(), aggregate: vi.fn() },
  mailConfig: { findUnique: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ default: db }));

import { getUserPermissions } from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { readFloorplanPdf } from "@/lib/rooms/pdf-read";
import * as floorplans from "@/app/api/shortcut/floorplans/route";
import * as properties from "@/app/api/shortcut/properties/route";
import { SHORTCUT_FLOORPLAN_MAX_BYTES } from "../shortcut";
import { buildSamplePdf } from "./sample-pdf";
import { SAMPLE_PDF_LINES, SAMPLE_PDF_READ } from "./shortcut-sample";

const P = "0b6f6c1e-0000-4000-8000-000000000001";
const READ = [{ resource: "property", action: "read" }];
const WRITE = [...READ, { resource: "property", action: "write" }];

/** 見本の PDF: 1ページ目に「22.95 m2」、2ページ目あり(PanoRoom と同じく面積が文字で入っている形)。 */
const SAMPLE = buildSamplePdf(SAMPLE_PDF_LINES);

function post(
  fields: { propertyId?: string; roomName?: string; file?: Blob | string },
  opts: { token?: string | null; length?: string } = {},
) {
  const form = new FormData();
  if (fields.propertyId !== undefined) form.set("propertyId", fields.propertyId);
  if (fields.roomName !== undefined) form.set("roomName", fields.roomName);
  if (fields.file !== undefined) {
    if (typeof fields.file === "string") form.set("file", fields.file);
    else form.set("file", fields.file, "plan.pdf");
  }
  const req = new Request("http://x/api/shortcut/floorplans", { method: "POST", body: form });
  const headers = new Headers(req.headers);
  const token = opts.token === undefined ? GOOD : opts.token;
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  headers.set("content-length", opts.length ?? "1000");
  return { headers, formData: () => req.formData() } as unknown as Parameters<typeof floorplans.POST>[0];
}

function getReq(token: string | null = GOOD, q?: string) {
  const headers = new Headers();
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  const nextUrl = new URL("http://x/api/shortcut/properties");
  if (q !== undefined) nextUrl.searchParams.set("q", q);
  return { headers, nextUrl } as unknown as Parameters<typeof properties.GET>[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUserPermissions).mockResolvedValue(WRITE as never);
  vi.mocked(canAccessPropertyRecord).mockReturnValue(true);
  db.property.findUnique.mockResolvedValue({ id: P, isArchived: false, createdBy: null, assignedTo: null });
  db.propertyRoom.count.mockResolvedValue(0);
  db.propertyRoom.aggregate.mockResolvedValue({ _max: { sortOrder: 2 } });
  db.propertyRoomFile.aggregate.mockResolvedValue({ _sum: { fileSize: 0 } });
  db.mailConfig.findUnique.mockResolvedValue({ appBaseUrl: "https://app.example.test/" });
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db));
  // 本物が見本の PDF を読んだ結果(shortcut-sample-pdf.test.ts で本物と一致を確かめている)
  vi.mocked(readFloorplanPdf).mockResolvedValue(SAMPLE_PDF_READ);
  storage.upload.mockImplementation(async (_b: Buffer, o: { key: string }) => ({ key: o.key }));
});

describe("POST /api/shortcut/floorplans(間取り図を送る)", () => {
  it("見本の PDF(22.95㎡・2ページ)→ 部屋ができて 22.95㎡・14.1帖・2ページ・物件の URL", async () => {
    const res = await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)], { type: "application/pdf" }) }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data).toMatchObject({
      propertyId: P,
      roomName: "LDK",
      areaSqm: "22.95",
      tatami: "14.1",
      pageCount: 2,
      url: `https://app.example.test/properties/${P}?tab=rooms`,
      message: "LDK 22.95㎡(14.1帖)を登録しました",
    });
    // 画面から入れたときと同じ形で残る(面積=PDF から・並びは最後)=ふつうの画面で編集できる
    expect(db.propertyRoom.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ id: body.data.roomId, propertyId: P, name: "LDK", areaSqm: "22.95", areaSource: "pdf", sortOrder: 3 }),
    });
    expect(db.propertyRoomFile.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ roomId: body.data.roomId, kind: "floorplan_pdf", pageCount: 2, areaCandidates: ["22.95"] }),
    });
    expect(storage.upload).toHaveBeenCalledTimes(1);
    expect(vi.mocked(writeAuditLog).mock.calls.map((c) => c[0].action)).toEqual(["room_create", "room_floorplan_upload"]);
    expect(res.headers.get("cache-control")).toBe("no-store");
  }, 30_000);

  it("同じ名前の部屋があっても、いつも新しい部屋を足す(上書きしない)", async () => {
    db.propertyRoom.count.mockResolvedValue(5);
    const a = await (await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }))).json();
    const b = await (await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }))).json();
    expect(a.data.roomId).not.toBe(b.data.roomId);
    expect(db.propertyRoom.create).toHaveBeenCalledTimes(2);
  }, 30_000);

  it("面積が読めない PDF でも部屋はできる(面積なし・案内の文)", async () => {
    vi.mocked(readFloorplanPdf).mockResolvedValue({ text: "PanoRoom", pageCount: 1 });
    const res = await floorplans.POST(post({ propertyId: P, roomName: "洋室1", file: new Blob([new Uint8Array(buildSamplePdf([["PanoRoom"]]))]) }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data).toMatchObject({ areaSqm: null, tatami: null, pageCount: 1 });
    expect(body.data.message).toContain("面積は読み取れませんでした");
    // 成功でも、一番上に同じ message と url がある
    expect(body.message).toBe(body.data.message);
    expect(body.url).toBe(body.data.url);
  }, 30_000);

  it("トークンが無い・違う → 401(本文を読まない・何も作らない)", async () => {
    for (const token of [null, "pmt_wrong"]) {
      const res = await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }, { token }));
      expect(res.status).toBe(401);
    }
    expect(storage.upload).not.toHaveBeenCalled();
    expect(db.propertyRoom.create).not.toHaveBeenCalled();
  });

  it("PDF でないファイル → 422(置き場にも置かない)", async () => {
    const res = await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(Buffer.from("not a pdf"))], { type: "image/png" }) }));
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toContain("PDF ではありません");
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("大きすぎる → 413(本文を読む前・申告の大きさで断る)", async () => {
    const res = await floorplans.POST(
      post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }, { length: String(SHORTCUT_FLOORPLAN_MAX_BYTES + 2 * 1024 * 1024) }),
    );
    expect(res.status).toBe(413);
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("大きすぎる → 422(申告は小さくても、中身が上限を超えたら断る)", async () => {
    const big = Buffer.concat([SAMPLE, Buffer.alloc(SHORTCUT_FLOORPLAN_MAX_BYTES)]);
    const res = await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(big)]) }));
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toContain("8MB");
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("物件の番号が空(探して見つからなかった行を選んだ)→ 422・何も置かない", async () => {
    const res = await floorplans.POST(post({ propertyId: "", roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error.message).toContain("物件が選ばれていません");
    // 失敗でも、一番上に message(理由)と url(空)がある=ショートカットはキー message だけ読めばよい
    expect(body.message).toBe(body.error.message);
    expect(body.url).toBe("");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("ファイルが無い・部屋名が無い → 422", async () => {
    expect((await floorplans.POST(post({ propertyId: P, roomName: "LDK" }))).status).toBe(422);
    expect((await floorplans.POST(post({ propertyId: P, roomName: "  ", file: new Blob([new Uint8Array(SAMPLE)]) }))).status).toBe(422);
    expect((await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: "文字だけ" }))).status).toBe(422);
  });

  it("編集の権限が無い・担当外・無い物件 → 作らない", async () => {
    vi.mocked(getUserPermissions).mockResolvedValue(READ as never);
    expect((await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }))).status).toBe(403);
    vi.mocked(getUserPermissions).mockResolvedValue(WRITE as never);
    vi.mocked(canAccessPropertyRecord).mockReturnValue(false);
    expect([403, 404]).toContain((await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }))).status);
    vi.mocked(canAccessPropertyRecord).mockReturnValue(true);
    db.property.findUnique.mockResolvedValue(null);
    expect((await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }))).status).toBe(404);
    expect((await floorplans.POST(post({ propertyId: "not-a-uuid", roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }))).status).toBe(404);
    expect(db.propertyRoom.create).not.toHaveBeenCalled();
  });

  it("部屋の数が上限なら、置いたファイルを消して 422", async () => {
    db.propertyRoom.count.mockResolvedValue(100);
    const res = await floorplans.POST(post({ propertyId: P, roomName: "LDK", file: new Blob([new Uint8Array(SAMPLE)]) }));
    expect(res.status).toBe(422);
    expect(storage.upload).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledTimes(1);
  }, 30_000);
});

describe("GET /api/shortcut/properties(物件の一覧)", () => {
  it("町名までの名前と、選ぶための辞書を返す(番地は出さない)", async () => {
    db.property.findMany.mockResolvedValue([
      { id: "p1", address: "東京都品川区西五反田一丁目2番3号", buildingName: "見本マンション", roomNo: "301" },
      { id: "p2", address: "東京都品川区西五反田一丁目2番3号", buildingName: "見本マンション", roomNo: "301" },
      { id: "p3", address: null, buildingName: null, roomNo: null },
    ]);
    const res = await properties.GET(getReq());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.map((d: { title: string }) => d.title)).toEqual([
      "東京都品川区西五反田一丁目 見本マンション 301",
      "東京都品川区西五反田一丁目 見本マンション 301",
      "住所なしの物件",
    ]);
    expect(JSON.stringify(body)).not.toContain("2番3号");
    expect(body.menu).toEqual({
      "東京都品川区西五反田一丁目 見本マンション 301": "p1",
      "東京都品川区西五反田一丁目 見本マンション 301 (2)": "p2",
      "住所なしの物件": "p3",
    });
    const args = db.property.findMany.mock.calls[0][0];
    expect(args.take).toBe(50);
    expect(args.where).toMatchObject({ isArchived: false });
    expect(args.orderBy[0]).toEqual({ updatedAt: "desc" });
  });

  it("探す言葉(q)があれば、住所・建物名・部屋番号のどれかに含む物件だけ(ケ/ヶ・全角半角を区別しない)", async () => {
    db.property.findMany.mockResolvedValue([{ id: "p1", address: "東京都品川区西五反田一丁目2番3号", buildingName: "見本マンション", roomNo: "301" }]);
    const res = await properties.GET(getReq(GOOD, "  見本  "));
    expect(res.status).toBe(200);
    const where = db.property.findMany.mock.calls[0][0].where;
    expect(where.isArchived).toBe(false);
    const or = where.AND[0].OR as Record<string, { contains: string }>[];
    const fields = new Set(or.flatMap((c) => Object.keys(c)));
    expect([...fields].sort()).toEqual(["address", "buildingName", "roomNo"]);
    expect(or.every((c) => Object.values(c)[0].contains.length > 0)).toBe(true);
    expect(or.some((c) => c.buildingName?.contains === "見本")).toBe(true);
    // ケ/ヶ の言い換えも探す
    db.property.findMany.mockClear();
    await properties.GET(getReq(GOOD, "霞ケ関"));
    const or2 = db.property.findMany.mock.calls[0][0].where.AND[0].OR as Record<string, { contains: string }>[];
    expect(or2.some((c) => c.address?.contains === "霞ヶ関")).toBe(true);
  });

  it("探して1件も無ければ「合う物件はありません」の1行だけ(値は空)", async () => {
    db.property.findMany.mockResolvedValue([]);
    const body = await (await properties.GET(getReq(GOOD, "存在しない"))).json();
    expect(body.data).toEqual([]);
    expect(Object.values(body.menu)).toEqual([""]);
    expect(Object.keys(body.menu)[0]).toContain("「存在しない」に合う物件はありません");
  });

  it("q が空・空白だけなら今までどおり最近の50件(絞らない)", async () => {
    db.property.findMany.mockResolvedValue([]);
    await properties.GET(getReq(GOOD, "   "));
    const where = db.property.findMany.mock.calls[0][0].where;
    expect(where.AND).toBeUndefined();
    const body = await (await properties.GET(getReq(GOOD))).json();
    // 1件も無いときも menu は空にしない(理由の1行・値は空)。
    expect(Object.values(body.menu)).toEqual([""]);
  });

  it("現地担当が探すときは、見える範囲と探す言葉の両方で絞る", async () => {
    const { resolveApiTokenSession } = await import("@/lib/api-token/server");
    vi.mocked(resolveApiTokenSession).mockResolvedValueOnce({ id: "u-field", email: "f@example.com", name: "丙", role: "field_staff" } as never);
    db.property.findMany.mockResolvedValue([]);
    await properties.GET(getReq(GOOD, "見本"));
    const and = db.property.findMany.mock.calls[0][0].where.AND;
    expect(and).toHaveLength(2);
    expect(and[0]).toEqual({ OR: [{ createdBy: "u-field" }, { assignedTo: "u-field" }] });
  });

  it("現地担当は、自分が作った・担当の物件だけ", async () => {
    const { resolveApiTokenSession } = await import("@/lib/api-token/server");
    vi.mocked(resolveApiTokenSession).mockResolvedValueOnce({ id: "u-field", email: "f@example.com", name: "丙", role: "field_staff" } as never);
    db.property.findMany.mockResolvedValue([]);
    await properties.GET(getReq());
    expect(db.property.findMany.mock.calls[0][0].where.AND).toEqual([{ OR: [{ createdBy: "u-field" }, { assignedTo: "u-field" }] }]);
  });

  it("失敗のときも menu を返す(理由の文の1行・値は空)=ショートカットの一覧に理由が出る", async () => {
    const res = await properties.GET(getReq("pmt_wrong"));
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.menu).toEqual({ "トークンが正しくないか、無効になっています": "" });
    expect(json.message).toBe("トークンが正しくないか、無効になっています");
    expect(json.url).toBe("");
    expect(json.data).toEqual([]);
    expect(json.error.code).toBe("UNAUTHORIZED");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("探す言葉なしで1件も無いときも、menu は空にしない", async () => {
    db.property.findMany.mockResolvedValue([]);
    const json = await (await properties.GET(getReq())).json();
    expect(Object.values(json.menu)).toEqual([""]);
    expect(Object.keys(json.menu)[0]).toContain("送れる物件がありません");
  });

  it("トークンが違う → 401・物件を見る権限が無い → 403", async () => {
    expect((await properties.GET(getReq("pmt_wrong"))).status).toBe(401);
    vi.mocked(getUserPermissions).mockResolvedValue([] as never);
    expect((await properties.GET(getReq())).status).toBe(403);
    expect(db.property.findMany).not.toHaveBeenCalled();
  });
});
