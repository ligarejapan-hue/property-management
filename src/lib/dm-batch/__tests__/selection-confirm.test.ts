/**
 * 「DM差込CSV出力」をチェックが付いたまま押したときの確かめ(2026-12-13 発注者決定)。
 * 画面と同じ順(確かめる → 控えを作る)を小さな出力処理で組み立て、振る舞いを固定する。
 * 検索条件の値はすべて架空。
 */
import { describe, it, expect, vi } from "vitest";
import {
  confirmDmCsvTargetIfSelected,
  dmCsvSelectionConfirmText,
  dmCsvSendableCountParams,
  readListTotal,
} from "../selection-confirm";

// 架空の検索条件(画面の buildFilterParams() の戻りに当たる)。
const FILTERS: Record<string, string> = {
  keyword: "架空町",
  propertyType: "land",
  dmStatus: "hold",
  sortBy: "createdAt",
  sortOrder: "desc",
};

/** 画面の handleExportDm と同じ順: 確かめて、進むときだけ同じ filters で控えを作る。 */
async function exportDm(opts: {
  selectedCount: number;
  total?: number;
  countFails?: boolean;
  answer?: boolean;
}) {
  const listApi = vi.fn(async (params: Record<string, string>) => {
    if (opts.countFails) throw new Error("通信に失敗しました");
    void params;
    return { data: [], pagination: { page: 1, limit: 1, total: opts.total ?? 0, totalPages: 1 } };
  });
  const confirm = vi.fn((message: string) => {
    void message;
    return opts.answer ?? true;
  });
  const createDmBatch = vi.fn(async (filters: Record<string, string>) => {
    void filters;
    return { batchId: "batch-fake", rowCount: 1 };
  });
  let error: string | null = null;
  try {
    const filters = { ...FILTERS };
    const proceed = await confirmDmCsvTargetIfSelected({
      selectedCount: opts.selectedCount,
      filters,
      countSendable: async (params) => readListTotal(await listApi(params)),
      confirm,
    });
    if (proceed) await createDmBatch(filters);
  } catch (err) {
    error = err instanceof Error ? err.message : "失敗";
  }
  return { listApi, confirm, createDmBatch, error };
}

describe("チェックがあるとき", () => {
  it("今の検索条件の送付可の件数で確かめ、控えはチェックが無いときと同じ検索条件で作る", async () => {
    const withChecks = await exportDm({ selectedCount: 3, total: 128 });
    const noChecks = await exportDm({ selectedCount: 0 });

    // 件数は一覧APIの総数(検索条件+送付可・1件だけ取る)。
    expect(withChecks.listApi).toHaveBeenCalledTimes(1);
    expect(withChecks.listApi).toHaveBeenCalledWith({
      ...FILTERS,
      dmStatus: "send",
      page: "1",
      limit: "1",
    });
    expect(withChecks.confirm).toHaveBeenCalledWith(
      "今の検索条件の送付可 物件128件が対象です（チェックした物件だけではありません。宛先の無い物件などは出力のときに自動で外します）。出力しますか？",
    );
    // 控えの対象はチェックに関係なく同じ(検索条件そのまま・dmStatus はサーバーが send に固定)。
    expect(withChecks.createDmBatch).toHaveBeenCalledWith(FILTERS);
    expect(withChecks.createDmBatch.mock.calls).toEqual(noChecks.createDmBatch.mock.calls);
    expect(withChecks.error).toBeNull();
  });

  it("やめたら控えを作らない(ダウンロードもしない)", async () => {
    const r = await exportDm({ selectedCount: 2, total: 5, answer: false });
    expect(r.confirm).toHaveBeenCalledTimes(1);
    expect(r.createDmBatch).not.toHaveBeenCalled();
    expect(r.error).toBeNull();
  });

  it("数えるのに失敗したらエラーを出し、確かめも控えも作らない", async () => {
    const r = await exportDm({ selectedCount: 1, countFails: true });
    expect(r.error).toBe("通信に失敗しました");
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.createDmBatch).not.toHaveBeenCalled();
  });
});

describe("チェックが無いとき", () => {
  it("確かめずに、今までどおり検索条件で控えを作る(件数も数えない)", async () => {
    const r = await exportDm({ selectedCount: 0 });
    expect(r.listApi).not.toHaveBeenCalled();
    expect(r.confirm).not.toHaveBeenCalled();
    expect(r.createDmBatch).toHaveBeenCalledTimes(1);
    expect(r.createDmBatch).toHaveBeenCalledWith(FILTERS);
  });
});

describe("部品", () => {
  it("確かめの文は物件の件数", () => {
    expect(dmCsvSelectionConfirmText(0)).toBe(
      "今の検索条件の送付可 物件0件が対象です（チェックした物件だけではありません。宛先の無い物件などは出力のときに自動で外します）。出力しますか？",
    );
  });

  it("数える条件は検索条件の dmStatus を送付可に置き換え、元の値は変えない", () => {
    const filters = { dmStatus: "no_send", keyword: "架空" };
    expect(dmCsvSendableCountParams(filters)).toEqual({
      dmStatus: "send",
      keyword: "架空",
      page: "1",
      limit: "1",
    });
    expect(filters.dmStatus).toBe("no_send");
  });

  it("総数が読めない応答は投げる(数えられないまま出力しない)", () => {
    expect(readListTotal({ pagination: { total: 7 } })).toBe(7);
    expect(() => readListTotal({})).toThrow("件数を数えられませんでした");
    expect(() => readListTotal({ pagination: { total: "7" } })).toThrow();
    expect(() => readListTotal({ pagination: { total: Number.NaN } })).toThrow();
  });
});
