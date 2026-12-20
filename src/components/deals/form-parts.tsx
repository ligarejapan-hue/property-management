import { useState, type ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ChangedValue } from "@/components/ui/changed-value";
import { overrideInput, parseYen, yenText } from "@/lib/deals/money-forms";
import { applyGroupedDigits, manReading } from "@/lib/ui/yen-typing";
import { SheetSelect } from "@/components/ui/sheet-select";

export const inputCls =
  "w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100";

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600 dark:text-gray-400">
        {label}
        {hint && <span className="ml-1 font-normal text-gray-400">（{hint}）</span>}
      </span>
      {children}
    </label>
  );
}

export function SelectBox({
  label, value, onChange, options, allowEmpty, disabled, sheet,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  /** 空欄を選べる(「未設定」)。 */
  allowEmpty?: boolean;
  disabled?: boolean;
  /** 画面の動きの改善 P2-4(M09): スマホでは選択肢を下から大きく出す(外出先で使う欄だけ)。 */
  sheet?: boolean;
}) {
  // 保存済みの値が選択肢に無い(担当者が無効になった・種別を設定から外した)ときも、
  // 「未設定」と誤って見せず、その値のまま出す(M2)。
  const unknown = value !== "" && !options.some((o) => o.value === value);
  const all = [
    ...(allowEmpty ? [{ value: "", label: "未設定" }] : []),
    ...(unknown ? [{ value, label: "(使えない値)" }] : []),
    ...options,
  ];
  const select = (
    <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={inputCls}>
      {all.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
  if (!sheet) return select;
  return <SheetSelect label={label} value={value} onChange={onChange} options={all} disabled={disabled} select={select} buttonClassName="w-full" />;
}

/** Record の日本語名 → select の選択肢。 */
export const optionsOf = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));

/**
 * 金額の文字の入力欄(画面の動きの改善 P2 M26・M24)。
 * - 打つたびに3けたのカンマを付ける(数字だけのとき・日本語入力で打っている途中は触らない)。保存する値は呼び出し側が
 *   今までどおり parseYen で読む(カンマは外して読む)。
 * - 間違いは欄から離れたときだけ知らせる(打っている途中では責めない)。直ったらすぐ消す。
 */
function YenTextInput({
  label, value, onText, invalid, placeholder,
}: {
  label: string;
  value: string;
  onText: (text: string) => void;
  /** 今の文字が読めない(数字でない)。 */
  invalid: (text: string) => boolean;
  placeholder?: string;
}) {
  const [blamed, setBlamed] = useState(false);
  // 外から直った(「計算に戻す」・読み込み直し)ときも消えるよう、今の文字でも確かめる。
  const shown = blamed && invalid(value);
  const accept = (el: HTMLInputElement, composing: boolean, inputType?: string) => {
    if (!composing) applyGroupedDigits(el, value, inputType);
    if (!invalid(el.value)) setBlamed(false);
    onText(el.value);
  };
  return (
    <>
      <input
        inputMode="numeric"
        value={value}
        placeholder={placeholder}
        onChange={(e) => accept(e.target, (e.nativeEvent as InputEvent).isComposing === true, (e.nativeEvent as InputEvent).inputType)}
        onCompositionEnd={(e) => accept(e.currentTarget, false)}
        onBlur={(e) => setBlamed(invalid(e.currentTarget.value))}
        aria-label={label}
        aria-invalid={shown ? true : undefined}
        className={inputCls}
      />
      {shown && <span className="mt-0.5 block text-xs text-red-600 dark:text-red-400" role="alert">数字で入れてください</span>}
    </>
  );
}

const yenTextInvalid = (t: string) => t.trim() !== "" && parseYen(t) === null;

