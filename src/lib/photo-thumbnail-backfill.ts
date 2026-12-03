/**
 * すでにある写真のサムネイルを作る順番(2026-12-03 発注者 案A)。React にも DOM にも依存しない。
 * 管理者の画面(/admin/photo-thumbnails)が、写真を1枚ずつ「元の写真を取る → ブラウザで縮める → 送る」。
 * - 種類(物件・棟・現地調査のピン)ごとに id の順に進む。止めても、次に開けば続き(サムネイルの無い写真)から。
 * - 1枚が失敗しても次へ進む(失敗した写真は飛ばして数える。次に開いたときにまた試す)。
 */

export const THUMBNAIL_BACKFILL_KINDS = ["property", "building", "pin"] as const;
export type ThumbnailBackfillKind = (typeof THUMBNAIL_BACKFILL_KINDS)[number];
/** 1回に取ってくる写真の数。 */
export const PHOTO_THUMBNAIL_BACKFILL_BATCH = 20;

export const THUMBNAIL_BACKFILL_KIND_LABELS: Record<ThumbnailBackfillKind, string> = {
  property: "物件の写真",
  building: "棟の写真",
  pin: "現地調査のピンの写真",
};

export function isThumbnailBackfillKind(v: string): v is ThumbnailBackfillKind {
  return (THUMBNAIL_BACKFILL_KINDS as readonly string[]).includes(v);
}

export interface BackfillItem {
  id: string;
  /** サーバーが確かめた保存名から組み立てた `/uploads/<key>`。作れない行(置き場の外など)は null=飛ばす。 */
  fileUrl: string | null;
}

export interface BackfillProgress {
  kind: ThumbnailBackfillKind;
  saved: number;
  skipped: number;
  failed: number;
}

export interface BackfillDeps {
  listBatch(kind: ThumbnailBackfillKind, after: string | null): Promise<BackfillItem[]>;
  loadOriginal(fileUrl: string): Promise<Blob | null>;
  makeThumbnail(original: Blob): Promise<Blob | null>;
  save(kind: ThumbnailBackfillKind, id: string, thumbnail: Blob): Promise<"saved" | "skipped">;
  onProgress(progress: BackfillProgress): void;
  shouldStop(): boolean;
}

/** 種類ごとに最後まで(または止めるまで)作る。返すのは種類ごとの結果。 */
export async function runThumbnailBackfill(
  deps: BackfillDeps,
  kinds: readonly ThumbnailBackfillKind[] = THUMBNAIL_BACKFILL_KINDS,
): Promise<BackfillProgress[]> {
  const results: BackfillProgress[] = [];
  for (const kind of kinds) {
    const progress: BackfillProgress = { kind, saved: 0, skipped: 0, failed: 0 };
    results.push(progress);
    let after: string | null = null;
    for (;;) {
      if (deps.shouldStop()) return results;
      let batch: BackfillItem[];
      try {
        batch = await deps.listBatch(kind, after);
      } catch {
        progress.failed += 1; // 一覧が取れないときは、この種類はここまで
        deps.onProgress({ ...progress });
        break;
      }
      if (batch.length === 0) break;
      for (const item of batch) {
        if (deps.shouldStop()) return results;
        after = item.id;
        try {
          const original = item.fileUrl ? await deps.loadOriginal(item.fileUrl) : null;
          const thumb = original ? await deps.makeThumbnail(original) : null;
          if (!thumb) {
            progress.failed += 1;
          } else {
            const r = await deps.save(kind, item.id, thumb);
            if (r === "saved") progress.saved += 1;
            else progress.skipped += 1;
          }
        } catch {
          progress.failed += 1;
        }
        deps.onProgress({ ...progress });
      }
    }
  }
  return results;
}
