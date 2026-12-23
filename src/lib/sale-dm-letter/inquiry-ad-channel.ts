/**
 * 査定の申込が「どの広告から来たか」(dm_inquiries.ad_channel・2026-12-24 発注者承認)。
 *
 * 決め方(migration 20261224000000_dm_inquiry_ad_channel の既存行の計算と同じ):
 *  1. クリックID: gclid / gbraid / wbraid → Google、yclid → Yahoo!、oppref → ChatGPT(この順)
 *  2. クリックIDが無ければ utm_source(小文字・前後の空白を除く)の頭: google / yahoo / smartnews / chatgpt・openai
 *     (SmartNews はクリックIDで見分けられない=飛び先の URL に utm_source=smartnews を付けてもらう)
 *  3. どちらも無ければ「不明」
 * - 手紙の QR の申込(source=dm)は広告ではない=常に unknown(画面では札を出さない)。
 * - 手で直したら ad_channel_manual=true(以後、自動の判定で上書きしない)。
 * ⚠このファイルは lp-click-ids.ts(何も import しない)だけを読む=画面とサーバーの両方から読める。
 */
import { GOOGLE_CLICK_ID_KEYS, normalizeLpClickId, type LpClickIdKey } from "./lp-click-ids";

export const AD_CHANNELS = ["google", "yahoo", "smartnews", "chatgpt", "unknown"] as const;
export type AdChannel = (typeof AD_CHANNELS)[number];

export const AD_CHANNEL_LABELS: Readonly<Record<AdChannel, string>> = {
  google: "Google 検索広告",
  yahoo: "Yahoo! 検索広告",
  smartnews: "SmartNews 広告",
  chatgpt: "ChatGPT 広告",
  unknown: "不明",
};

export function isAdChannel(v: unknown): v is AdChannel {
  return typeof v === "string" && (AD_CHANNELS as readonly string[]).includes(v);
}

/** utm_source の頭 → 広告の種類(上から順に見る)。 */
const UTM_SOURCE_PREFIXES: ReadonlyArray<readonly [string, AdChannel]> = [
  ["google", "google"],
  ["yahoo", "yahoo"],
  ["smartnews", "smartnews"],
  ["chatgpt", "chatgpt"],
  ["openai", "chatgpt"],
];

export type AdChannelInput = Partial<Record<LpClickIdKey, string | null>> & { utmSource?: string | null };

export function adChannelOf(row: AdChannelInput): AdChannel {
  if (GOOGLE_CLICK_ID_KEYS.some((k) => normalizeLpClickId(row[k]) !== null)) return "google";
  if (normalizeLpClickId(row.yclid) !== null) return "yahoo";
  if (normalizeLpClickId(row.oppref) !== null) return "chatgpt";
  const src = (row.utmSource ?? "").trim().toLowerCase();
  if (src !== "") {
    for (const [prefix, channel] of UTM_SOURCE_PREFIXES) {
      if (src.startsWith(prefix)) return channel;
    }
  }
  return "unknown";
}
