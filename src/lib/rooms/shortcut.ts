/**
 * iPhone のショートカットから間取り図を送る(2026-12-25 発注者)。純関数と上限。
 *
 * - 物件の一覧に出すのは「町名まで」+建物名+部屋番号(番地・号は出さない)。
 * - ショートカットの「リストから選択」でそのまま選べるように、名前→物件の id の辞書(menu)も返す。
 *   名前が重なったら後ろに (2)(3)… を付けて、どれも選べるようにする。
 * - 登録の結果は、通知にそのまま出せる1行(message)も返す。
 */
import { containsVariants } from "@/lib/notation";
import { coarsePropertyLocation } from "@/lib/sale-dm-letter/tags";
import { areaStringFromCents, tatamiFromCents } from "./area";
import { formatBytes } from "./constants";

/**
 * ショートカットから受け取る PDF の上限。
 * ⚠入口の門番(proxy)は本文を 10MB までしか先読みしない(next.config.ts)。上乗せ分(1MB)を足しても
 *   その内側に収まる 8MB にする=nginx・門番の設定を変えずに済む。PanoRoom の PDF はふつう 1MB もない。
 */
export const SHORTCUT_FLOORPLAN_MAX_BYTES = 8 * 1024 * 1024;
/** 一覧に出す物件の数(最近更新した順)。 */
export const SHORTCUT_PROPERTY_LIMIT = 50;
/** 探す言葉の長さの上限(これより長い分は切る)。 */
export const SHORTCUT_SEARCH_MAX = 40;

/**
 * 探す言葉(?q=)を整える。前後の空白を落とし、制御文字を外し、長すぎる分は切る。空なら null(=最近の50件)。
 */
