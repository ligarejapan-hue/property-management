"use client";

/**
 * 右下のポップアップ(トースト)の見た目だけ(通知 段階1・承認済み HTML イメージ ③)。
 *
 * - PC は右下に幅 360px、スマホは下に全幅。
 * - 左端の色帯で種類を示す: amber=予告 / red=外れた / green=完了 / indigo=お知らせ。
 * - 動きは出るときに少し上がるだけ。`motion-reduce` で止める。
 * - 判断はしない(何を出すかは呼び出し側)。
 *
 * 画面の動きの改善 P1a(M02・2026-12-20):
 * - 成功(緑)は4秒・「取り消す」付きは5秒で自動で消える(src/lib/ui/toast-life.ts)。警告・失敗は
 *   今までどおり × で閉じるまで残す。マウスを乗せている間・中を選んでいる間は消さない(onHold)。
 * - 消えるときは少し下がって薄くなる(出るときより速い・leaving)。
 * - 読み上げの枠(aria-live)は知らせが無いときも置いておく(あとから足した枠は読み上げられないことがある)。
 * - 「取り消す」は、戻す窓口がある操作だけに付ける(発行・謄本の取得・メールの送信には付けない)。
 */
import { CalendarClock, Check, Clock, FileCheck, Inbox, Info, LockOpen, LogOut, X } from "lucide-react";
import type { ReactNode } from "react";

export type ToastTone = "amber" | "red" | "green" | "indigo";
export type ToastIcon = "clock" | "unlock" | "logout" | "check" | "info" | "calendar" | "inbox" | "file";

export interface ToastUndo {
  /** 既定「取り消す」。 */
  label?: string;
  onUndo: () => void;
}

export type ToastHoldReason = "hover" | "focus";

export interface ToastItem {
  id: string;
  tone: ToastTone;
  icon: ToastIcon;
  title: string;
  body?: string;
  action?: ReactNode;
  undo?: ToastUndo;
  /** 消える動きの途中。 */
  leaving?: boolean;
}

const TONE: Record<ToastTone, { border: string; icon: string }> = {
  amber: { border: "border-l-amber-500", icon: "text-amber-600 dark:text-amber-400" },
  red: { border: "border-l-red-600 dark:border-l-red-400", icon: "text-red-600 dark:text-red-400" },
  green: { border: "border-l-green-600 dark:border-l-green-400", icon: "text-green-600 dark:text-green-400" },
  indigo: { border: "border-l-iris-500", icon: "text-iris-500 dark:text-iris-400" },
};

const ICONS: Record<ToastIcon, typeof Clock> = {
  clock: Clock,
  unlock: LockOpen,
  logout: LogOut,
  check: Check,
  info: Info,
  calendar: CalendarClock,
  inbox: Inbox,
  file: FileCheck,
};

export function ToastStack({
  toasts,
  onDismiss,
  onUndo,
  onHold,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
  /** 「取り消す」を押した(呼び出し側が onUndo を呼んで閉じる)。 */
  onUndo?: (id: string) => void;
  /**
   * マウスを乗せた・中を選んだ(true)/離れた(false)。自動で消すのを止める・やり直す。
   * マウス(hover)と選択(focus)は別々に知らせる=片方が残っている間は数え直さない。
   */
  onHold?: (id: string, reason: ToastHoldReason, hold: boolean) => void;
}) {
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-3 bottom-3 z-50 flex flex-col gap-2 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-[360px]"
    >
      {toasts.map((t) => {
        const tone = TONE[t.tone];
        const Icon = ICONS[t.icon];
        const motion = t.leaving
          ? "animate-pm-toast-out motion-reduce:animate-none"
          : "animate-pm-toast-in motion-reduce:animate-none";
        return (
          <div
            key={t.id}
            role="status"
            onMouseEnter={onHold ? () => onHold(t.id, "hover", true) : undefined}
            onMouseLeave={onHold ? () => onHold(t.id, "hover", false) : undefined}
            onFocus={onHold ? () => onHold(t.id, "focus", true) : undefined}
            onBlur={
              onHold
                ? (e) => {
                    // 中の別のボタンへ移っただけなら、選んだままとみなす。
                    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
                    onHold(t.id, "focus", false);
                  }
                : undefined
            }
            className={`pointer-events-auto flex gap-2.5 rounded-lg border border-l-4 border-gray-200 bg-white p-3 text-sm shadow-lg dark:border-gray-800 dark:bg-gray-900 ${tone.border} ${motion}`}
          >
            <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${tone.icon}`} aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="font-bold text-gray-900 dark:text-gray-100">{t.title}</p>
              {t.body && <p className="mt-0.5 text-gray-700 dark:text-gray-300">{t.body}</p>}
              {t.action && <div className="mt-2 flex gap-2">{t.action}</div>}
            </div>
            {t.undo && onUndo && (
              // data-ui=raw: トーストの中の文字だけの操作(枠のあるボタンにすると知らせより目立つ)
              <button
                data-ui="raw"
                type="button"
                onClick={() => onUndo(t.id)}
                className="self-start rounded px-1 py-0.5 text-sm font-medium text-indigo-700 underline underline-offset-2 hover:bg-gray-100 dark:text-indigo-300 dark:hover:bg-gray-800"
              >
                {t.undo.label ?? "取り消す"}
              </button>
            )}
            {/* data-ui=raw: アイコンだけの閉じる× */}
            <button
              data-ui="raw"
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="閉じる"
              className="self-start rounded p-0.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-800 dark:hover:text-gray-300"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
