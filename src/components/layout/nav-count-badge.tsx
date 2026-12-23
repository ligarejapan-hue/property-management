"use client";

import { useSyncExternalStore } from "react";
import { useCountBump } from "@/components/ui/count-bump";
import {
  formatNavBadgeCount,
  getNavBadgeCounts,
  navBadgeFor,
  subscribeNavBadgeCounts,
} from "@/lib/notifications/nav-badge-store";

const serverSnapshot = () => null;

/**
 * サイドバーの項目の右に出す件数の丸(画面の動きの改善 M06・2026-12-24)。0 のときは出さない。
 * たたんだサイドバー(mini)では、絵の右上に小さな点だけを出す(数は title で分かる)。
 * 数が増えたときだけ一度弾む。
 */
export function NavCountBadge({ href, mini }: { href: string; mini: boolean }) {
  const counts = useSyncExternalStore(subscribeNavBadgeCounts, getNavBadgeCounts, serverSnapshot);
  const badge = navBadgeFor(href, counts);
  const bump = useCountBump(counts === null ? null : (badge?.count ?? 0));
  if (!badge) return null;
  const pop = bump > 0 ? "pm-badge-pop" : "";
  if (mini) {
    return (
      <span
        key={bump}
        data-nav-badge={href}
        title={badge.title}
        aria-label={badge.title}
        className={`absolute top-1 right-1 h-2 w-2 rounded-full bg-red-600 dark:bg-red-500 ${pop}`}
      />
    );
  }
  return (
    <span
      key={bump}
      data-nav-badge={href}
      title={badge.title}
      aria-label={badge.title}
      className={`ml-auto min-w-5 shrink-0 rounded-full bg-red-600 px-1.5 text-center text-[11px] leading-5 font-bold text-white dark:bg-red-500 ${pop}`}
    >
      {formatNavBadgeCount(badge.count)}
    </span>
  );
}
