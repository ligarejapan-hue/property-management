/**
 * サイドバーの項目の右に出す件数(画面の動きの改善 M06・2026-12-24)。
 * 件数の窓口(GET /api/notifications/summary・60秒ごと)の答えから作る。新しく聞きに行くことはしない。
 * - 取引 = 自分が担当の段取りの期限切れ + 確認待ちの提出書類
 * - 謄本の名義の確認 = まだ判断していない名義の食い違い
 * 権限が無くて区分が返らなかった数は 0 とみなす(丸を出さない)。数だけを持ち、個人情報は持たない。
 * ⚠このファイルは何も import しない(画面から読む・テストしやすくする)。
 */

export interface NavBadgeCounts {
  dealScheduleOverdue: number;
  dealDocsSubmitted: number;
  ownerMismatch: number;
}

export interface NavBadgeSummaryLike {
  dealSchedule?: { overdue: number } | null;
  dealDocReview?: { submitted: number } | null;
  ownerCheck?: { mismatch: number } | null;
}

export const DEALS_HREF = "/deals";
export const OWNER_REVIEW_HREF = "/properties/registry-owner-review";

const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

export function navBadgeCountsFrom(body: NavBadgeSummaryLike): NavBadgeCounts {
  return {
    dealScheduleOverdue: n(body.dealSchedule?.overdue),
    dealDocsSubmitted: n(body.dealDocReview?.submitted),
    ownerMismatch: n(body.ownerCheck?.mismatch),
  };
}

/** その項目の丸(無ければ null)。title は丸に指を乗せたときの内訳。 */
export function navBadgeFor(href: string, c: NavBadgeCounts | null): { count: number; title: string } | null {
  if (!c) return null;
  if (href === DEALS_HREF) {
    const count = c.dealScheduleOverdue + c.dealDocsSubmitted;
    if (count === 0) return null;
    return { count, title: `段取りの期限切れ ${c.dealScheduleOverdue}・確認待ちの書類 ${c.dealDocsSubmitted}` };
  }
  if (href === OWNER_REVIEW_HREF) {
    if (c.ownerMismatch === 0) return null;
    return { count: c.ownerMismatch, title: `まだ判断していない食い違い ${c.ownerMismatch}` };
  }
  return null;
}

/** 丸に出す字(100以上は 99+)。 */
export function formatNavBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

// ---- 画面の中だけで持つ入れ物(useSyncExternalStore 用) ----
let current: NavBadgeCounts | null = null;
const listeners = new Set<() => void>();

export function setNavBadgeCounts(next: NavBadgeCounts | null): void {
  if (
    current !== null &&
    next !== null &&
    current.dealScheduleOverdue === next.dealScheduleOverdue &&
    current.dealDocsSubmitted === next.dealDocsSubmitted &&
    current.ownerMismatch === next.ownerMismatch
  ) {
    return;
  }
  current = next;
  for (const l of listeners) l();
}

export function getNavBadgeCounts(): NavBadgeCounts | null {
  return current;
}

export function subscribeNavBadgeCounts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
