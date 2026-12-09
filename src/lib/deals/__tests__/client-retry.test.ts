// 取引の画面の通信: 読み込み(GET)だけ、処理の前で落ちた失敗を短い間隔でやり直す(2026-12-09 発注者)。
// 12/9 は本番の入れ替え中に取引の書類の入口だけ本文なしの 500 になり、「通信に失敗しました」とだけ出た。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DealApiError, GET_RETRY_DELAYS_MS, SERVER_BUSY_MESSAGE, dealsApi, retryTiming } from "../client";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const empty500 = () => new Response("", { status: 500 });
let fetchMock: ReturnType<typeof vi.fn>;
let slept: number[];

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  slept = [];
  vi.spyOn(retryTiming, "sleep").mockImplementation(async (ms: number) => { slept.push(ms); });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("読み込み(GET)", () => {
  it("本文なしの 500 は、間を空けてやり直し、戻ったら成功", async () => {
    fetchMock.mockResolvedValueOnce(empty500()).mockResolvedValueOnce(empty500()).mockResolvedValueOnce(json(200, { documents: [] }));
    await expect(dealsApi.documents("d1")).resolves.toEqual({ documents: [] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(slept).toEqual([GET_RETRY_DELAYS_MS[0], GET_RETRY_DELAYS_MS[1]]);
  });
  it("つながらない(fetch が投げる)ときもやり直す", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(json(200, { documents: [] }));
    await expect(dealsApi.documents("d1")).resolves.toEqual({ documents: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("3回やり直してもだめなら「サーバーの更新中かもしれません」", async () => {
    fetchMock.mockImplementation(async () => empty500());
    const e = await dealsApi.documents("d1").catch((x) => x);
    expect(e).toBeInstanceOf(DealApiError);
    expect(e.message).toBe(SERVER_BUSY_MESSAGE);
    expect(fetchMock).toHaveBeenCalledTimes(1 + GET_RETRY_DELAYS_MS.length);
    expect(GET_RETRY_DELAYS_MS.length).toBeGreaterThanOrEqual(2);
    expect(GET_RETRY_DELAYS_MS.length).toBeLessThanOrEqual(3);
  });
  it("処理の中の失敗(JSON の本文がある 500・404 など)はやり直さず、サーバーの文を出す", async () => {
    fetchMock.mockResolvedValueOnce(json(500, { error: { message: "サーバーエラーが発生しました", code: "INTERNAL_ERROR" } }));
    const e = await dealsApi.documents("d1").catch((x) => x);
    expect(e.message).toBe("サーバーエラーが発生しました");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(json(404, { error: { message: "取引が見つかりません", code: "NOT_FOUND" } }));
    await expect(dealsApi.documents("d1")).rejects.toThrow("取引が見つかりません");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("発行(POST)などの書き込みはやり直さない(二重に発行しうるため)", () => {
  it("本文なしの 500 でも1回だけ。文は「サーバーの更新中かもしれません」", async () => {
    fetchMock.mockImplementation(async () => empty500());
    const e = await dealsApi.issueDocument("d1", "funding_plan", 1).catch((x) => x);
    expect(e.message).toBe(SERVER_BUSY_MESSAGE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(slept).toEqual([]);
  });
  it("つながらないときも1回だけ", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(dealsApi.issueDocument("d1", "funding_plan", 1)).rejects.toThrow(SERVER_BUSY_MESSAGE);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
