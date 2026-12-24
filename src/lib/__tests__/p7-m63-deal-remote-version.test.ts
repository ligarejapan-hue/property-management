import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDealVersionWatch, isRemoteNewer, DEAL_VERSION_POLL_MS, DEAL_VERSION_CONFIRM_MS } from "../deals/remote-version-watch";

const code = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

function setup(remote: number[], opts: { local?: number; hidden?: boolean } = {}) {
  const box = { local: opts.local ?? 3, hidden: opts.hidden ?? false, remote: [...remote], seen: [] as boolean[] };
  const fetchVersion = vi.fn(async () => {
    const v = box.remote.length > 1 ? box.remote.shift()! : box.remote[0];
    if (v < 0) throw new Error("net");
    return v;
  });
  const watch = createDealVersionWatch({
    fetchVersion,
    localVersion: () => box.local,
    onStaleChange: (v) => box.seen.push(v),
    isHidden: () => box.hidden,
  });
  return { box, fetchVersion, watch };
}

describe("P7 M63 取引をほかで更新したら知らせる", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("純関数: サーバーの番号が新しいときだけ", () => {
    expect(isRemoteNewer(4, 3)).toBe(true);
    expect(isRemoteNewer(3, 3)).toBe(false);
    expect(isRemoteNewer(2, 3)).toBe(false);
    expect(isRemoteNewer(Number.NaN, 3)).toBe(false);
  });

  it("30秒ごとに確かめ、同じ番号なら何も出さない", async () => {
    const s = setup([3]);
    s.watch.start();
    expect(s.fetchVersion).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS);
    expect(s.fetchVersion).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS);
    expect(s.fetchVersion).toHaveBeenCalledTimes(2);
    expect(s.box.seen).toEqual([]);
  });

  it("ほかで更新された: 確かめ直しても新しければ出す", async () => {
    const s = setup([4]);
    s.watch.start();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS);
    expect(s.box.seen).toEqual([]); // すぐには出さない
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_CONFIRM_MS);
    expect(s.box.seen).toEqual([true]);
    expect(s.watch.isStale()).toBe(true);
  });

  it("⚠自分の保存: 確かめ直すまでに画面が読み直して追いついたら出さない", async () => {
    const s = setup([4]);
    s.watch.start();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS);
    s.box.local = 4; // 自分の保存のあとの読み直しが終わった
    s.watch.localChanged();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_CONFIRM_MS);
    expect(s.box.seen).toEqual([]);
  });

  it("読み直して追いついたら知らせを消す", async () => {
    const s = setup([4]);
    s.watch.start();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS + DEAL_VERSION_CONFIRM_MS);
    expect(s.watch.isStale()).toBe(true);
    s.box.local = 4;
    s.watch.localChanged();
    expect(s.box.seen).toEqual([true, false]);
  });

  it("読み直した値がまだ古ければ消さない", async () => {
    const s = setup([5]);
    s.watch.start();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS + DEAL_VERSION_CONFIRM_MS);
    s.box.local = 4;
    s.watch.localChanged();
    expect(s.box.seen).toEqual([true]);
  });

  it("タブが裏にある間は確かめない。表に戻ったらすぐ確かめる", async () => {
    const s = setup([3], { hidden: true });
    s.watch.start();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS * 3);
    expect(s.fetchVersion).not.toHaveBeenCalled();
    s.box.hidden = false;
    s.watch.checkNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.fetchVersion).toHaveBeenCalledTimes(1);
  });

  it("失敗は黙って次の回にまた試す(知らせは変えない)", async () => {
    const s = setup([-1, 3]);
    s.watch.start();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS);
    expect(s.box.seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS);
    expect(s.fetchVersion).toHaveBeenCalledTimes(2);
    expect(s.box.seen).toEqual([]);
  });

  it("止めたら確かめない・届いた返事も使わない", async () => {
    const s = setup([4]);
    s.watch.start();
    s.watch.stop();
    await vi.advanceTimersByTimeAsync(DEAL_VERSION_POLL_MS * 2);
    expect(s.fetchVersion).not.toHaveBeenCalled();
    expect(s.box.seen).toEqual([]);
  });

  it("窓口: 返すのは版の番号だけ・取引の read で守る・AuditLog に残さない", () => {
    const r = code("src/app/api/deals/[id]/version/route.ts");
    expect(r).toContain('await requireDeal("read");');
    expect(r).toContain("select: { version: true }");
    expect(r).toContain("NextResponse.json({ version: row.version }");
    expect(r).toContain('"Cache-Control": "no-store"');
    expect(r).not.toMatch(/writeAuditLog|recordAudit/);
  });

  it("画面: 題名の下に帯・読み直しは画面の reload・保存していない変更があれば書く", () => {
    const page = code("src/app/(dashboard)/deals/[id]/page.tsx");
    expect(page).toContain("const remoteUpdated = useDealRemoteVersion(id, data?.deal.version ?? null);");
    expect(page).toContain("<DealRemoteUpdateBand show={remoteUpdated} hasUnsaved={dirtyTabs.size > 0} onReload={reloadDiscardingDrafts} />");
    // ⚠帯の「読み直す」は打ちかけを捨てて全部のタブを作り直す(残すと古い値で 409 なしに上書きする・@codex #907 P2)
    expect(page).toMatch(/const reloadDiscardingDrafts = useCallback\(async \(\) => \{\s*await reload\(\);\s*setReloadEpoch\(\(n\) => n \+ 1\);/);
    expect(page).toContain('<div key={`panels-${reloadEpoch}`} {...tabPanelProps("deal-detail", tab)}>');
    // 保存のあとの読み直しは今のまま(打ちかけを残す)
    expect(page).toContain('onSaved={markThenReload("basic")}');
    const band = code("src/components/deals/deal-remote-update-band.tsx");
    expect(band).toContain("この取引はほかで更新されました。");
    expect(band).toContain("読み直すと、保存していない変更は消えます。");
    expect(band).toContain('role="status"');
    // 物件の鍵の帯と同じ色の組み(新しい色を作らない)
    expect(band).toContain('import { BAND } from "@/components/edit-lock/edit-lock-banner";');
    // 読み込む前は見張らない・タブが裏なら確かめない
    expect(band).toContain("if (!ready) return;");
    expect(band).toContain('isHidden: () => document.visibilityState === "hidden"');
  });
});
