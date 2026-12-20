"use client";

/**
 * モーダルの器 (UI一貫性 第3弾 ⑪・発注者承認 2026-08-23)。
 *
 * 背景: 26箇所のモーダルが器(overlay+カード+フッタ)を各自コピーしており、
 * overlay の濃さ(40/50/70)とフッタ間隔(gap-2/3)が揺れていた(実測)。
 * 以後の新モーダルはこの器を使う。
 *
 * 実装はネイティブ <dialog> + showModal()(@codex #406 R2 P2)。div の overlay に
 * aria-modal を書くだけでは**フォーカスが背後に抜ける**(Tab で覆われた画面の
 * 操作に届く)ため、閉じ込め・初期フォーカス・閉じた時の呼び出し元への復帰を
 * ブラウザ標準に任せる。規約:
 *   - 背景 = backdrop:bg-black/50 / カード = rounded-lg p-6 shadow-xl(白/dark)
 *   - フッタ = justify-end gap-2(ボタンは共通 Button)
 *   - 開くときだけ 220ms で上がって現れる(閉じるのは即時・2026-10-19 UIの統一)
 *   - 見出しと aria-labelledby で紐付け(無名の dialog にしない)
 *
 * 開閉は従来どおり呼び出し側の条件描画({open && <ModalShell/>})。
 * onClose を渡すと Escape(cancel)がそこへ通知される。渡さなければ Escape は
 * 無効化する(⚠ネイティブ dialog は Escape で**見た目だけ**閉じ、React の
 * open 状態と食い違うため、通知先が無いなら閉じさせない)。
 *
 * ⚠写真の拡大表示(lightbox)・全画面ドロワー・透かしは「モーダルの器」では
 *   ないため対象外(走査テストの allow-list 参照)。
 */
import { useEffect, useId, useRef, type ReactNode } from "react";
import WatermarkOverlay from "@/components/screen-protection/watermark-overlay";
import { useScreenProtection } from "@/components/screen-protection/screen-protection-context";

export interface ModalShellProps {
  title: ReactNode;
  /** 本文。確認だけのダイアログでは省略可。 */
  children?: ReactNode;
  /** ボタン群(共通 Button を渡す)。justify-end gap-2 で並ぶ。 */
  footer: ReactNode;
  /** xl = 実寸の画面をそのまま見せる用(LPプレビューの 1000px 枠など)。 */
  size?: "sm" | "md" | "lg" | "xl";
  /** Escape(cancel)の通知先。省略時は Escape で閉じない(状態の食い違い防止)。 */
  onClose?: () => void;
  className?: string;
  /**
   * 画面の動きの改善 P2-4(M09): "bottom" = 画面の下に横いっぱいで出す(スマホの選択肢の小窓)。
   * 下から上がって現れる(--pm-dur-panel)。視差効果を減らす人には動かさない。既定は真ん中。
   */
  placement?: "center" | "bottom";
}

const SIZE_CLASSES: Record<NonNullable<ModalShellProps["size"]>, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  // Tailwind の max-w-* は 7xl(80rem)まで飛ぶので、PC枠 1000px + 余白がちょうど入る実寸を指定する。
  xl: "max-w-[1080px]",
};

/** 下に出す小窓。横いっぱい・上の角だけ丸く・高すぎるときは中で動かす・下の安全域(iPhone の線)を空ける。 */
const BOTTOM_CLASSES =
  "mx-0 mb-0 mt-auto w-full max-w-none max-h-[80vh] overflow-y-auto rounded-t-2xl bg-white px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl backdrop:bg-black/50 animate-pm-sheet-in backdrop:animate-pm-backdrop-in motion-reduce:animate-none motion-reduce:backdrop:animate-none dark:bg-gray-900";

export function ModalShell({
  title,
  children,
  footer,
  size = "md",
  onClose,
  className,
  placement = "center",
}: ModalShellProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // 画面保護の透かし。provider の外(ログイン前など)では watermarkText が null=描かない。
  const { bypass, watermarkText } = useScreenProtection();
  useEffect(() => {
    const dialog = ref.current;
    // ⚠開閉が「親の条件描画」なので、キャンセル→即アンマウントの経路では
    //   ネイティブの close 手続き(=呼び出し元へのフォーカス復帰)が走らない
    //   (@codex #406 R4 P2)。開く前のフォーカス元を控え、後始末で手動復帰する。
    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // マウント=開く。showModal がフォーカスを中へ移す。
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        if (onClose) onClose();
        else e.preventDefault();
      }}
      // 下に出す選択肢の小窓の Esc は、この小窓だけを閉じる。後ろの画面が window で Esc を聞いていても届かせない
      // (地点の詳細の Esc が「物件にする窓」ごと閉じて、打った住所を失う=@codex #870 P2)。閉じるのは上の cancel。
      onKeyDown={placement === "bottom" ? (e) => { if (e.key === "Escape") e.stopPropagation(); } : undefined}
      className={`${placement === "bottom" ? BOTTOM_CLASSES : `m-auto w-full ${SIZE_CLASSES[size]} rounded-lg bg-white p-6 shadow-xl backdrop:bg-black/50 animate-pm-dialog-in backdrop:animate-pm-backdrop-in motion-reduce:animate-none motion-reduce:backdrop:animate-none dark:bg-gray-900`}${className ? ` ${className}` : ""}`}
    >
      {/* 小窓はブラウザの最前面に出るので、外の透かしは隠れる。器で描けば全部の小窓にそろう(@codex #459 R8/R21 の一般化)。 */}
      {!bypass && watermarkText && <WatermarkOverlay text={watermarkText} />}
      <h2
        id={titleId}
        className="text-lg font-semibold text-gray-900 dark:text-gray-100"
      >
        {title}
      </h2>
      {children !== undefined && <div className="mt-3">{children}</div>}
      <div className="mt-5 flex justify-end gap-2">{footer}</div>
    </dialog>
  );
}
