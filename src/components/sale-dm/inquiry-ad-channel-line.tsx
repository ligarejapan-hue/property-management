"use client";

import { useState } from "react";
import { updateSaleDmInquiryAdChannel } from "@/lib/api-client";
import { AD_CHANNELS, AD_CHANNEL_LABELS, type AdChannel } from "@/lib/sale-dm-letter/inquiry-ad-channel";

/** 札の色(種類ごと・不明は灰色)。 */
const CHANNEL_BADGE: Readonly<Record<AdChannel, string>> = {
  google: "bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300",
  yahoo: "bg-rose-100 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300",
  smartnews: "bg-orange-100 text-orange-800 dark:bg-orange-950/40 dark:text-orange-300",
  chatgpt: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300",
  unknown: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
};

/** 選び直しの欄の「自動に戻す」の値(手で直した印を外す)。 */
const AUTO = "__auto__";

/**
 * 申込の「どの広告から来たか」(2026-12-24 発注者承認): 札と、選び直す欄。
 * - 広告から来た反響(公開ページ・HP)だけに出す(呼び出し側)。権限はサーバー(ad-channel route)で確かめる=権限が無ければエラーを行に出す。
 * - 手で直したら「手で直した」と出し、以後は自動の判定で上書きしない。「自動に戻す」でクリックID・utm から決め直す。
 */
export function InquiryAdChannelLine({ inquiryId, adChannel, onChanged }: {
  inquiryId: string;
  adChannel: { channel: AdChannel; manual: boolean };
  onChanged: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (value: string) => {
    const next: AdChannel | null = value === AUTO ? null : (value as AdChannel);
    if (next !== null && next === adChannel.channel && adChannel.manual) return;
    setBusy(true);
    setError(null);
    try {
      await updateSaleDmInquiryAdChannel(inquiryId, next);
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "直せませんでした");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1 flex flex-wrap items-center gap-2" data-inquiry-ad-channel={adChannel.channel}>
      <span className="text-xs text-gray-500">どこから来たか</span>
      <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${CHANNEL_BADGE[adChannel.channel]}`}>
        {AD_CHANNEL_LABELS[adChannel.channel]}
      </span>
      {adChannel.manual ? <span className="text-xs text-gray-500">（手で直した）</span> : null}
      <label className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-300">
        <span className="sr-only">どこから来たかを直す</span>
        <select
          className="rounded border border-gray-300 bg-white px-1.5 py-0.5 text-xs dark:border-gray-600 dark:bg-gray-800"
          value=""
          disabled={busy}
          onChange={(e) => void change(e.target.value)}
        >
          <option value="" disabled>
            直す…
          </option>
          {AD_CHANNELS.map((c) => (
            <option key={c} value={c}>
              {AD_CHANNEL_LABELS[c]}
            </option>
          ))}
          {adChannel.manual ? <option value={AUTO}>自動に戻す（広告の印から決め直す）</option> : null}
        </select>
      </label>
      {error ? <p className="w-full text-xs text-red-600" role="alert">{error}</p> : null}
    </div>
  );
}
