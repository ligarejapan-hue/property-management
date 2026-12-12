import { describe, it, expect, vi } from "vitest";
import {
  loadRegistryNameSeqs,
  loadRegistryNameSeqById,
  type RegistryNameSeqDb,
} from "../registry-name-seq";
import { registryDisplayName } from "../registry-display-name";

// 架空の物件 id。
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

type Row = {
  id: string;
  targetType: string;
  targetId: string;
  createdAt: Date;
  registryCertificateType: string | null;
  isDeleted: boolean;
};

/** where の OR(対象+分の窓)と id 指定だけを再現する、最小の fake。 */
function fakeDb(rows: Row[]) {
  const findMany = vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
    return rows
      .filter((r) => where.type === undefined || where.type === "registry")
      .filter((r) => (where.id === undefined ? true : r.id === where.id))
      .filter((r) => {
        const or = where.OR as
          | { targetType: string; targetId: string; createdAt: { gte: Date; lt: Date } }[]
          | undefined;
        if (!or) return true;
        return or.some(
          (w) =>
            w.targetType === r.targetType &&
            w.targetId === r.targetId &&
            r.createdAt >= w.createdAt.gte &&
            r.createdAt < w.createdAt.lt,
        );
      })
      .map(({ isDeleted: _d, ...rest }) => rest);
  });
  return { db: { attachment: { findMany } } as unknown as RegistryNameSeqDb, findMany };
}

const row = (id: string, iso: string, extra: Partial<Row> = {}): Row => ({
  id,
  targetType: "property",
  targetId: P1,
  createdAt: new Date(iso),
  registryCertificateType: "all",
  isDeleted: false,
  ...extra,
});

describe("loadRegistryNameSeqs(同じ分の何番目かを DB の兄弟から数える)", () => {
  it("ゴミ箱に入った兄弟も数える(兄弟を消しても戻しても名前が変わらない)", async () => {
    const all = [
      row("a", "2026-12-12T13:58:05.000Z", { isDeleted: true }),
      row("b", "2026-12-12T13:58:30.000Z"),
    ];
    const { db, findMany } = fakeDb(all);
    // 一覧には有効な b だけが出る。それでも b は2件目。
    const seqs = await loadRegistryNameSeqs(db, [all[1]]);
    expect(seqs.get("b")).toBe(2);
    expect(registryDisplayName("all", all[1].createdAt, seqs.get("b"))).toBe(
      "謄本(全部事項)_2026-12-12_2258_2.pdf",
    );
    expect(findMany.mock.calls[0][0].where).not.toHaveProperty("isDeleted");
  });

  it("別の物件・別の分の謄本は数えない", async () => {
    const all = [
      row("a", "2026-12-12T13:58:05.000Z", { targetId: P2 }),
      row("b", "2026-12-12T13:57:59.999Z"),
      row("c", "2026-12-12T13:58:30.000Z"),
    ];
    const { db } = fakeDb(all);
    const seqs = await loadRegistryNameSeqs(db, [all[2]]);
    expect(seqs.get("c")).toBe(1);
  });

  it("問い合わせは渡した行の対象・分の窓だけ(同じ窓は1つにまとめる)", async () => {
    const all = [row("a", "2026-12-12T13:58:05.000Z"), row("b", "2026-12-12T13:58:30.000Z")];
    const { db, findMany } = fakeDb(all);
    const seqs = await loadRegistryNameSeqs(db, all);
    expect(seqs.get("a")).toBe(1);
    expect(seqs.get("b")).toBe(2);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0].where.OR).toHaveLength(1);
  });

  it("行が無ければ問い合わせない", async () => {
    const { db, findMany } = fakeDb([]);
    expect((await loadRegistryNameSeqs(db, [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("loadRegistryNameSeqById(1件の画面・配信用)", () => {
  it("id から自分の行を引いて番号を返す", async () => {
    const all = [row("a", "2026-12-12T13:58:05.000Z"), row("b", "2026-12-12T13:58:30.000Z")];
    const { db } = fakeDb(all);
    expect(await loadRegistryNameSeqById(db, "a")).toBe(1);
    expect(await loadRegistryNameSeqById(db, "b")).toBe(2);
  });

  it("見つからなければ 1(番号を付けない)", async () => {
    const { db } = fakeDb([]);
    expect(await loadRegistryNameSeqById(db, "zzz")).toBe(1);
  });
});
