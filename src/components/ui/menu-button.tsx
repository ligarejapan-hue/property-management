"use client";

/**
 * ボタンを押すと開く小さな操作メニュー(画面すっきり化 第3回・発注者決定 2026-10-16)。
 *
 * 物件の画面の「その他 ▾」・物件一覧の「出力 ▾」で使う。たまにしか使わない操作を
 * 1つのボタンの中へまとめ、いつも見えるボタンの数を減らすための部品。
 *   - 項目が0件なら**ボタンごと出さない**(押しても空のメニューが開くだけになるため)
 *   - 外側を押す・Escape・項目を選ぶ、で閉じる
 *   - 項目は「押す操作(onSelect)」か「画面を開くリンク(href)」のどちらか
 *
 * 画面の動きの改善 P1b(M49・2026-12-20):
 *   - ボタンの角から開き(--pm-dur-menu-in)、閉じるときは速く消える(--pm-dur-menu-out)。
 *     視差効果を減らす人には動かさない(すぐ出る・すぐ消える)。
 *   - キーボード: Enter・Space・↓ で開くと最初の項目へ、↑ で開くと最後の項目へ。
 *     中では ↑↓・Home・End で移り、Escape で閉じてボタンへ戻る。Tab で外へ出ると閉じる。
 *   - 項目を選んだら、先にボタンへフォーカスを戻してから操作する(開いた小窓が閉じたとき、
 *     フォーカスがボタンに戻る)。危ない操作(赤)の確認は、呼び出し側のまま外さない。
 */
import { useEffect, useRef, useState, type ComponentType, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import { ChevronDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MOTION_MS, prefersReducedMotion } from "@/lib/ui/motion";

export interface MenuItem {
  key: string;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  /** 画面を開く項目。onSelect と同時には使わない。 */
  href?: string;
  onSelect?: () => void;
  disabled?: boolean;
  /** 処理中の印(くるくる)を出す。 */
  busy?: boolean;
  /** 取り消せない操作(削除など)は赤で出す。 */
  danger?: boolean;
  title?: string;
}

export interface MenuButtonProps {
  label: string;
  items: MenuItem[];
  icon?: ComponentType<{ className?: string }>;
  /** メニューを右端そろえで開く(画面の右側に置くボタン用)。既定は true。 */
  alignRight?: boolean;
  className?: string;
}

type Focus = "first" | "last" | null;

/** メニューの中で、フォーカスを置ける項目(押せない項目は飛ばす)。 */
function menuItems(menu: HTMLElement | null): HTMLElement[] {
  if (!menu) return [];
  return Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(
    (el) => !(el as HTMLButtonElement).disabled,
  );
}

export function MenuButton({ label, items, icon: Icon, alignRight = true, className }: MenuButtonProps) {
  const [open, setOpen] = useState(false);
  // 閉じる動きの間だけ、中身を残す(押せない・読み上げない)。
  const [closing, setClosing] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef<Focus>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopCloseTimer = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };

  const openMenu = (focus: Focus) => {
    stopCloseTimer();
    setClosing(false);
    focusOnOpen.current = focus;
    setOpen(true);
  };

  const closeMenu = (returnFocus: boolean) => {
    if (returnFocus) buttonRef.current?.focus();
    setOpen(false);
    stopCloseTimer();
    if (prefersReducedMotion()) {
      setClosing(false);
      return;
    }
    setClosing(true);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      setClosing(false);
    }, MOTION_MS.menuOut);
  };
  // 外を押す・Escape の受け口(effect の中から最新の閉じ方を呼ぶ)。
  const closeRef = useRef(closeMenu);
  useEffect(() => {
    closeRef.current = closeMenu;
  });

  useEffect(() => stopCloseTimer, []);

  // 開いたら、キーボードで開いたときだけ項目へフォーカスを移す(マウスで開いたときはボタンのまま)。
  useEffect(() => {
    if (!open) return;
    const want = focusOnOpen.current;
    focusOnOpen.current = null;
    if (!want) return;
    const list = menuItems(menuRef.current);
    (want === "first" ? list[0] : list[list.length - 1])?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) closeRef.current(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // 中にフォーカスがあるときだけボタンへ戻す(ほかの場所で押した Escape でフォーカスを奪わない)。
      const inside = !!wrapRef.current?.contains(document.activeElement);
      closeRef.current(inside);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (items.length === 0) return null;

  const onButtonKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openMenu(e.key === "ArrowDown" ? "first" : "last");
    }
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const list = menuItems(menuRef.current);
    if (list.length === 0) return;
    const idx = list.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (e.key === "ArrowDown") next = idx < 0 ? 0 : (idx + 1) % list.length;
    else if (e.key === "ArrowUp") next = idx < 0 ? list.length - 1 : (idx - 1 + list.length) % list.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = list.length - 1;
    else if (e.key === "Tab") {
      // Tab はそのまま次の場所へ進め、メニューは閉じる(開いたまま置き去りにしない)。
      closeMenu(false);
      return;
    }
    if (next < 0) return;
    e.preventDefault();
    list[next].focus();
  };

  const itemClass = (item: MenuItem) =>
    "flex w-full items-center gap-2 whitespace-nowrap px-3 py-2 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50 " +
    (item.danger
      ? "text-red-700 hover:bg-red-50 focus-visible:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40 dark:focus-visible:bg-red-950/40"
      : "text-gray-700 hover:bg-gray-50 focus-visible:bg-gray-50 dark:text-gray-200 dark:hover:bg-gray-800 dark:focus-visible:bg-gray-800");

  const shown = open || closing;

  return (
    <div ref={wrapRef} className={`relative${className ? ` ${className}` : ""}`}>
      <Button
        ref={buttonRef}
        variant="secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          if (open) closeMenu(false);
          // detail=0 は Enter・Space で押したとき(マウスでは 1 以上)=最初の項目へ移る。
          else openMenu(e.detail === 0 ? "first" : null);
        }}
        onKeyDown={onButtonKeyDown}
        className="whitespace-nowrap"
      >
        {Icon && <Icon className="h-4 w-4" />}
        {label}
        <ChevronDown className="h-4 w-4" />
      </Button>
      {shown && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          inert={!open}
          onKeyDown={onMenuKeyDown}
          className={`absolute z-30 mt-1 min-w-[12rem] overflow-hidden rounded-md border border-gray-200 bg-white py-1 shadow-lg motion-reduce:animate-none dark:border-gray-700 dark:bg-gray-900 ${
            alignRight ? "right-0 origin-top-right" : "left-0 origin-top-left"
          } ${open ? "animate-pm-menu-in" : "pointer-events-none animate-pm-menu-out"}`}
        >
          {items.map((item) => {
            const ItemIcon = item.busy ? Loader2 : item.icon;
            const content = (
              <>
                {ItemIcon && <ItemIcon className={`h-4 w-4 shrink-0${item.busy ? " animate-spin" : ""}`} />}
                {item.label}
              </>
            );
            if (item.href) {
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  role="menuitem"
                  title={item.title}
                  onClick={() => closeMenu(false)}
                  className={itemClass(item)}
                >
                  {content}
                </Link>
              );
            }
            return (
              // data-ui=raw: メニューの1項目(行全体が押せる面)
              <button
                data-ui="raw"
                key={item.key}
                type="button"
                role="menuitem"
                title={item.title}
                disabled={item.disabled || item.busy}
                onClick={() => {
                  closeMenu(true);
                  item.onSelect?.();
                }}
                className={itemClass(item)}
              >
                {content}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