export function normalizeShortcutSearch(raw: string | null | undefined): string | null {
  const s = [...(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim()].slice(0, SHORTCUT_SEARCH_MAX).join("").trim();
  return s === "" ? null : s;
}

/**
 * 探す言葉に合う物件の条件(住所・建物名・部屋番号のどれかに含む)。
 * ふつうの物件一覧の検索と同じく、ケ/ヶ・全角/半角・大文字/小文字の違いは区別しない(containsVariants)。
 * ⚠住所は番地まで含めて探すが、返すのは町名まで(shortcutPropertyTitle)。
 */
export function shortcutSearchWhere(q: string): { OR: Record<string, unknown>[] } {
  return {
    OR: [
      ...containsVariants("address", q, "insensitive"),
      ...containsVariants("buildingName", q, "insensitive"),
      ...containsVariants("roomNo", q, "insensitive"),
    ],
  };
}

/** 探して1件も無かったときに「リストから選択」に出す1行(選ぶと物件の番号は空=送るときに止まる)。 */
export function shortcutNoMatchLabel(q: string): string {
  return `「${q}」に合う物件はありません(言葉を変えて、もう一度お試しください)`;
}

export interface ShortcutPropertyRow {
  id: string;
  address: string | null;
  buildingName: string | null;
  roomNo: string | null;
}

export interface ShortcutPropertyItem {
  id: string;
  /** 選ぶときの名前(町名まで+建物名+部屋番号)。 */
  title: string;
  /** 町名まで(番地は出さない)。無ければ null。 */
  town: string | null;
}

/** 選ぶときの名前。住所は町名まで。どれも無ければ「住所なしの物件」。 */
export function shortcutPropertyTitle(row: ShortcutPropertyRow): string {
  const town = coarsePropertyLocation(row.address);
  const parts = [town, row.buildingName?.trim() || null, row.roomNo?.trim() || null].filter(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
  return parts.length > 0 ? parts.join(" ") : "住所なしの物件";
}

export function toShortcutPropertyItems(rows: ShortcutPropertyRow[]): ShortcutPropertyItem[] {
  return rows.map((r) => ({ id: r.id, title: shortcutPropertyTitle(r), town: coarsePropertyLocation(r.address) }));
}

/** 名前 → 値(名前が重なったら後ろに (2)(3)… を付ける)。並びは渡した順。 */
function uniqueMenu(pairs: ReadonlyArray<readonly [title: string, value: string]>): Record<string, string> {
  const menu: Record<string, string> = {};
  const seen = new Map<string, number>();
  for (const [title, value] of pairs) {
    const n = (seen.get(title) ?? 0) + 1;
    seen.set(title, n);
    let key = n === 1 ? title : `${title} (${n})`;
    while (key in menu) key = `${key}′`;
    menu[key] = value;
  }
  return menu;
}

/** 名前 → 物件の id(名前が重なったら後ろに (2)(3)… を付ける)。並びは一覧と同じ。 */
export function shortcutPropertyMenu(items: ShortcutPropertyItem[]): Record<string, string> {
  return uniqueMenu(items.map((it) => [it.title, it.id] as const));
}

// ---------------------------------------------------------------
// 3D を送る(2026-12-25 発注者)
// ---------------------------------------------------------------

/** 「リストから選択」の最後に出す「新しい部屋を足す」の値(部屋の番号の代わり)。 */
export const SHORTCUT_NEW_ROOM = "new";
export const SHORTCUT_NEW_ROOM_LABEL = "＋ 新しい部屋を足す";
/** 名前の入っていない部屋の出し方。 */
export const SHORTCUT_UNNAMED_ROOM = "名前なしの部屋";

/** 部屋名 → 部屋の id(同じ名前は (2)(3)…)。最後に「新しい部屋を足す」(値は SHORTCUT_NEW_ROOM)。 */
export function shortcutRoomMenu(rooms: ReadonlyArray<{ id: string; name: string }>): Record<string, string> {
  return uniqueMenu([
    ...rooms.map((r) => [r.name.trim() === "" ? SHORTCUT_UNNAMED_ROOM : r.name.trim(), r.id] as const),
    [SHORTCUT_NEW_ROOM_LABEL, SHORTCUT_NEW_ROOM] as const,
  ]);
}

/** 失敗したときに「リストから選択」へ出す1行(理由の文 → 値は空=送るときに止まる)。 */
export function shortcutErrorMenu(message: string): Record<string, string> {
  return { [message]: "" };
}

/** 3D を登録したときに通知へ出す1行。 */
export function shortcutModelMessage(roomName: string, formatLabel: string, fileSize: number, createdRoom: boolean): string {
  const name = roomName.trim() === "" ? SHORTCUT_UNNAMED_ROOM : roomName.trim();
  return createdRoom
    ? `新しい部屋「${name}」を足して、3D(${formatLabel}・${formatBytes(fileSize)})を登録しました`
    : `「${name}」に 3D(${formatLabel}・${formatBytes(fileSize)})を登録しました`;
}

/** 面積の表示(㎡ と 帖)。面積が無ければ両方 null。 */
export function shortcutAreaFigures(cents: number | null): { areaSqm: string | null; tatami: string | null } {
  if (cents === null) return { areaSqm: null, tatami: null };
  return { areaSqm: areaStringFromCents(cents), tatami: tatamiFromCents(cents) };
}

/** 通知に出す1行。 */
export function shortcutResultMessage(roomName: string, cents: number | null): string {
  const { areaSqm, tatami } = shortcutAreaFigures(cents);
  if (areaSqm === null) {
    return `${roomName}を登録しました。面積は読み取れませんでした(物件の「間取り・3D」で入れてください)`;
  }
  return `${roomName} ${areaSqm}㎡(${tatami}帖)を登録しました`;
}

/**
 * 物件の「間取り・3D」タブの URL。アプリの入口(メール設定の「アプリの URL」→ NEXTAUTH_URL)が
 * https の絶対 URL のときだけ絶対 URL、無ければ道だけ。
 */
export function shortcutPropertyUrl(base: string | null | undefined, propertyId: string): string {
  const path = `/properties/${encodeURIComponent(propertyId)}?tab=rooms`;
  const b = (base ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[^/\s]+(\/[^\s]*)?$/.test(b)) return path;
  return `${b}${path}`;
}
