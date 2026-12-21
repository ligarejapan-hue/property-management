"use client";

/**
 * 画面の動きの改善 P3-3(M19): 行を足したら色付きで入れ、消したら縮めて消す。
 *
 * - useFreshIds: 前に出していた並びに無かった ID を「新しく入った行」として返し、MOTION_MS.flash のあとに外す。
 *   null(読み込み中)は数えない=読み込みの前後で比べる。初めて読み込んだときは光らせない。
 * - RowPresence: 新しく入った行を一瞬色付けし(data-pm-row-in・globals.css)、leaving のときは高さを縮めて消す
 *   (開け閉めと同じ .pm-collapse)。消す動きは、呼ぶ側がサーバーで消えたのを確かめてから leaving にする。
 * - 視差効果を減らす人には、色は動かさずに付けて時間が来たら消す・縮めずに消す(知らせは残す)。
 * - 覚えるのは ID だけ(ファイル名・中身は持たない)。
 */
import { useEffect, useState, type ReactNode } from "react";
import { MOTION_MS } from "@/lib/ui/motion";
import { newIds } from "@/lib/ui/row-presence";

const EMPTY: ReadonlySet<string> = new Set();

export function useFreshIds(ids: readonly string[] | null): ReadonlySet<string> {
  const key = ids === null ? null : ids.join("\n");
  const [seenKey, setSeenKey] = useState<string | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<string> | null>(null);
  const [fresh, setFresh] = useState<{ ids: ReadonlySet<string>; tick: number }>({ ids: EMPTY, tick: 0 });
  if (key !== null && key !== seenKey) {
    const added = newIds(seen, ids ?? []);
    setSeenKey(key);
    setSeen(new Set(ids));
    if (added.length > 0) setFresh({ ids: new Set(added), tick: fresh.tick + 1 });
  }
  const tick = fresh.tick;
  useEffect(() => {
    if (tick === 0) return;
    const t = setTimeout(() => setFresh((f) => (f.tick === tick ? { ids: EMPTY, tick } : f)), MOTION_MS.flash);
    return () => clearTimeout(t);
  }, [tick]);
  return fresh.ids;
}

export function RowPresence({ fresh = false, leaving = false, children }: { fresh?: boolean; leaving?: boolean; children: ReactNode }) {
  return (
    <div className="pm-collapse" data-open={leaving ? "false" : "true"} inert={leaving || undefined}>
      <div>
        <div data-pm-row-in={fresh ? "" : undefined} className="rounded-md">
          {children}
        </div>
      </div>
    </div>
  );
}
