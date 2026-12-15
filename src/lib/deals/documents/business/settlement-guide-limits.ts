/**
 * 残金決済のご案内を1ページに収めるための上限(2026-12-15 発注者「2ページにはしない」)。画面とサーバーで同じ値を使う。
 * 測った値(見本の取引・本番と同じ書体): 売主様あては諸費用14行まで・持ち物24行まで1ページ。
 */
export const SELLER_COST_ROWS_MAX = 14;
export const BELONGINGS_LINES_MAX = 24;

/** 1行に1つの欄の行の数(空の行は数えない)。 */
export const lineCount = (s: string | null | undefined) => (s ?? "").split("\n").filter((x) => x.trim() !== "").length;
