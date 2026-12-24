/**
 * 「謄本から所有者を反映」の出し分けと、登録後の読み直しの判断(純関数)。
 *
 * 2026-12-24 実機確認: 登録の直後に一覧が空のまま・ボタンが残った。
 * 読み直しを成功の窓の「閉じる」だけに頼っていたため、閉じるを押さずに窓が消えると
 * 読み直しが一度も走らなかった。→ 登録の直後に静かに読み直し、閉じたときは
 * 取り直せていなかった場合だけもう一度読み直す。
 */

/** 登録直後の静かな読み直しの結果。null=まだ終わっていない・true=取り直せた・false=取り直せなかった。 */
export type QuietRefreshResult = boolean | null;

/** ボタンを出すか。所有者が1人でもいれば出さない(二重登録を避ける。server 側も 409)。 */
export function shouldShowApplyTrigger(hasOwners: boolean): boolean {
  return !hasOwners;
}

/**
 * 成功の窓を閉じたときに、画面を「読み込み中」にする読み直しをするか。
 * 静かな読み直しで取り直せていれば要らない。まだ終わっていない・失敗したときは読み直す。
 */
export function needsFullRefreshOnClose(result: QuietRefreshResult): boolean {
  return result !== true;
}
