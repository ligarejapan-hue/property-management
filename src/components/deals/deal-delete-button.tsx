"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { dealsApi, errorText } from "@/lib/deals/client";

/**
 * 「この取引を削除」(管理者で・状態が中止のときだけ画面が出す・2026-12-11 発注者)。
 * 押すと確認の小窓。消せない理由(書類・リンク・添付がある・ほかの人が先に更新した)はサーバーの 409 の文をそのまま出す。
 * 消せたら取引の一覧へ戻る。
 */
export function DealDeleteButton({ dealId, version }: { dealId: string; version: number }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await dealsApi.remove(dealId, version);
      router.push("/deals");
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      setConfirming(false);
    }
  };

  return (
    <>
      <Button variant="danger" size="sm" onClick={() => { setError(null); setConfirming(true); }} disabled={busy}>
        <Trash2 className="h-4 w-4" />
        この取引を削除
      </Button>
      {error && (
        <p className="w-full text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>
      )}
      {confirming && (
        <ConfirmDialog
          title="この取引を削除しますか"
          message="中止の取引を、当事者・段取りと一緒に削除します。元に戻せません。"
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={remove}
        />
      )}
    </>
  );
}
