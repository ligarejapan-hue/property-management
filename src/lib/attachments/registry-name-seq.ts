/**
 * 謄本の名前に付ける「同じ分の何番目か」(`_2` `_3`)を、DB の兄弟の行から数える(サーバー専用)。
 *
 * 数え方そのものは registry-display-name.ts の registryNameSequences が唯一の決まり。
 * ここはその材料(同じ対象・同じ分の謄本の行)を集めるだけ。
 *
 * ⚠**削除済み(ゴミ箱)の行も含めて数える**(is_deleted を条件にしない)。
 *   兄弟をゴミ箱へ入れる・戻すたびに残りの名前が変わると、一覧・ダウンロード・ゴミ箱・
 *   管理画面・所有者の確認画面で同じ1件の名前が食い違うため。名前が変わるのは
 *   兄弟の行そのものが消えたとき(完全削除)と種類を付け直したときだけ。
 * ⚠**呼び出し側が見てよいと確かめた行の対象(targetType+targetId)の中だけ**を引く。
 *   返すのは番号(数)だけで、兄弟の id・ファイル名などは外へ出さない。
 */
import {
  minuteWindowUtc,
  registryNameSequences,
  type RegistryNameSeqRow,
} from "@/lib/attachments/registry-display-name";
import type prisma from "@/lib/prisma";

/** 使うのは attachment.findMany だけ(テストでは差し替える)。 */
export type RegistryNameSeqDb = Pick<typeof prisma, "attachment">;

/** 1回の問い合わせに入れる時間の窓の数(OR が長くなりすぎないように)。 */
const WINDOW_CHUNK = 100;

const SEQ_SELECT = {
  id: true,
  targetType: true,
  targetId: true,
  createdAt: true,
  registryCertificateType: true,
} as const;

/**
 * 渡した謄本の行それぞれについて「同じ分の何番目か」を返す(id → 1始まり)。
 * 渡した行の対象・分の窓だけを引く。窓の中に自分しか無ければ 1。
 */
export async function loadRegistryNameSeqs(
  db: RegistryNameSeqDb,
  rows: ReadonlyArray<RegistryNameSeqRow>,
): Promise<Map<string, number>> {
  const windows = new Map<string, { targetType: string; targetId: string; gte: Date; lt: Date }>();
  for (const r of rows) {
    const w = minuteWindowUtc(r.createdAt);
    if (!w) continue;
    const key = `${r.targetType}\u0000${r.targetId}\u0000${w.gte.getTime()}`;
    if (!windows.has(key)) windows.set(key, { targetType: r.targetType, targetId: r.targetId, ...w });
  }
  const siblings: RegistryNameSeqRow[] = [...rows];
  const list = [...windows.values()];
  for (let i = 0; i < list.length; i += WINDOW_CHUNK) {
    const chunk = list.slice(i, i + WINDOW_CHUNK);
    const found = await db.attachment.findMany({
      where: {
        type: "registry",
        OR: chunk.map((w) => ({
          targetType: w.targetType,
          targetId: w.targetId,
          createdAt: { gte: w.gte, lt: w.lt },
        })),
      },
      select: SEQ_SELECT,
    });
    siblings.push(...found);
  }
  const all = registryNameSequences(siblings);
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.id, all.get(r.id) ?? 1);
  return out;
}

/**
 * 謄本の添付 id から「同じ分の何番目か」を返す(1件の画面・配信用)。
 * 行が見つからない・謄本でないときは 1(番号を付けない)。
 */
export async function loadRegistryNameSeqById(
  db: RegistryNameSeqDb,
  attachmentId: string,
): Promise<number> {
  const self = await db.attachment.findMany({
    where: { id: attachmentId, type: "registry" },
    select: SEQ_SELECT,
  });
  if (self.length === 0) return 1;
  const row = self[0];
  return (await loadRegistryNameSeqs(db, [row])).get(row.id) ?? 1;
}
