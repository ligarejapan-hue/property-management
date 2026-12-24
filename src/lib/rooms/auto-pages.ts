/**
 * 「間取り・3D」タブを開いたときに、ページの画像が足りない間取り図を見つける(純関数・2026-12-25)。
 *
 * iPhone のショートカットから送った間取り図は、サーバーでページの画像を作らない(作れない)。
 * 編集できる人がタブを開いたときに、画面が足りないページだけを作って送る。
 * - 同じ画面で同じ間取り図を2回は試さない(失敗が続いても、開くたびに何度も作り直さない)。
 * - 間取り図を差し替えると id が変わるので、新しい方はまた試す。
 */
export interface AutoPagesRoom {
  id: string;
  name: string;
  floorplan: { id: string; pageCount: number; pages: { pageNo: number }[] } | null;
}

export function roomsMissingPages<T extends AutoPagesRoom>(rooms: T[], attemptedFloorplanIds: ReadonlySet<string>): T[] {
  return rooms.filter((r) => {
    const fp = r.floorplan;
    if (!fp || attemptedFloorplanIds.has(fp.id)) return false;
    const have = new Set(fp.pages.map((p) => p.pageNo));
    for (let n = 1; n <= fp.pageCount; n++) if (!have.has(n)) return true;
    return false;
  });
}
