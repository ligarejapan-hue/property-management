/**
 * 部屋の面積と帖数(物件の「間取り・3D」タブ・2026-12-18 発注者)。画面とサーバーの両方で使う(純関数だけ)。
 *
 * - 面積は 0.01㎡ 単位の整数(cents)で持って計算する(小数のずれで 16.2㎡ が 9.9帖 にならないように)。
 * - 帖数 = 面積 ÷ 1.62 を小数第1位で切り捨て(例: 22.95㎡ → 14.1帖)。
 * - PanoRoom の PDF の文字から「22.95 m2」「22.95㎡」「22.95 m²」のような面積を拾う。
 */

/** 1帖 = 1.62㎡(発注者指定)。cents で 162。 */
const TATAMI_CENTS = 162;
/** 1部屋の面積として受け付ける範囲(0.01㎡〜9999.99㎡ = Decimal(8,2) に入る範囲)。 */
export const MIN_AREA_CENTS = 1;
export const MAX_AREA_CENTS = 999_999;
/** PDF から拾うときは、これより小さい値(寸法の書き間違いなど)は面積とみなさない。 */
const MIN_PDF_AREA_CENTS = 50;

/** "22.95" / "22.9" / "22" → 2295 / 2290 / 2200。小数第3位以下がある・範囲外・形が違う → null。 */
export function centsFromAreaString(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return cents >= MIN_AREA_CENTS && cents <= MAX_AREA_CENTS ? cents : null;
}

/**
 * 部屋の面積の合計("12000.00" など)→ cents。1部屋の上限(9999.99㎡)はかけない(合計は超えることがある・@codex #852 P2)。
 * 形が違えば null。
 */
export function centsFromTotalAreaString(value: string | null | undefined): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** 2295 → "22.95"(いつも小数第2位まで)。 */
export function areaStringFromCents(cents: number): string {
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, "0");
  return `${whole}.${frac}`;
}

/** 画面の表示用。2295 → "22.95"、2290 → "22.9"、2200 → "22"。 */
export function displayArea(cents: number): string {
  return areaStringFromCents(cents).replace(/\.?0+$/, "");
}

/** 帖数(小数第1位で切り捨て)。2295 → "14.1"。 */
export function tatamiFromCents(cents: number): string {
  const tenths = Math.floor((cents * 10) / TATAMI_CENTS);
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

export type ParsedAreaInput = { ok: true; cents: number | null } | { ok: false; error: string };

/**
 * 手で入れた面積を読む。空なら「面積なし」(cents=null)。
 * 全角の数字・「㎡」「m2」「平米」の付いた形も受ける。
 */
export function parseAreaInput(raw: string): ParsedAreaInput {
  const s = raw
    .normalize("NFKC")
    .trim()
    .replace(/\s*(?:m2|m\^2|平米|平方メートル)$/i, "")
    .trim();
  if (s === "") return { ok: true, cents: null };
  const cents = centsFromAreaString(s);
  if (cents === null) {
    return { ok: false, error: "面積は 0.01〜9999.99 の数字で入れてください(小数は第2位まで・例: 22.95)" };
  }
  return { ok: true, cents };
}

/**
 * PDF の文字から面積の候補を拾う。大きい順・重なりなし(cents)。
 * NFKC で「㎡」は「m2」、「²」は「2」になる。「m」と「2」の間の空白・改行も許す
 * (PDF によっては上付きの 2 が別の文字の塊になるため)。
 * ⚠「3.52 m 2.10 m」(長さが並んだもの)を「3.52 m2」と読まないよう、2 のすぐ後ろに数字・点が続くものは除く。
 */
export function extractAreaCandidates(text: string): number[] {
  const normalized = text.normalize("NFKC");
  const found = new Set<number>();
  const re = /(?<![\d.])(\d{1,4}(?:\.\d{1,2})?)\s*(?:m\s*2(?![\d.])|平米)/gi;
  for (const m of normalized.matchAll(re)) {
    const cents = centsFromAreaString(m[1]);
    if (cents !== null && cents >= MIN_PDF_AREA_CENTS) found.add(cents);
  }
  return [...found].sort((a, b) => b - a);
}

/** 部屋の面積の合計(面積の無い部屋は数えない)。 */
export function sumAreaCents(values: ReadonlyArray<number | null>): number {
  return values.reduce<number>((sum, v) => sum + (v ?? 0), 0);
}

/** Prisma の Decimal(toString / toFixed を持つもの)・文字列 → cents。読めなければ null。 */
export function centsFromDecimal(value: { toFixed(digits: number): string } | string | null | undefined): number | null {
  if (value == null) return null;
  const s = typeof value === "string" ? value : value.toFixed(2);
  return centsFromAreaString(s);
}
