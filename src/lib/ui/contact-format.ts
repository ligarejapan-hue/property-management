/**
 * 画面の動きの改善 P2(M24・P2-1b): 電話・メール・郵便番号の欄の「形」の確かめ(画面で知らせるだけ)。
 *
 * - 保存は止めない(2026-12-21 発注者「入れる」・docs/ui-motion/plan.md)。決まりは今ある決まりを使い、新しく作らない:
 *   - 郵便番号 = 住所の検索と同じ 7けた(`isValidPostalCode`・全角の数字・ハイフンも可)。
 *     サーバーは形を確かめない(海外の郵便番号を捨てないため・validators.ts)=「このままでも保存できます」。
 *   - 電話 = 欄を離れたときにハイフンを入れる決まりと同じ(`isValidPhoneJp`)。サーバーは形を確かめない。
 *   - メール = 保存のときのサーバーの確かめと同じ(zod の email・前後の空白は送る前に外す=owner-edit-utils)。
 *     所有者のメールはサーバーが形の違うものを保存しない=呼び出し側が saveChecks を付ける。
 * - 空欄は確かめない(null)。知らせの文に、打った中身を繰り返さない。
 */
import { z } from "zod";
import { isValidPostalCode } from "@/lib/address-lookup/normalize";
import { isValidPhoneJp } from "@/lib/phone-format-jp";

export type ContactKind = "zip" | "tel" | "email";

const emailSchema = z.string().email();

/** 形が合っていれば true、違えば false、空欄なら null。 */
export function contactFormatOk(kind: ContactKind, text: string): boolean | null {
  const t = text.trim();
  if (t === "") return null;
  if (kind === "zip") return isValidPostalCode(t);
  if (kind === "tel") return isValidPhoneJp(t);
  return emailSchema.safeParse(t).success;
}

/** 形が違うときの知らせ。saveChecks=保存のときサーバーも同じ決まりで止める欄。 */
export function contactFormatMessage(kind: ContactKind, saveChecks = false): string {
  if (kind === "zip") return "7けたの郵便番号になっていません(このままでも保存できます)";
  // 電話は今までの文言のまま(所有者の編集・所有者を結びつける窓で出していたもの)。
  if (kind === "tel") return "電話番号の桁をご確認ください(このままでも保存できます)";
  return saveChecks
    ? "メールアドレスの形式が正しくありません(このままでは保存できません)"
    : "メールアドレスの形になっていません(このままでも保存できます)";
}

/** 欄ひとつの確かめの状態。typed=この欄を打った・blamed=離れたときに形が違った。 */
export interface ContactCheckState {
  typed: boolean;
  blamed: boolean;
}

export const CONTACT_CHECK_START: ContactCheckState = { typed: false, blamed: false };

/** 打ったとき。形が合った(か空になった)ら、出ていた知らせを消す。打っている途中に新しく責めない。 */
export function contactAfterInput(s: ContactCheckState, kind: ContactKind, text: string): ContactCheckState {
  return { typed: true, blamed: s.blamed && contactFormatOk(kind, text) === false };
}

/** 欄を離れたとき。形が違えば知らせる。 */
export function contactAfterBlur(s: ContactCheckState, kind: ContactKind, text: string): ContactCheckState {
  return { typed: s.typed, blamed: contactFormatOk(kind, text) === false };
}

/** 出すもの。値は親が持つ今の値(外から直った=住所からの自動入力・整形でも合わせる)。 */
export function contactCheckView(s: ContactCheckState, kind: ContactKind, value: string): { check: boolean; warn: boolean } {
  const ok = contactFormatOk(kind, value);
  return { check: s.typed && ok === true, warn: s.blamed && ok === false };
}
