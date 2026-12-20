"use client";

/**
 * 無/有を切り替えるスイッチ(2026-12-15・取引の物件タブの集合ポスト・宅配ボックス)。
 *
 * 規約:
 *   - `button role="switch"` + `aria-checked`。名前は `label`(画面に出す見出しと同じ言葉)で付ける
 *   - キーボード: Tab で選び、スペース・Enter で切り替える(button の標準の動き)
 *   - 左に offLabel・右に onLabel の文字を出す(色だけで状態を伝えない)。オンは藍(主ボタンと同じ)
 *   - 依存の追加なし
 *   - 画面の動きの改善 P1b(M39): 色と丸の動きは --pm-dur-toggle の時間。視差効果を減らす人には動かさない
 */
export function Switch({
  checked,
  onChange,
  label,
  offLabel = "無",
  onLabel = "有",
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** スイッチの名前(読み上げ用・例「宅配ボックスの有無」)。 */
  label: string;
  offLabel?: string;
  onLabel?: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-2.5 text-sm">
      <span aria-hidden="true" className={checked ? "text-gray-500 dark:text-gray-400" : "font-semibold text-gray-800 dark:text-gray-200"}>
        {offLabel}
      </span>
      <button
        // data-ui=raw: スイッチの形そのもの(ボタンの形をしていない押せる面)なので共通 Button を使わない
        data-ui="raw"
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-[22px] w-10 shrink-0 items-center rounded-full transition-colors duration-(--pm-dur-toggle) ease-out-soft motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-50 ${
          checked ? "bg-indigo-600" : "bg-gray-300 dark:bg-gray-600"
        }`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-(--pm-dur-toggle) ease-out-soft motion-reduce:transition-none ${
            checked ? "translate-x-5" : "translate-x-0.5"
          }`}
        />
      </button>
      <span aria-hidden="true" className={checked ? "font-semibold text-gray-800 dark:text-gray-200" : "text-gray-500 dark:text-gray-400"}>
        {onLabel}
      </span>
    </div>
  );
}
