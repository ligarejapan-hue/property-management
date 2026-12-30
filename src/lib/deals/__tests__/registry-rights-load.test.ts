import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ default: { attachment: { findMany: vi.fn() }, property: { findUnique: vi.fn() } } }));
vi.mock("@/lib/storage", () => {
  const files = new Map<string, Buffer>();
  return {
    __files: files,
    getStorage: () => ({
      keyFromUrl: (u: string | null) => (u ? u.replace(/^\/uploads\//, "") : null),
      read: async (k: string) => (files.has(k) ? { body: files.get(k)! } : null),
    }),
  };
});
vi.mock("@/lib/pdf-extract", () => ({ extractTextFromPdf: vi.fn(async (b: Buffer) => b.toString("utf8")) }));
vi.mock("@/lib/registry-strike", async (orig) => {
  const summarizeRegistryRights = vi.fn();
  return {
    ...(await orig<typeof import("@/lib/registry-strike")>()),
    summarizeRegistryRights,
    // 理由つきの入口は、同じモックの結果を包むだけ(テストは今までどおり summarizeRegistryRights を差し替える)
    summarizeRegistryRightsWithReason: vi.fn(async (input: unknown) => {
      const rights = (await summarizeRegistryRights(input)) ?? null;
      return { rights, notJudged: rights ? null : "failed" };
    }),
  };
});

const { parseRegistryText } = vi.hoisted(() => ({ parseRegistryText: vi.fn() }));
vi.mock("@/lib/pdf-registry-parser", () => ({ parseRegistryText }));

import prismaMock from "@/lib/prisma";
import * as storageMod from "@/lib/storage";
import { summarizeRegistryRights, summarizeRegistryRightsWithReason } from "@/lib/registry-strike";
import { loadDealRegistryRights, loadDealRegistryRightsForDeal } from "../registry-rights-load";
import { registryResultView } from "../registry-rights";

type Fn = ReturnType<typeof vi.fn>;
const findMany = (prismaMock as never as { attachment: { findMany: Fn } }).attachment.findMany;
const findProperty = (prismaMock as never as { property: { findUnique: Fn } }).property.findUnique;
const files = (storageMod as unknown as { __files: Map<string, Buffer> }).__files;
const FULL = "表題部 権 利 部 （ 甲 区 ） 所有権 権利部(乙区)";
const OWNER = "所有者事項証明書 所有者 架空";
const SUMMARY = { hasKouku: true, activeRights: [], cautions: [], notes: [] };
const att = (id: string, certType: string | null, at = "2026-10-0" + id.slice(-1)) => ({
  id, fileUrl: `/uploads/${id}.pdf`, registryCertificateType: certType, createdAt: new Date(`${at}T00:00:00Z`),
});

beforeEach(() => {
  vi.clearAllMocks();
  files.clear();
  (summarizeRegistryRights as Fn).mockResolvedValue(SUMMARY);
});

describe("取引の物件の謄本を読む(段5c-2)", () => {
  it("物件が無ければ何も読まない", async () => {
    expect(await loadDealRegistryRights(null)).toEqual({ status: "none" });
    expect(findMany).not.toHaveBeenCalled();
  });

  it("所有者事項でない新しい順の添付から、本文が全部事項の最初の1件を PDF ごと判定する", async () => {
    findMany.mockResolvedValue([att("a3", null), att("a2", "all"), att("a1", "all")]);
    files.set("a3.pdf", Buffer.from(OWNER)); // 手で取り込んだ所有者事項(種別が空)
    files.set("a2.pdf", Buffer.from(FULL));
    files.set("a1.pdf", Buffer.from(FULL));
    const r = await loadDealRegistryRights("p1");
    expect(r).toEqual({ status: "ok", attachmentCreatedAt: "2026-10-02T00:00:00.000Z", summary: SUMMARY });
    const where = findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ propertyId: "p1", type: "registry", isDeleted: false });
    expect(where.OR).toEqual([{ registryCertificateType: null }, { registryCertificateType: { not: "owner" } }]);
    expect(findMany.mock.calls[0][0].orderBy).toEqual({ createdAt: "desc" });
    expect(findMany.mock.calls[0][0].take).toBe(5);
    expect((summarizeRegistryRights as Fn).mock.calls).toHaveLength(1);
    expect((summarizeRegistryRights as Fn).mock.calls[0][0].pdf.toString()).toBe(FULL);
  });

  it("全部事項が無ければ none・全部事項なのに判定できない/ファイルが無いときは unreadable", async () => {
    findMany.mockResolvedValue([att("a1", null)]);
    files.set("a1.pdf", Buffer.from(OWNER));
    expect(await loadDealRegistryRights("p1")).toEqual({ status: "none" });

    findMany.mockResolvedValue([att("a1", "all")]);
    files.set("a1.pdf", Buffer.from(FULL));
    (summarizeRegistryRights as Fn).mockResolvedValue(null);
    expect(await loadDealRegistryRights("p1")).toEqual({ status: "unreadable" });

    files.clear();
    expect(await loadDealRegistryRights("p1")).toEqual({ status: "unreadable" });
  });

  it("全部事項と分かっている添付が全部事項として読めない(画像だけの PDF など)ときは飛ばさず unreadable", async () => {
    findMany.mockResolvedValue([att("a2", "all"), att("a1", "all")]);
    files.set("a2.pdf", Buffer.from("-- 1 of 1 --"));
    files.set("a1.pdf", Buffer.from(FULL));
    expect(await loadDealRegistryRights("p1")).toEqual({ status: "unreadable" });
    expect(summarizeRegistryRights).not.toHaveBeenCalled();
  });

  it("種別が空でファイルが読めない添付は飛ばして次を見る", async () => {
    findMany.mockResolvedValue([att("a2", null), att("a1", "all")]);
    files.set("a1.pdf", Buffer.from(FULL));
    expect((await loadDealRegistryRights("p1")).status).toBe("ok");
  });
});

