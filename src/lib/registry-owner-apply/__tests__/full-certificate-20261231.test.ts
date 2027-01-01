// @vitest-environment node
/**
 * 添付済みの謄本から所有者を読む共通処理(loadLatestRegistryText)が、全部事項を
 * 下線(抹消)まで読んで「今の名義人」だけを返すこと(2026-12-31)。
 *
 * ⚠ 氏名・住所・番号はすべて架空。PDF はテストの中で組み立てる(本物の謄本は使わない)。
 */
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

vi.mock("@/lib/prisma", () => ({ default: { attachment: { findFirst: vi.fn(), count: vi.fn() } } }));
vi.mock("@/lib/storage", () => ({ getStorage: vi.fn() }));
vi.mock("@/lib/pdf-extract", () => ({ extractTextFromPdf: vi.fn() }));
vi.mock("@/lib/api-helpers", () => {
  class MockApiError extends Error {
    status: number; code: string;
    constructor(status: number, message: string, code = "ERROR") { super(message); this.status = status; this.code = code; }
  }
  return { ApiError: MockApiError };
});

import prisma from "@/lib/prisma";
import { getStorage } from "@/lib/storage";
import { extractTextFromPdf } from "@/lib/pdf-extract";
import { REGISTRY_STRIKE_MAX_PAGES } from "@/lib/registry-strike";
import { kouWith } from "@/lib/registry-strike/__tests__/helpers";
import { buildFixturePdf } from "@/lib/registry-strike/__tests__/pdf-fixture";
import {
  loadLatestRegistryText,
  processArgsForRegistry,
  registryEntryRowsOf,
  registryOwnersNotFoundError,
  REGISTRY_OWNERS_PAGE_LIMIT_MESSAGE,
  type LoadedRegistry,
} from "../apply";

const pm = prisma as unknown as { attachment: { findFirst: Mock; count: Mock } };

/** 甲区(架空)。【】=下線。今の名義人は 丙山二郎 だけ。 */
const DOC = kouWith(`
┃１ │所有権移転 │平成３年８月２日 │原因 平成３年４月１１日相続 ┃
┃ │ │第１１１１１号 │所有者 杉並区架空一丁目１番１号 ┃
┃ │ │ │ 甲 野 一 郎 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃【２】 │【所有権移転】 │【令和１年９月２５日】 │【原因】 【令和１年９月２５日売買】 ┃
┃ │ │【第２２２２２号】 │【所有者】 【東京都港区架空四丁目３番１号】 ┃
┃ │ │ │ 【架空不動産株式会社】 ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃３ │２番所有権抹消 │令和２年１月１０日 │原因 錯誤 ┃
┃ │ │第２５０００号 │ ┃
┠─────┼────────────────┼───────────┼─────────────────────┨
┃４ │所有権移転 │令和６年６月２７日 │原因 令和６年６月２７日売買 ┃
┃ │ │第３３３３３号 │所有者 東京都目黒区架空二丁目１９番８号 ┃
┃ │ │ │ 【乙 川 二 郎】 ┃
┃ ├────────────────┼───────────┼─────────────────────┨
┃付記１号 │４番登記名義人氏名変更 │令和７年８月８日 │原因 令和７年７月１日氏名変更 ┃
┃ │ │第４４４４４号 │氏名 丙 山 二 郎 ┃`).trim();
const PLAIN = DOC.replace(/[【】]/g, "");

/** 所有者事項の表(架空) */
const OWNER_TABLE = [
  "┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓",
  "┃ 所 有 者 ┃",
  "┠────────────────────┬─────────────┨",
  "┃ 住 所 │ 氏 名 ┃",
  "┠────────────────────┼─────────────┨",
  "┃東京都千代田区架空一丁目1番1号 │山田太郎 ┃",
  "┗━━━━━━━━━━━━━━━━━━┷━━━━━━━━━┛",
].join("\n");

function setup(type: "owner" | "all", body: Buffer, text: string) {
  pm.attachment.findFirst.mockResolvedValue({
    id: "att-1", fileName: "x.pdf", fileUrl: "/uploads/x.pdf", createdAt: new Date("2026-12-31T00:00:00Z"),
    registryCertificateType: type,
  });
  (getStorage as unknown as Mock).mockReturnValue({ keyFromUrl: (u: string) => u, read: async () => ({ body }) });
  (extractTextFromPdf as unknown as Mock).mockResolvedValue(text);
}

beforeEach(() => vi.clearAllMocks());

