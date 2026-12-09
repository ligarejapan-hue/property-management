/**
 * 写真タブで写真を選ぶ動き(純関数・2026-12-09)。画面は Set の作り直しだけをする。
 */

/** 1枚の選ぶ・外す。 */
export function toggleSelection(prev: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(prev);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** すべて選ぶ。 */
export const selectAllOf = (photos: readonly { id: string }[]): Set<string> => new Set(photos.map((p) => p.id));

/** 今ある写真だけを残す(削除した写真・読み直しで消えた写真は選択からも外す)。 */
export function pruneSelection(prev: ReadonlySet<string>, photos: readonly { id: string }[]): Set<string> {
  const alive = new Set(photos.map((p) => p.id));
  return new Set([...prev].filter((id) => alive.has(id)));
}

/** 選んだ写真を写真タブの並び順で(ダウンロード・共有リンクの並びになる)。 */
export function selectedInOrder<T extends { id: string }>(photos: readonly T[], selected: ReadonlySet<string>): T[] {
  return photos.filter((p) => selected.has(p.id));
}
