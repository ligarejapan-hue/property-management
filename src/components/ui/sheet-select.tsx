"use client";

/**
 * 画面の動きの改善 P2-4(M09・見本1-10): 外出先で使う画面の選択肢を、スマホでは下から大きく出す。
 *
 * - 広い画面(md 以上)は、呼び出し側の <select> をそのまま出す(今の動き・テストの目印を変えない)。
 * - 狭い画面は、今の値を出したボタン → 押すと画面の下に選択肢の小窓(ModalShell の placement="bottom")。
 *   器は ModalShell=ネイティブ <dialog>(フォーカスの閉じ込め・Esc で閉じる・呼び出し元へ戻る・透かし)。
 * - 選ぶと閉じる。今と同じ値を選んだら知らせない。キーボードでも Tab と Enter で選べる。
 */
import { useState, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModalShell } from "@/components/ui/modal-shell";
import { currentOptionLabel, pickedValue, type SheetOption } from "@/lib/ui/sheet-select";

export interface SheetSelectProps {
  /** 小窓の題名・ボタンの読み上げ名。 */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** 小窓に並べる選択肢(<select> の option と同じ並び・空欄を選べるなら value="" を含める)。 */
  options: SheetOption[];
  disabled?: boolean;
  /** 広い画面で出す、今の <select>。 */
  select: ReactNode;
  /** 狭い画面のボタンのクラス(幅など)。 */
  buttonClassName?: string;
}

export function SheetSelect({ label, value, onChange, options, disabled, select, buttonClassName }: SheetSelectProps) {
  const [open, setOpen] = useState(false);
  const current = currentOptionLabel(options, value);
  return (
    <>
      <span className="hidden md:contents">{select}</span>
      <span className="contents md:hidden">
        <Button
          variant="secondary"
          disabled={disabled}
          aria-haspopup="dialog"
          aria-label={`${label}: ${current || "未選択"}`}
          onClick={() => setOpen(true)}
          className={`justify-between ${buttonClassName ?? ""}`}
        >
          <span className="truncate">{current || "選択してください"}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
        </Button>
      </span>
      {open && (
        <ModalShell
          placement="bottom"
          title={label}
          onClose={() => setOpen(false)}
          footer={<Button variant="secondary" onClick={() => setOpen(false)}>閉じる</Button>}
        >
          <ul className="space-y-1">
            {options.map((o) => {
              const selected = o.value === value;
              return (
                <li key={o.value}>
                  <Button
                    variant="ghost"
                    size="lg"
                    aria-current={selected ? "true" : undefined}
                    onClick={() => {
                      const v = pickedValue(value, o.value);
                      setOpen(false);
                      if (v !== null) onChange(v);
                    }}
                    className={`w-full justify-between ${selected ? "text-indigo-700 dark:text-indigo-300" : ""}`}
                  >
                    <span>{o.label}</span>
                    {selected && <Check className="h-5 w-5" aria-hidden="true" />}
                  </Button>
                </li>
              );
            })}
          </ul>
        </ModalShell>
      )}
    </>
  );
}
