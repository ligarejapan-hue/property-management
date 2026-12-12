import type { RegistryRightsSummary } from "@/lib/registry-strike";
import type { RegistrySide } from "./crosscheck";

/**
 * 取引の物件の謄本(全部事項の最新の1件)から読んだ「登記の現況」(設計 §4.6.1・計画 段5c-2)。
 * 判定結果は保存しない(開くたび・出すたびに読む)。
 * ⚠summary には氏名・住所が入る。画面へは registryRightsView、書類へは registryDocInfo を通す。
 */
export type DealRegistryState =
  | { status: "none" }
  | { status: "unreadable" }
  | { status: "ok"; attachmentCreatedAt: string; summary: RegistryRightsSummary };

/** 土地のある物件: 土地・建物(筆・棟)ごとの最新の全部事項。gap=足りない・確かめられない謄本の注意(無ければ null)。 */
export type DealRegistryResult =
  | DealRegistryState
  | { status: "parts"; parts: { side: RegistrySide; state: DealRegistryState }[]; gap: string | null };

export type RegistryRightsResultView =
  | RegistryRightsView
  | { status: "parts"; parts: { side: RegistrySide; view: RegistryRightsView }[]; gap: string | null };

export type RegistryRightsView =
  | { status: "none" }
  | { status: "unreadable" }
  | {
    status: "ok";
    attachmentCreatedAt: string;
    activeRights: { rank: string; purpose: string; amount: string | null; holder: string | null }[];
    cautions: { section: "甲区" | "乙区"; rank: string; purpose: string }[];
    notes: string[];
  };

/**
 * 登記の目的・注記には名前が入りうる(「〇〇持分差押」・持分移転の名義人を特定できない注記など・@codex P1)。
 * 名前を出せないときは、目的は「持分」の前を伏せ、注記は件数だけにする。
 */
// 最後の「持分」より前を丸ごと伏せる(中黒・読点・空白を含む名前も残さない・@codex P1)。
export const maskPurpose = (p: string) => p.replace(/^[\s\S]+持分/, "(名義人)持分");
const genericNotes = (notes: string[]) => (notes.length ? [`謄本に目で確かめてほしい点があります(${notes.length}件)。謄本を開いて確認してください。`] : []);

/** 甲区を読めない謄本は判定できない(自動の項目は出さない)。 */
const readable = (s: DealRegistryState): s is Extract<DealRegistryState, { status: "ok" }> => s.status === "ok" && s.summary.hasKouku;

/** 画面に出す形。権利者名・注記・目的の名前は「所有者の閲覧」もある人だけ。債務者・今の所有者は出さない。 */
export function registryRightsView(s: DealRegistryState, o: { showNames: boolean }): RegistryRightsView {
  if (s.status === "none") return { status: "none" };
  if (!readable(s)) return { status: "unreadable" };
  return {
    status: "ok",
    attachmentCreatedAt: s.attachmentCreatedAt,
    activeRights: s.summary.activeRights.map((r) => ({
      rank: r.rank, purpose: o.showNames ? r.purpose : maskPurpose(r.purpose), amount: r.amount, holder: o.showNames ? r.holder : null,
    })),
    cautions: s.summary.cautions.map((c) => ({ section: c.section, rank: c.rank, purpose: o.showNames ? c.purpose : maskPurpose(c.purpose) })),
    notes: o.showNames ? [...s.summary.notes] : genericNotes(s.summary.notes),
  };
}

/** 画面に出す形(土地・建物ごとのときは、1通ずつ registryRightsView を通す)。 */
export function registryResultView(s: DealRegistryResult, o: { showNames: boolean }): RegistryRightsResultView {
  if (s.status !== "parts") return registryRightsView(s, o);
  return { status: "parts", parts: s.parts.map((p) => ({ side: p.side, view: registryRightsView(p.state, o) })), gap: s.gap };
}

export const REGISTRY_UNREADABLE_NOTE = "謄本を確認してください(登記の現況を判定できませんでした)";

/** 書類確認書に使うもの(名前は入れない): 残っている乙区の権利の件数と、頭に出す注意の1行。 */
export function registryDocInfo(s: DealRegistryState): { activeRights: number; caution: string | null } {
  if (s.status === "none") return { activeRights: 0, caution: null };
  if (!readable(s)) return { activeRights: 0, caution: REGISTRY_UNREADABLE_NOTE };
  const parts = [
    ...(s.summary.cautions.length ? [`${s.summary.cautions.map((c) => `${c.section} ${c.rank}番 ${maskPurpose(c.purpose)}`).join("・")}が残っています。`] : []),
    ...genericNotes(s.summary.notes),
  ];
  return { activeRights: s.summary.activeRights.length, caution: parts.length ? parts.join("/ ") : null };
}
