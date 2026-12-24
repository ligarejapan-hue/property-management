import type { BusinessInputs } from "./business-schema";
import type { BusinessForm } from "./business-forms";

const MAX_YEN = 1_000_000_000_000;

/**
 * 物件の販売価格(DB は Decimal)→ 事業計画書の売却価格に入れられる円。円未満は切り捨て。
 * 0 以下・1兆円を超える・読めない値は null(入れない)。
 */
export function propertySalePriceOf(v: { toString(): string } | number | string | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  const n = Math.floor(Number(v.toString()));
  return Number.isFinite(n) && n > 0 && n <= MAX_YEN ? n : null;
}

/**
 * 画面の最初の値: 保存した売却価格が空で、物件の販売価格があれば、それを売却価格の欄に入れておく(2026-12-25 ひな形)。
 * 入れるのは画面の最初の値だけ(保存した値があればそれを使う・入れたあとも打ち直せる)。prefilled = 入れたか。
 */
export function prefillSalePrice(form: BusinessForm, saved: BusinessInputs, propertySalePrice: number | null | undefined): { form: BusinessForm; prefilled: boolean } {
  if (saved.salePrice !== null || propertySalePrice == null || form.salePrice.trim() !== "") return { form, prefilled: false };
  return { form: { ...form, salePrice: String(propertySalePrice) }, prefilled: true };
}