describe("取引の画面の登記の現況: 土地のある物件は土地・建物ごとに読む", () => {
  const LAND_TEXT = "表題部 土地の表示 ①地番 ②地目 ③地積\n権 利 部 （ 甲 区 ）\n権利部(乙区) 抵当権設定";
  const BLDG_TEXT = "表題部 主である建物の表示 家屋番号 1番1\n権 利 部 （ 甲 区 ）";
  const LAND = { realEstateNumber: "L1", address: "架空市", lotNumber: "1番", buildingNumber: null, landAreaRegistry: "120.50", buildingFloorArea: null, owners: [] };
  const BLDG = { realEstateNumber: "B1", address: "架空市", lotNumber: null, buildingNumber: "1番1", landAreaRegistry: null, buildingFloorArea: "91.05", owners: [] };
  const MORTGAGE = { rank: "1", purpose: "抵当権設定", amount: "金1,000万円", holder: "架空銀行", debtor: "架空 一郎", activeAnnotations: 0 };
  const sum = (active: object[]) => ({ hasKouku: true, ownersConfirmed: true, activeRights: active, cautions: [], notes: [], currentOwners: [] });
  const at = (id: string, cert: string | null, iso: string) => ({ id, fileUrl: `/uploads/${id}.pdf`, registryCertificateType: cert, createdAt: new Date(iso) });

  beforeEach(() => {
    findProperty.mockResolvedValue({ address: "架空市", lotNumber: "1番", buildingNumber: "1番1", extraParcels: [] });
    parseRegistryText.mockImplementation((t: string) => (t.includes("家屋番号") ? BLDG : LAND));
    (summarizeRegistryRights as Fn).mockImplementation(async ({ text }: { text: string }) => (text.includes("家屋番号") ? sum([]) : sum([MORTGAGE])));
  });

  it("土地(乙区に抵当権)→建物(乙区なし)の順に入れても、土地の抵当権を残っているとして出す", async () => {
    // 新しい順=建物が先。いちばん新しい1通だけを読むと「残っていません」になっていた。
    findMany.mockResolvedValue([at("b", null, "2026-12-02T00:00:00Z"), at("l", null, "2026-12-01T00:00:00Z")]);
    files.set("b.pdf", Buffer.from(BLDG_TEXT));
    files.set("l.pdf", Buffer.from(LAND_TEXT));
    const r = await loadDealRegistryRightsForDeal("p1", "house", null);
    expect(r.status).toBe("parts");
    if (r.status !== "parts") return;
    expect(r.gap).toBeNull();
    expect(r.parts.map((p) => p.side)).toEqual(["土地", "建物"]);
    const v = registryResultView(r, { showNames: false });
    if (v.status !== "parts") throw new Error("parts");
    const [land, bldg] = v.parts.map((p) => p.view);
    expect(land).toMatchObject({ status: "ok", attachmentCreatedAt: "2026-12-01T00:00:00.000Z", activeRights: [{ rank: "1", purpose: "抵当権設定", holder: null }] });
    expect(bldg).toMatchObject({ status: "ok", attachmentCreatedAt: "2026-12-02T00:00:00.000Z", activeRights: [] });
    // 名前は画面の形に出さない(所有者の閲覧が無い人)
    expect(JSON.stringify(v)).not.toContain("架空");
  });

  it("建物の謄本が無ければ、土地の現況に添えて「建物の謄本がありません」を出す", async () => {
    findMany.mockResolvedValue([at("l", "all", "2026-12-01T00:00:00Z")]);
    files.set("l.pdf", Buffer.from(LAND_TEXT));
    const r = await loadDealRegistryRightsForDeal("p1", "house", null);
    expect(r).toMatchObject({ status: "parts", gap: "建物の謄本がありません", parts: [{ side: "土地" }] });
  });

  it("全部事項が1通も無ければ今までどおり none・読めない謄本だけなら unreadable", async () => {
    findMany.mockResolvedValue([]);
    expect(await loadDealRegistryRightsForDeal("p1", "house", null)).toEqual({ status: "none" });
    findMany.mockResolvedValue([at("x", "all", "2026-12-01T00:00:00Z")]);
    expect(await loadDealRegistryRightsForDeal("p1", "house", null)).toEqual({ status: "unreadable" });
  });

  it("土地か建物か決められない全部事項しか無いときは、隠さず unreadable", async () => {
    findMany.mockResolvedValue([at("u", "all", "2026-12-01T00:00:00Z")]);
    files.set("u.pdf", Buffer.from("権 利 部 （ 甲 区 ） 権利部(乙区) 抵当権設定"));
    parseRegistryText.mockReturnValue({ realEstateNumber: null, address: null, lotNumber: null, buildingNumber: null, landAreaRegistry: null, buildingFloorArea: null, owners: [] });
    expect(await loadDealRegistryRightsForDeal("p1", "house", null)).toEqual({ status: "unreadable" });
  });

  it("全部事項がこの取引で選んでいない土地・建物のものだけなら、謄本が無いと出す(書類確認書と同じ)", async () => {
    findMany.mockResolvedValue([at("b", "all", "2026-12-02T00:00:00Z")]);
    files.set("b.pdf", Buffer.from(BLDG_TEXT));
    // 土地だけの種類で建物の謄本しか無い=要らない種類なので数えない
    const r = await loadDealRegistryRightsForDeal("p1", "land", null);
    expect(r).toEqual({ status: "parts", parts: [], gap: "土地の謄本がありません" });
  });

  it("所有者事項しか無いときは今までどおり none", async () => {
    findMany.mockResolvedValue([at("o", "owner", "2026-12-01T00:00:00Z")]);
    files.set("o.pdf", Buffer.from(["所有者事項", "┏━━━━━━━━━━┓", "┃ 所 有 者 ┃", "┠─────┬────┨", "┃ 住 所 │ 氏 名 ┃", "┠─────┼────┨", "┃架空県架空市1番1号 │架空太郎 ┃", "┗━━━━━┷━━━━┛"].join("\n")));
    expect(await loadDealRegistryRightsForDeal("p1", "house", null)).toEqual({ status: "none" });
  });

  it("土地の無い種類(区分など)・種類が決まらない取引は、今までどおり全部事項の最新の1件", async () => {
    findMany.mockResolvedValue([at("a1", "all", "2026-10-01T00:00:00Z")]);
    files.set("a1.pdf", Buffer.from(FULL));
    (summarizeRegistryRights as Fn).mockResolvedValue(SUMMARY);
    expect(await loadDealRegistryRightsForDeal("p1", "unit", null)).toEqual({ status: "ok", attachmentCreatedAt: "2026-10-01T00:00:00.000Z", summary: SUMMARY });
    expect(await loadDealRegistryRightsForDeal("p1", null, null)).toMatchObject({ status: "ok" });
    expect(findProperty).not.toHaveBeenCalled();
  });

  it("物件が無ければ何も読まない", async () => {
    expect(await loadDealRegistryRightsForDeal(null, "house", null)).toEqual({ status: "none" });
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("30ページを超えて判定しなかった謄本", () => {
  it("「判定できない」に理由(page_limit)を付け、画面の形では pageLimit にする", async () => {
    findMany.mockResolvedValue([att("a1", "all")]);
    files.set("a1.pdf", Buffer.from(FULL));
    (summarizeRegistryRightsWithReason as Fn).mockResolvedValueOnce({ rights: null, notJudged: "page_limit" });
    const r = await loadDealRegistryRights("p1");
    expect(r).toEqual({ status: "unreadable", reason: "page_limit" });
    expect(registryResultView(r, { showNames: false })).toEqual({ status: "unreadable", pageLimit: true });
    // ほかの失敗は今までどおり(理由なし)
    (summarizeRegistryRightsWithReason as Fn).mockResolvedValueOnce({ rights: null, notJudged: "failed" });
    expect(await loadDealRegistryRights("p1")).toEqual({ status: "unreadable" });
  });
});
