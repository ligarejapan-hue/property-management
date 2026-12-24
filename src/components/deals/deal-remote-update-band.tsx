"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BAND } from "@/components/edit-lock/edit-lock-banner";
import { dealsApi } from "@/lib/deals/client";
import { createDealVersionWatch } from "@/lib/deals/remote-version-watch";

/**
 * 画面の動きの改善 P7(M63): 取引の版の番号を見張り、ほかで更新されたら true。
 * ⚠鍵ではない(ほかの人の保存は止めない)。保存の守りは版の番号の 409 のまま。
 * localVersion=画面が持っているしるし(dealRevision)。null(まだ読み込んでいない)の間は見張らない。
 */
export function useDealRemoteVersion(dealId: string, localVersion: string | null): boolean {
  const [stale, setStale] = useState(false);
  const localRef = useRef(localVersion ?? "");
  const ready = localVersion !== null;
  const watchRef = useRef<ReturnType<typeof createDealVersionWatch> | null>(null);

  useEffect(() => {
    if (localVersion === null) return;
    localRef.current = localVersion;
    watchRef.current?.localChanged();
  }, [localVersion]);

  useEffect(() => {
    if (!ready) return;
    const watch = createDealVersionWatch({
      fetchVersion: async () => (await dealsApi.revision(dealId)).revision,
      localVersion: () => localRef.current,
      onStaleChange: setStale,
      isHidden: () => document.visibilityState === "hidden",
    });
    watchRef.current = watch;
    watch.start();
    const onVisible = () => {
      if (document.visibilityState === "visible") watch.checkNow();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      watch.stop();
      watchRef.current = null;
      setStale(false);
    };
  }, [dealId, ready]);

  return stale;
}

/** 「この取引はほかで更新されました」の帯。物件の編集中の鍵の帯と同じ色の組み(新しい色を作らない)。 */
export function DealRemoteUpdateBand({ show, hasUnsaved, onReload }: { show: boolean; hasUnsaved: boolean; onReload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  if (!show) return null;
  return (
    <div className={`${BAND} items-center`} role="status" data-testid="deal-remote-update-band">
      <span className="flex-1">
        この取引はほかで更新されました。
        {hasUnsaved && "読み直すと、保存していない変更は消えます。"}
      </span>
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onReload();
          } finally {
            setBusy(false);
          }
        }}
      >
        <RefreshCw className="h-3.5 w-3.5" />
        読み直す
      </Button>
    </div>
  );
}
