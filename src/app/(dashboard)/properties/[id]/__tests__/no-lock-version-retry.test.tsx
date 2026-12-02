/**
 * 作った直後の物件で、詳細画面のその場で保存する欄が「他のユーザーが先に更新しています」で保存できない(2026-12-01 発注者)。
 * 調査情報の自動取得が版を進めたあとでも、送った欄がほかで変わっていなければ新しい版で1回だけ送り直す。
 * 同じ欄がほかで変わっていたら送らず、選んだ値を添えて知らせる(黙って上書きしない)。
 * ⚠vitest は env=node(jsdom 無し)。実体(runNoLockPropertyPatch)を node から直接呼ぶ。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runNoLockPropertyPatch } from "../page";
import { setScreenTokenEnvForTest, resetScreenTokenForTest } from "@/lib/edit-lock/screen-token-client";
import { fakeScreenTokenEnv, jsonResponse, stubFetch, createStateSpy } from "@/lib/edit-lock/__tests__/test-helpers";

const CONFLICT = jsonResponse(
  { error: { code: "VERSION_CONFLICT", message: "他のユーザーが先に更新しています。画面を再読み込みしてください。" } },
  409,
);

/** 画面を開いたとき(版1・用途地域は空)。 */
const shown = {
  id: "p1",
  version: 1,
  introductionRoute: "bulk_assessment",
  bulkAssessmentSite: "takauru",
  caseStatus: "new",
  zoningDistrict: null,
};

/** PATCH は送った版が latestVersion のときだけ通す。GET は latest を返す。 */
function server(latest: Record<string, unknown>) {
  return stubFetch(async (_url, init) => {
    if (!init?.method || init.method === "GET") return jsonResponse(latest);
    const body = JSON.parse(init.body as string) as { version: number };
    if (body.version !== latest.version) return CONFLICT.clone();
    return jsonResponse({ id: "p1", version: (latest.version as number) + 1 });
  });
}

const patches = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH").map(([, init]) => JSON.parse(init!.body as string));

