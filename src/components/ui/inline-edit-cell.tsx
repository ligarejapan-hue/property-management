"use client";

/**
 * 画面の動きの改善 P6(M66): 表の中でそのまま直す部品。キーの決まりは src/lib/ui/inline-edit.ts。
 *
 * - InlineEditCell: 値の横に鉛筆をいつも出す。鉛筆か値のダブルクリックで直す欄に変わる。
 *   Enter か ✓ で保存、Esc か × で取り消し(欄から離れただけでは保存しない)。保存できたら一瞬光らせる。
 *   直せない人・直せない行には鉛筆を出さない(呼ぶ側が canEdit で決める・API の確かめは今のまま)。
 * - useInlineInput: いつも入力欄の所(段取りの期限)で、Enter で保存・Esc で元に戻す。
 *   Esc のあとは、欄から離れても保存しない(次に打ち直すまで)。
 * - 日本語の変換中の Enter・Esc は、どちらも保存・取り消しにしない。
 * ⚠送る中身・権限・記録は呼ぶ側の今の保存の窓口のまま(この部品は送らない)。エラーの文は呼ぶ側の文をそのまま出す。
 */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, Pencil, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { createInlineInputController, inlineEditKey } from "@/lib/ui/inline-edit";
import { MOTION_MS } from "@/lib/ui/motion";

const keyOf = (e: KeyboardEvent) => inlineEditKey({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode });

export interface InlineEditorProps {
  value: string;
  setValue: (v: string) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  disabled: boolean;
}

// 小さい四角のアイコンだけのボタン(共通 Button の ghost・大きさだけ詰める)。
const ICON_BTN = "h-6 w-6 shrink-0 px-0 py-0";

export function InlineEditCell({ label, display, initial, canEdit, onSave, renderEditor }: {
  /** 何を直すか(「担当者」)。ボタンの読み上げに使う。 */
  label: string;
  display: ReactNode;
  initial: string;
  canEdit: boolean;
  /** 保存。失敗したら Error を投げる(message をそのまま出す)。 */
  onSave: (value: string) => Promise<void>;
  renderEditor: (p: InlineEditorProps) => ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 閉じたあと鉛筆へ戻す(キーボードで続けられる)・保存できたら一瞬光らせる(data-pm-saved・globals.css)。
  const [returnFocus, setReturnFocus] = useState(false);
  const [savedTick, setSavedTick] = useState(0);
  useEffect(() => {
    if (savedTick === 0) return;
    const t = setTimeout(() => setSavedTick(0), MOTION_MS.flash);
    return () => clearTimeout(t);
  }, [savedTick]);

  if (!canEdit) return <>{display}</>;

  const open = () => {
    setValue(initial);
    setError(null);
    setReturnFocus(false);
    setEditing(true);
  };
  const close = () => {
    setEditing(false);
    setError(null);
    setReturnFocus(true);
  };
  const save = async () => {
    if (saving) return;
    if (value === initial) return close();
    setSaving(true);
    setError(null);
    try {
      await onSave(value);
      setSaving(false);
      close();
      setSavedTick((n) => n + 1);
    } catch (e) {
      setSaving(false);
      setError(e instanceof Error && e.message ? e.message : "保存できませんでした");
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const k = keyOf(e);
    if (k === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (k === "save") void save();
    else if (!saving) close();
  };

  return (
    <span className="block" onClick={(e) => e.stopPropagation()}>
      {editing ? (
        <span className="inline-flex items-center gap-1">
          {renderEditor({ value, setValue, onKeyDown, disabled: saving })}
          <Button variant="ghost" size="sm" className={ICON_BTN} aria-label={`${label}を保存`} disabled={saving} onClick={() => void save()}>
            <Check className="h-3.5 w-3.5" aria-hidden />
          </Button>
          <Button variant="ghost" size="sm" className={ICON_BTN} aria-label={`${label}の変更をやめる`} disabled={saving} onClick={close}>
            <X className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </span>
      ) : (
        <span data-pm-inline-value data-pm-saved={savedTick > 0 ? "" : undefined} className="inline-flex items-center gap-1 rounded">
          <span onDoubleClick={open}>{display}</span>
          <Button variant="ghost" size="sm" autoFocus={returnFocus} className={ICON_BTN} aria-label={`${label}を直す`} onClick={open}>
            <Pencil className="h-3.5 w-3.5" aria-hidden />
          </Button>
        </span>
      )}
      {error && <span role="alert" className="mt-0.5 block whitespace-normal text-xs text-red-600 dark:text-red-400">{error}</span>}
    </span>
  );
}

/**
 * いつも入力欄の所(defaultValue の入力)。決まりは createInlineInputController(src/lib/ui/inline-edit.ts)。
 * Enter で保存、Esc で元の値に戻し、そのあと欄から離れても保存しない。Esc していなければ離れたときの保存は今のまま。
 */
export function useInlineInput({ original, onSave }: { original: string; onSave: (value: string) => void }) {
  const [ctrl] = useState(createInlineInputController);
  return {
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) =>
      ctrl.keyDown({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode, preventDefault: () => e.preventDefault() }, e.currentTarget, original, onSave),
    onInput: () => ctrl.input(),
    onBlur: (e: { currentTarget: HTMLInputElement }) => ctrl.blur(e.currentTarget, original, onSave),
  };
}
