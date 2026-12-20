"use client";

/**
 * 画面の動きの改善 P2(M24・P2-1b・見本3-06): 電話・メール・郵便番号の欄を包み、
 * 打っている間に形が合えば欄の右にチェック、形が違えば**欄を離れたときだけ**知らせる。
 *
 * 使い方:
 *   <ContactCheck kind="tel" value={form.phone} onBlur={() => ...今の整形...}>
 *     {(p) => <input value={form.phone} onChange={...} {...p} className="..." />}
 *   </ContactCheck>
 *
 * - 保存は止めない(知らせるだけ)。決まりは src/lib/ui/contact-format.ts。
 * - チェックは、その欄を打ったあとだけ(開いたときに入っている値には付けない=見本と同じ)。
 * - 一度知らせたあと、打ち直して形が合えばすぐ消す(打っている途中に新しく責めない)。
 * - 色だけで伝えない: 知らせは文字で出し、欄に aria-invalid と aria-describedby を付ける。
 * - チェックが薄く出る動きは視差効果を減らさない人だけ(globals.css の [data-pm-check])。
 */
import { useId, useState, type FocusEvent, type FormEvent, type ReactNode } from "react";
import { Check } from "lucide-react";
import {
  CONTACT_CHECK_START,
  contactAfterBlur,
  contactAfterInput,
  contactCheckView,
  contactFormatMessage,
  type ContactKind,
} from "@/lib/ui/contact-format";

export interface ContactInputProps {
  onInput: (e: FormEvent<HTMLInputElement>) => void;
  onBlur: (e: FocusEvent<HTMLInputElement>) => void;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
}

export function ContactCheck({
  kind,
  value,
  saveChecks = false,
  onBlur,
  children,
}: {
  kind: ContactKind;
  /** 欄の今の値(親が持つ値)。 */
  value: string;
  /** 保存のときサーバーも同じ決まりで止める欄(所有者のメール)。知らせの文と色が変わる。 */
  saveChecks?: boolean;
  /** 欄を離れたときの、今までの処理(電話のハイフンを入れるなど)。 */
  onBlur?: () => void;
  children: (props: ContactInputProps) => ReactNode;
}) {
  const id = useId();
  const [state, setState] = useState(CONTACT_CHECK_START);
  const view = contactCheckView(state, kind, value);
  const shown = view.warn;
  const props: ContactInputProps = {
    onInput: (e) => {
      const text = e.currentTarget.value;
      setState((s) => contactAfterInput(s, kind, text));
    },
    onBlur: (e) => {
      const text = e.currentTarget.value;
      onBlur?.();
      setState((s) => contactAfterBlur(s, kind, text));
    },
    "aria-invalid": shown ? true : undefined,
    "aria-describedby": shown ? id : undefined,
  };
  const checkOn = view.check;
  return (
    <>
      {/* span で包む(<label> の中にも置けるように=業者の登録・詳細は欄を label で包む)。 */}
      <span className="relative block">
        {children(props)}
        <span
          data-pm-check={checkOn ? "on" : "off"}
          aria-hidden="true"
          className={`pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-emerald-600 dark:text-emerald-400 ${
            checkOn ? "scale-100 opacity-100" : "scale-75 opacity-0"
          }`}
        >
          <Check className="h-4 w-4" />
        </span>
      </span>
      {shown && (
        <span
          id={id}
          role={saveChecks ? "alert" : "status"}
          className={`mt-0.5 block text-[11px] ${saveChecks ? "text-red-600 dark:text-red-400" : "text-amber-700 dark:text-amber-300"}`}
        >
          {contactFormatMessage(kind, saveChecks)}
        </span>
      )}
    </>
  );
}