describe("その場で保存する欄の版の行き違い(runNoLockPropertyPatch)", () => {
  beforeEach(() => {
    resetScreenTokenForTest();
    setScreenTokenEnvForTest(fakeScreenTokenEnv("screen-1"));
  });
  afterEach(() => {
    setScreenTokenEnvForTest(null);
    resetScreenTokenForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("★作った直後に自動取得が版を進めても(用途地域だけ変わった)、一括査定の会社は新しい版で送り直して保存される", async () => {
    const fetchMock = server({ ...shown, version: 2, zoningDistrict: "第一種住居地域" });
    const err = createStateSpy<string | null>(null);
    const onRefresh = vi.fn();
    const quiet = vi.fn();
    await runNoLockPropertyPatch("p1", 1, { bulkAssessmentSite: "ieyi" }, vi.fn(), err.setState, onRefresh, { current: 0 }, {
      shown,
      chosenLabel: "イエイ",
      refreshQuietly: quiet,
    });
    expect(patches(fetchMock)).toEqual([
      { bulkAssessmentSite: "ieyi", version: 1 },
      { bulkAssessmentSite: "ieyi", version: 2 },
    ]);
    expect(err.value).toBeNull();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(quiet).not.toHaveBeenCalled();
  });

  it("★同じ欄がほかで変わっていたら送り直さず、選んだ値を添えて知らせ、画面は読み込み中にせず最新にする", async () => {
    const fetchMock = server({ ...shown, version: 2, bulkAssessmentSite: "home4u" });
    const err = createStateSpy<string | null>(null);
    const onRefresh = vi.fn();
    const quiet = vi.fn();
    await runNoLockPropertyPatch("p1", 1, { bulkAssessmentSite: "ieyi" }, vi.fn(), err.setState, onRefresh, { current: 0 }, {
      shown,
      chosenLabel: "イエイ",
      refreshQuietly: quiet,
    });
    expect(patches(fetchMock)).toHaveLength(1);
    expect(err.value).toContain("「一括査定の会社」");
    expect(err.value).toContain("選んだ値：イエイ");
    expect(err.value).toContain("保存していません");
    expect(quiet).toHaveBeenCalledTimes(1);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("一緒に変わる欄がほかで変わっていても送り直さない(会社を選んだのに導入ルートがほかで変わった)", async () => {
    const fetchMock = server({ ...shown, version: 2, introductionRoute: "web_inquiry", bulkAssessmentSite: null });
    const err = createStateSpy<string | null>(null);
    await runNoLockPropertyPatch("p1", 1, { bulkAssessmentSite: "ieyi" }, vi.fn(), err.setState, vi.fn(), { current: 0 }, {
      shown,
      refreshQuietly: vi.fn(),
    });
    expect(patches(fetchMock)).toHaveLength(1);
    expect(err.value).toContain("「導入ルート」");
  });

  it("送り直しは1回だけ。2回目も断られたら今までの文言で止まる", async () => {
    let gets = 0;
    const fetchMock = stubFetch(async (_url, init) => {
      if (!init?.method || init.method === "GET") return jsonResponse({ ...shown, version: 2 + gets++ });
      return CONFLICT.clone();
    });
    const err = createStateSpy<string | null>(null);
    await runNoLockPropertyPatch("p1", 1, { caseStatus: "contacting" }, vi.fn(), err.setState, vi.fn(), { current: 0 }, {
      shown,
    });
    expect(patches(fetchMock)).toHaveLength(2);
    expect(err.value).toBe("他のユーザーが先に更新しています。画面を再読み込みしてください。");
  });

  it("読み直しに失敗したら送り直さず、今までの文言を出す", async () => {
    const fetchMock = stubFetch(async (_url, init) => {
      if (!init?.method || init.method === "GET") return jsonResponse({ error: { message: "x" } }, 500);
      return CONFLICT.clone();
    });
    const err = createStateSpy<string | null>(null);
    await runNoLockPropertyPatch("p1", 1, { caseStatus: "contacting" }, vi.fn(), err.setState, vi.fn(), { current: 0 }, {
      shown,
    });
    expect(patches(fetchMock)).toHaveLength(1);
    expect(err.value).toBe("他のユーザーが先に更新しています。画面を再読み込みしてください。");
  });

  it("送り直しの材料を渡さない呼び出しは今までどおり(読み直さない)", async () => {
    const fetchMock = server({ ...shown, version: 2 });
    const err = createStateSpy<string | null>(null);
    await runNoLockPropertyPatch("p1", 1, { caseStatus: "contacting" }, vi.fn(), err.setState, vi.fn());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(err.value).toContain("他のユーザーが先に更新しています");
  });

  it("★画面の配線: その場で保存する5つの欄がすべて送り直しの材料(画面の物件と静かな取り直し)を渡す", () => {
    const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
    const page = src("src/app/(dashboard)/properties/[id]/page.tsx");
    const calls = page.match(/runNoLockPropertyPatch\(\n[\s\S]*?\n\s*\)/g) ?? [];
    const withRetry = calls.filter((c) => /shown: property/.test(c) && /refreshQuietly: onRefreshQuietly/.test(c));
    // 案件ステータス・導入ルート・一括査定の会社
    expect(withRetry.length).toBe(3);
    for (const f of ["lead-exclusion-field.tsx", "dm-scenario-field.tsx"]) {
      const c = src(`src/components/properties/${f}`);
      expect(c).toMatch(/runNoLockPropertyPatch\([\s\S]{0,200}shown: property,[\s\S]{0,200}refreshQuietly: onRefreshQuietly/);
    }
    // 基本情報のタブへ静かな取り直しを渡し、5つの欄へ配る
    expect(page).toMatch(/onRefreshQuietly=\{\(\) => void refreshPropertyQuietly\(\)\}/);
    expect(page.match(/onRefreshQuietly=\{onRefreshQuietly\}/g)?.length).toBe(5);
  });
});
