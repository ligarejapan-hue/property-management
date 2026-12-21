/**
 * 画面の動きの改善 P3-4(M43): 詳細から一覧に戻ったら、元の位置に戻して、見ていた行を光らせる決まり。
 *
 * - 覚えるのは「どの一覧か(決まった名前)」「行の ID」「縦の位置」「覚えた時刻」だけ。住所・名前・検索語は書かない。
 * - この端末のこのタブの間だけ(sessionStorage)。一覧に戻ったときに1回だけ読み、読んだら消す。
 * - 古いもの(RETURN_SPOT_MAX_AGE より前)・形の違うものは使わない。
 */
export type ReturnSpotList = "properties" | "deals";

export interface ReturnSpot {
  id: string;
  top: number;
  at: number;
}

/** これより前に覚えた位置は使わない(30分)。 */
export const RETURN_SPOT_MAX_AGE = 30 * 60 * 1000;

const KEY_PREFIX = "pm-return-spot:";

export function returnSpotKey(list: ReturnSpotList): string {
  return `${KEY_PREFIX}${list}`;
}

type SpotStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function encodeReturnSpot(spot: ReturnSpot): string {
  return JSON.stringify({ id: spot.id, top: Math.max(0, Math.round(spot.top)), at: spot.at });
}

export function decodeReturnSpot(raw: string | null, now: number): ReturnSpot | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const { id, top, at } = v as Record<string, unknown>;
  if (typeof id !== "string" || id === "" || id.length > 64) return null;
  if (typeof top !== "number" || !Number.isFinite(top) || top < 0) return null;
  if (typeof at !== "number" || !Number.isFinite(at) || at > now || now - at > RETURN_SPOT_MAX_AGE) return null;
  return { id, top, at };
}

export function saveReturnSpot(storage: SpotStorage | null, list: ReturnSpotList, id: string, top: number, now: number): void {
  if (!storage) return;
  try {
    storage.setItem(returnSpotKey(list), encodeReturnSpot({ id, top, at: now }));
  } catch {
    // 保存できない端末(容量・設定)では何もしない(戻ったときに上から出るだけ)。
  }
}

/** 1回だけ読む(読んだら消す)。 */
export function takeReturnSpot(storage: SpotStorage | null, list: ReturnSpotList, now: number): ReturnSpot | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(returnSpotKey(list));
    storage.removeItem(returnSpotKey(list));
    return decodeReturnSpot(raw, now);
  } catch {
    return null;
  }
}

/**
 * 押した所から、覚える行の ID を決める。修飾キー付き・左以外のボタンは覚えない(別のタブで開く)。
 * 箱・ボタン・選ぶ欄を押したときは覚えない(詳細へ移らない)。requireLink のときはリンクを押したときだけ。
 */
export function rowIdToRemember(
  target: { closest: (selector: string) => { getAttribute: (name: string) => string | null } | null } | null,
  e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean },
  requireLink: boolean,
): string | null {
  if (!target || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  if (target.closest("input, button, select, textarea, label")) return null;
  if (requireLink && !target.closest("a[href]")) return null;
  const row = target.closest("[data-pm-row]");
  const id = row?.getAttribute("data-pm-row") ?? null;
  return id && id.length <= 64 ? id : null;
}
