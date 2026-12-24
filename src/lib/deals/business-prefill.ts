import { manToYen } from "@/lib/yen-man";
import type { BusinessInputs } from "./business-schema";
import type { BusinessForm } from "./business-forms";

const MAX_YEN = 1_000_000_000_000;

/**
 * 物件の販売価格(DB は万円・Decimal(15,4))→ 事業計画書の売却価格に入れられる円。
 * 万円 → 円は manToYen(文字で桁をずらす・浮動小数の誤差を出さない・物件の画面と同じ)。
 * 円の整数にならない(小数5桁以上・読めない)・0 以下・1兆円を超える値は null(入れない)。
 */
export function propertySalePriceOf(v: unknown): number | null {
  const s = manToYen(v);
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 && n <= MAX_YEN ? n : null;
}

/**
 * 画面の最初の値: 保存した売却価格が空で、物件の販売価格があれば、それを売却価格の欄に入れておく(2026-12-25 ひな形)。
 * 入れるのは画面の最初の値だけ(保存した値があればそれを使う・入れたあとも打ち直せる)。prefilled = 入れたか。
 */
export function prefillSalePrice(form: BusinessForm, saved: BusinessInputs, propertySalePrice: number | null | undefined): { form: BusinessForm; prefilled: boolean } {
  if (saved.salePrice !== null || propertySalePrice == null || form.salePrice.trim() !== "") return { form, prefilled: false };
  return { form: { ...form, salePrice: String(propertySalePrice) }, prefilled: true };
}