describe("全部事項から今の名義人を読む", { timeout: 60_000 }, () => {
  it("下線(抹消)のある登記の人・前の所有者・古い氏名を除いた、今の名義人だけを返す", async () => {
    setup("all", buildFixturePdf([DOC]), PLAIN);
    const r = await loadLatestRegistryText("p-1");
    expect(r.certificateType).toBe("all");
    expect(r.owners?.map((o) => o.name)).toEqual(["丙山二郎"]);
    expect(r.owners?.[0].address).toContain("目黒区架空");
    expect(r.rights?.underlineChecked).toBe(true);
    expect(r.pageLimit).toBe(false);
  });

  it("PDF の図形の下線を実際に読んでいる(同じ文章で下線だけ無い PDF は「下線なし」になる)", async () => {
    setup("all", buildFixturePdf([DOC]), PLAIN);
    expect((await loadLatestRegistryText("p-1")).rights?.underlineDetected).toBe(true);
    setup("all", buildFixturePdf([PLAIN]), PLAIN);
    const r = await loadLatestRegistryText("p-1");
    expect(r.rights?.underlineChecked).toBe(true);
    expect(r.rights?.underlineDetected).toBe(false);
  });

  it("権利部(甲区)の無い本文は、全部事項として読まない(読めない=owners が null)", async () => {
    setup("all", buildFixturePdf([DOC]), "権利の表のない文字だけ");
    const r = await loadLatestRegistryText("p-1");
    expect(r.owners).toBeNull();
    expect(r.rights).toBeNull();
  });

  it("30ページを超える全部事項は判定しない(owners は null・pageLimit が立つ・理由つきで断る)", async () => {
    const pages = Array.from({ length: REGISTRY_STRIKE_MAX_PAGES + 1 }, () => DOC);
    setup("all", buildFixturePdf(pages), PLAIN);
    const r = await loadLatestRegistryText("p-1");
    expect(r.owners).toBeNull();
    expect(r.pageLimit).toBe(true);
    expect(registryOwnersNotFoundError(r, "読み取れませんでした")).toMatchObject({
      status: 422, code: "REGISTRY_OWNERS_NOT_FOUND", message: REGISTRY_OWNERS_PAGE_LIMIT_MESSAGE,
    });
  });

  it("時間の上限つき(夜の自動の比べ)は別のスレッドで読み、結果は同じ", async () => {
    setup("all", buildFixturePdf([DOC]), PLAIN);
    const r = await loadLatestRegistryText("p-1", undefined, { timeoutMs: 60_000 });
    expect(r.owners?.map((o) => o.name)).toEqual(["丙山二郎"]);
    expect(r.rights?.underlineDetected).toBe(true);
  });

  it("時間の上限を超えたら 504(「読めない」で確定させない=あとで試し直す)", async () => {
    setup("all", buildFixturePdf([DOC]), PLAIN);
    await expect(loadLatestRegistryText("p-1", undefined, { timeoutMs: 1 })).rejects.toMatchObject({
      status: 504, code: "REGISTRY_TEXT_TIMEOUT",
    });
  });

  it("別のスレッドでも、30ページ超は判定しない(pageLimit)", async () => {
    const pages = Array.from({ length: REGISTRY_STRIKE_MAX_PAGES + 1 }, () => DOC);
    setup("all", buildFixturePdf(pages), PLAIN);
    const r = await loadLatestRegistryText("p-1", undefined, { timeoutMs: 60_000 });
    expect(r.owners).toBeNull();
    expect(r.pageLimit).toBe(true);
  });

  it("PDF として読めない全部事項は読めない(例外にしない)", async () => {
    setup("all", Buffer.from("not a pdf"), PLAIN);
    const r = await loadLatestRegistryText("p-1");
    expect(r.owners).toBeNull();
    expect(r.pageLimit).toBe(false);
  });
});

describe("所有者事項は今までどおり", () => {
  it("表の行をそのまま返す(下線の判定はしない)", async () => {
    setup("owner", Buffer.from("x"), OWNER_TABLE);
    const r = await loadLatestRegistryText("p-1");
    expect(r.certificateType).toBe("owner");
    expect(r.owners?.map((o) => o.name)).toEqual(["山田太郎"]);
    expect(r.rights).toBeUndefined();
  });
  it("表が無ければ null(読めない)", async () => {
    setup("owner", Buffer.from("x"), "表のない文字だけ");
    expect((await loadLatestRegistryText("p-1")).owners).toBeNull();
  });
});

describe("取込処理へ渡す種別", () => {
  const base = { attachmentId: "a", fileName: "x", createdAt: new Date(), text: "" };
  const owner: LoadedRegistry = { ...base, certificateType: "owner", owners: [{ name: "山田太郎", address: null, share: null }] };
  const rights = { currentOwners: [] } as unknown as NonNullable<LoadedRegistry["rights"]>;
  const all: LoadedRegistry = { ...base, certificateType: "all", owners: [{ name: "丙山二郎", address: null, share: null }], rights };

  it("所有者事項はどちらの使い方でも owner", () => {
    expect(processArgsForRegistry(owner, "all_owners")).toEqual({ certificateType: "owner" });
    expect(processArgsForRegistry(owner, "edited_owners")).toEqual({ certificateType: "owner" });
  });
  it("全部事項をそのまま入れるときは、下線まで読んだ判定結果を必ず渡す(本文だけで判定し直させない)", () => {
    expect(processArgsForRegistry(all, "all_owners")).toEqual({ certificateType: "all", rights });
  });
  it("全部事項で足す人だけを渡すときは種別なし(種別 all だと取込処理が所有者を反映しない)", () => {
    expect(processArgsForRegistry(all, "edited_owners")).toEqual({ certificateType: undefined });
  });
  it("登記上の記載に使う行: 所有者事項は行そのまま・全部事項は空(記録しない)", () => {
    expect(registryEntryRowsOf(owner)).toEqual(owner.owners);
    expect(registryEntryRowsOf(all)).toEqual([]);
  });
});
