"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

/**
 * 発送の「削除」(作った本人だけ・送付も反響も無い発送にだけ一覧が出す・2026-12-11 発注者)。
 * 押すと確認の小窓。消せない理由(送付・反響・申込がある等)はサーバーの 409 の文をそのまま出す。
 */
export function CampaignDeleteButton({
  campaignId,
  campaignName,
  onDeleted,
}: {
  campaignId: string;
  campaignName: string;
  onDeleted: (id: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/properties/sale-dm/campaigns/${campaignId}`, { method: "DELETE", cache: "no-store" });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? "削除できませんでした。もう一度お試しください。");
      }
      setConfirming(false);
      onDeleted(campaignId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "削除できませんでした。もう一度お試しください。");
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      <Button
        variant="danger"
        size="sm"
        data-testid="sale-dm-campaign-delete"
        aria-label={`${campaignName}を削除`}
        disabled={busy}
        onClick={() => { setError(null); setConfirming(true); }}
      >
        <Trash2 className="h-4 w-4" />
        削除
      </Button>
      {error && <span role="alert" className="max-w-xs text-right text-xs text-rose-600 dark:text-rose-300">{error}</span>}
      {confirming && (
        <ConfirmDialog
          title="この発送を削除しますか"
          message="宛先・DM型・LP型と一緒に削除します。元に戻せません(LPの写真置き場は残ります)。"
          busy={busy}
          onCancel={() => setConfirming(false)}
          onConfirm={remove}
        />
      )}
    </span>
  );
}
