/**
 * 作った種類の一覧の入れ物は、一度読んだら終わりにしない(@codex P2)。
 * 古くなったら読み直す・読めなかったら次の機会に読み直す・続けて呼んでも1回だけ読む。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { fetchCustomDocKinds } = vi.hoisted(() => ({ fetchCustomDocKinds: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ fetchCustomDocKinds }));

import { STALE_MS, reloadCustomDocKinds, resetCustomDocKindsForTest, revalidateCustomDocKinds } from "../use-custom-doc-kinds";

const OK = { kinds: [], canCreate: true, canManage: false };

beforeEach(() => {
  resetCustomDocKindsForTest();
  fetchCustomDocKinds.mockReset();
  fetchCustomDocKinds.mockResolvedValue(OK);
});

describe("作った種類の一覧の読み直し", () => {
  it("まだ読んでいなければ読む・読んで間もなければ読まない・古くなったら読み直す", async () => {
    const t0 = Date.now();
    await revalidateCustomDocKinds(t0);
    expect(fetchCustomDocKinds).toHaveBeenCalledTimes(1);
    expect(revalidateCustomDocKinds(Date.now() + 1_000)).toBeNull();
    expect(fetchCustomDocKinds).toHaveBeenCalledTimes(1);
    await revalidateCustomDocKinds(Date.now() + STALE_MS + 1);
    expect(fetchCustomDocKinds).toHaveBeenCalledTimes(2);
  });

  it("読めなかったら、次の機会にもう一度読む", async () => {
    fetchCustomDocKinds.mockRejectedValueOnce(new Error("network"));
    await revalidateCustomDocKinds();
    await revalidateCustomDocKinds(Date.now() + 1);
    expect(fetchCustomDocKinds).toHaveBeenCalledTimes(2);
  });

  it("読んでいる途中に何度呼んでも、読むのは1回", async () => {
    await Promise.all([reloadCustomDocKinds(), reloadCustomDocKinds(), revalidateCustomDocKinds()]);
    expect(fetchCustomDocKinds).toHaveBeenCalledTimes(1);
  });
});
