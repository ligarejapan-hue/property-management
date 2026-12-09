/**
 * 削除などの確認ダイアログ (UI一貫性 第3弾 ⑪)。
 *
 * ModalShell の上に「キャンセル / 危険操作」の定番フッタを載せた特化部品。
 * 写真・添付・テンプレート等の削除確認(ほぼ同文で4箇所に複製されていた)を
 * 1つに畳む。busy 中は**両方**のボタンを止める(削除の途中でキャンセルを
 * 押せると、閉じた画面と進行中の削除で状態が食い違うため)。
 */
import type { ReactNode } from "react";
import { Button } from "./button";
import { ModalShell } from "./modal-shell";

export interface ConfirmDialogProps {
  title: ReactNode;
  message?: ReactNode;
  confirmLabel?: string;
  /** 決定ボタンの色。既定は削除向けの赤(danger)。消さない操作の確認(まとめて変更など)は primary。 */
  confirmVariant?: "danger" | "primary";
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  title,
  message = "この操作は取り消せません。",
  confirmLabel = "削除",
  confirmVariant = "danger",
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <ModalShell
      size="sm"
      title={title}
      onClose={busy ? undefined : onCancel}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            キャンセル
          </Button>
          <Button variant={confirmVariant} onClick={onConfirm} disabled={busy} loading={busy} loadingLabel={confirmLabel}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-sm text-gray-500 dark:text-gray-400">{message}</p>
    </ModalShell>
  );
}