/** 金額の入力欄。打つたびにカンマを付け、下に「＝4,280万円」を出す(打ち間違いに気づけるように)。 */
export function YenInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const reading = yenTextInvalid(value) ? "" : manReading(parseYen(value));
  return (
    <span className="block">
      <YenTextInput label={label} value={value} onText={onChange} invalid={yenTextInvalid} />
      {reading && <span className="mt-0.5 block text-xs tabular-nums text-gray-500">{reading}</span>}
    </span>
  );
}

/**
 * 自由に入れる金額の欄(仲介手数料・2026-11-04 発注者「自由入力でいい」)。空欄=未入力(undefined)。
 * 打った文字はそのまま持ち、外から値が変わった(計算のボタン・読み込み直し)ときだけ表示を合わせる。
 * 読めない文字のときは onValidity(false) で親に保存を止めさせる。
 */
export function FreeYenField({
  label, value, onChange, onValidity, placeholder,
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
  onValidity?: (ok: boolean) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(value === undefined ? "" : yenText(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setText(value === undefined ? "" : yenText(value));
  }
  const r = overrideInput(text);
  const reading = r.kind === "set" ? manReading(r.value) : "";
  return (
    <span className="block">
      <YenTextInput
        label={label}
        value={text}
        placeholder={placeholder}
        invalid={(t) => overrideInput(t).kind === "invalid"}
        onText={(t) => {
          const next = overrideInput(t);
          setText(t);
          onValidity?.(next.kind !== "invalid");
          if (next.kind === "clear") onChange(undefined);
          else if (next.kind === "set") onChange(next.value);
        }}
      />
      {reading && <span className="mt-0.5 block text-xs tabular-nums text-gray-500">{reading}</span>}
    </span>
  );
}

/**
 * 自動計算だが手で直せる欄(設計 §3)。表示 = 上書き ?? 計算。上書きしたら印を付け、「計算に戻す」で消せる。
 * 打った文字はそのまま持つ。読めない文字のときは上書きを消さず、onValidity(false) で親に保存を止めさせる(@codex 2巡目)。
 */
export function OverrideField({
  label, computed, override, onChange, onValidity,
}: {
  label: string;
  computed: number | null;
  override: number | undefined;
  onChange: (v: number | undefined) => void;
  onValidity?: (ok: boolean) => void;
}) {
  const overridden = override !== undefined;
  const [text, setText] = useState(overridden ? yenText(override ?? null) : "");
  const [seen, setSeen] = useState(override);
  // 外から上書きが変わった(計算に戻す・読み込み直し)ときだけ、表示の文字を合わせる。
  if (override !== seen) {
    setSeen(override);
    setText(override === undefined ? "" : yenText(override));
  }
  const invalid = overrideInput(text).kind === "invalid";
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs font-medium text-gray-600 dark:text-gray-400">{label}</span>
        {/* 画面の動きの改善 P2(M11): 計算の値が変わったら一瞬色付けし「変わりました」 */}
        <span className="tabular-nums">計算: <ChangedValue value={computed}>{computed === null ? "—" : `${yenText(computed)}円`}</ChangedValue></span>
        {overridden && <span className="rounded bg-amber-100 px-1.5 text-xs text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">手で直した値</span>}
      </div>
      <div className="flex items-center gap-2">
        <span className="block min-w-0 flex-1">
          <YenTextInput
            label={`${label}(手で直す)`}
            value={text}
            placeholder={computed === null ? "" : yenText(computed)}
            invalid={(t) => overrideInput(t).kind === "invalid"}
            onText={(t) => {
              const r = overrideInput(t);
              setText(t);
              onValidity?.(r.kind !== "invalid");
              if (r.kind === "clear") onChange(undefined);
              else if (r.kind === "set") onChange(r.value);
            }}
          />
        </span>
        {(overridden || invalid) && (
          <Button variant="ghost" size="sm" onClick={() => { setText(""); onValidity?.(true); onChange(undefined); }}>
            <RotateCcw className="h-4 w-4" />
            計算に戻す
          </Button>
        )}
      </div>
    </div>
  );
}
