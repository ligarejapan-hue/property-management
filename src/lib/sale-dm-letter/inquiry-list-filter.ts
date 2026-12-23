/**
 * 「査定の申込」の一覧の絞り込み(2026-12-24 発注者承認): どの広告から来たか・出どころ(手紙の QR / 広告ページ / HP)。
 * - URL の query: channel=google|yahoo|smartnews|chatgpt|unknown / origin=dm|public|hp。知らない値は絞らない(null)。
 * - どの広告から来たかで絞ったら、手紙の QR の申込(広告ではない=常に unknown)は出さない(「不明」に DM が混ざらないように)。
 * ⚠個人情報は扱わない(決まった値だけ)。監査にもそのまま残してよい。
 */
import { AD_CHANNELS, type AdChannel } from "./inquiry-ad-channel";
import { AD_INTAKE_SOURCES, INQUIRY_SOURCES, isAdIntakeSource, type InquirySource } from "./inquiry-source";

export interface InquiryListFilter {
  channel: AdChannel | null;
  origin: InquirySource | null;
}

export const EMPTY_INQUIRY_LIST_FILTER: Readonly<InquiryListFilter> = Object.freeze({ channel: null, origin: null });

export function parseInquiryListFilter(params: { get: (key: string) => string | null }): InquiryListFilter {
  const c = params.get("channel");
  const o = params.get("origin");
  return {
    channel: c !== null && (AD_CHANNELS as readonly string[]).includes(c) ? (c as AdChannel) : null,
    origin: o !== null && (INQUIRY_SOURCES as readonly string[]).includes(o) ? (o as InquirySource) : null,
  };
}

/** Prisma の where(一覧と件数の両方に足す)。 */
export function inquiryListFilterWhere(f: InquiryListFilter): {
  adChannel?: AdChannel;
  source?: InquirySource | { in: InquirySource[] };
} {
  const where: { adChannel?: AdChannel; source?: InquirySource | { in: InquirySource[] } } = {};
  if (f.channel !== null) {
    where.adChannel = f.channel;
    // 広告の種類で絞るときは広告から来た反響だけ。出どころも選ばれていたら、それと重ねる
    // (手紙の QR を選んだら0件=既定の unknown の DM を「不明」に混ぜない・@codex #893 P2)。
    where.source = f.origin === null ? { in: [...AD_INTAKE_SOURCES] } : isAdIntakeSource(f.origin) ? f.origin : { in: [] };
  } else if (f.origin !== null) {
    where.source = f.origin;
  }
  return where;
}

/** 一覧の窓口へ付ける query(空の絞り込みは付けない)。 */
export function inquiryListFilterQuery(f: InquiryListFilter): string {
  const parts: string[] = [];
  if (f.channel) parts.push(`channel=${f.channel}`);
  if (f.origin) parts.push(`origin=${f.origin}`);
  return parts.join("&");
}
