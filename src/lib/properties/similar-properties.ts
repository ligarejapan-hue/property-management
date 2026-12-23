/**
 * 物件の新規登録で「似た物件がすでにあります」と知らせるための判定(画面の動きの改善 M65・2026-12-24)。
 * **純関数**(DB の候補を受け取るだけ)。DB から候補を取るのは /api/properties/similar。
 *
 * - 住所は address-normalizer の normalizeAddress でそろえる(全角半角・ハイフン類・空白・漢数字・
 *   「丁目」「番地」「番」→「-」・末尾の「号」)。そのうえで先頭の郵便番号・都道府県と、末尾の「外N」を落として比べる。
 *   ⚠知らせるだけで登録は止めないので、比べ方は広めでよい(保存する住所は変えない)。
 * - 地番: 両方に入っていて違えば別の物件(同じ住所の別の筆)。片方が空なら住所だけで似ているとみなす。
 * - 部屋番号: 打った側に入っていれば、同じ部屋番号(「号室」「号」の有無は見ない)の物件だけ。
 */
import { normalizeAddress, normalizeLotNumber } from "@/lib/address-normalizer";

/** 何文字打ったら探すか(短いと同じ町の物件が大量に当たるだけ)。 */
export const SIMILAR_PROPERTY_MIN_CHARS = 6;
/** 知らせに並べる件数。 */
export const SIMILAR_PROPERTY_LIMIT = 3;

const LEADING_POSTAL = /^〒?\s*\d{3}-?\d{4}\s*/;
const PREFECTURE_PREFIX = /^(北海道|東京都|京都府|大阪府|.{2,3}県)/;
const SOTO_SUFFIX = /外\d+$/;

export interface SimilarPropertyCandidate {
  id: string;
  address: string | null;
  lotNumber: string | null;
  buildingName: string | null;
  roomNo: string | null;
}

export interface SimilarPropertyDraft {
  address: string;
  lotNumber?: string | null;
  roomNo?: string | null;
}

/** 住所を比べるための形(空なら比べない)。 */
export function similarAddressKey(address: string | null | undefined): string {
  const raw = (address ?? "").normalize("NFKC").trim().replace(LEADING_POSTAL, "");
  if (raw === "") return "";
  return normalizeAddress(raw).replace(PREFECTURE_PREFIX, "").replace(SOTO_SUFFIX, "").replace(/-$/, "");
}

function lotKey(lot: string | null | undefined): string {
  const s = (lot ?? "").trim();
  return s === "" ? "" : normalizeLotNumber(s);
}

function roomKey(room: string | null | undefined): string {
  return (room ?? "").normalize("NFKC").replace(/[\s　]/g, "").replace(/号室?$/, "");
}

/**
 * DB から候補を広めに取るための「町名まで」の文字(@codex #897 P2)。
 * 郵便番号・都道府県を落とし、番地の始まり(数字、または漢数字+丁目・番地・番・号・条)の手前で切る。
 * ⚠打った住所の頭をそのまま使うと、都道府県の有無・「一丁目」と「1-」の違いで、似ているはずの物件が
 *   比べる前に落ちる。町名の漢字・かなには全角半角の別が無いので、ここで切れば比べ方のそろえ方と食い違わない。
 * 2文字未満になったら null(広すぎるので探さない)。
 */
export function similarSearchPrefix(address: string | null | undefined): string | null {
  const s = (address ?? "")
    .normalize("NFKC")
    .trim()
    .replace(LEADING_POSTAL, "")
    .replace(/[\s　]+/g, "")
    .replace(PREFECTURE_PREFIX, "");
  const cut = s.search(/[0-9]|[一二三四五六七八九十百千]+(丁目|番地|番|号|条)/);
  const head = (cut === -1 ? s : s.slice(0, cut)).replace(/-+$/, ""); // ⚠「ー」(長音)は落とさない(「〇〇センター」が切れる)
  return [...head].length >= 2 ? head : null;
}

/** 探すだけの長さがあるか(前後の空白を除いた文字数)。 */
export function isSimilarSearchable(address: string | null | undefined): boolean {
  return [...(address ?? "").trim()].length >= SIMILAR_PROPERTY_MIN_CHARS;
}

/** 候補のうち、打った物件と似ているものを、候補の並び順のまま最大 limit 件返す。 */
export function pickSimilarProperties<T extends SimilarPropertyCandidate>(
  draft: SimilarPropertyDraft,
  candidates: readonly T[],
  limit: number = SIMILAR_PROPERTY_LIMIT,
): T[] {
  if (!isSimilarSearchable(draft.address)) return [];
  const addr = similarAddressKey(draft.address);
  if (addr === "") return [];
  const lot = lotKey(draft.lotNumber);
  const room = roomKey(draft.roomNo);
  const out: T[] = [];
  for (const c of candidates) {
    if (similarAddressKey(c.address) !== addr) continue;
    const cLot = lotKey(c.lotNumber);
    if (lot !== "" && cLot !== "" && lot !== cLot) continue;
    if (room !== "" && roomKey(c.roomNo) !== room) continue;
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}
