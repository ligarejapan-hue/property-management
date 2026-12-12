// 物件一覧の「DM差込CSV出力」は、チェックした物件ではなく「今の検索条件の送付可 物件」を出す
// (サーバーが dmStatus=send / isArchived=false を強制・2026-12-13 発注者決定)。
// チェックが付いているときだけ、押したあとに対象の件数を数えて確かめる。
// 画面から切り離した純関数(数える・確かめるは引数で受け取る)=テストで振る舞いを固定する。

/**
 * 確かめの文。N は一覧と同じ数え方の物件の数=出力のときの自動の除外(郵送できる所有者がいない・拒否/宛先不明・
 * 業者名・2通目・自治体)の前の数なので、実際に出る物件はこれより少ないことがある。手紙の通数は共有者の住所でも変わる。
 */
export function dmCsvSelectionConfirmText(count: number): string {
  return `今の検索条件の送付可 物件${count}件が対象です（チェックした物件だけではありません。宛先の無い物件などは出力のときに自動で外します）。出力しますか？`;
}

/**
 * 件数を数える条件: 今の検索条件+送付可・1件だけ取って総数(pagination.total)を読む。
 * 一覧の API はアーカイブを外す(includeArchived を渡さない)=控えの作成と同じ範囲。
 */
export function dmCsvSendableCountParams(
  filters: Record<string, string>,
): Record<string, string> {
  return { ...filters, dmStatus: "send", page: "1", limit: "1" };
}

/** 一覧 API の応答から総数を読む。読めなければ投げる(数えられないまま出力しない)。 */
export function readListTotal(json: { pagination?: unknown }): number {
  const total = (json.pagination as { total?: unknown } | undefined)?.total;
  if (typeof total !== "number" || !Number.isFinite(total) || total < 0) {
    throw new Error("送付可の物件の件数を数えられませんでした");
  }
  return total;
}

/**
 * 出力に進んでよいか。チェックが無ければ確かめずに進む(今までどおり)。
 * チェックがあれば件数を数えて確かめる。やめたら false。数えるのに失敗したら投げる(呼び側でエラー表示)。
 */
export async function confirmDmCsvTargetIfSelected(opts: {
  selectedCount: number;
  filters: Record<string, string>;
  countSendable: (params: Record<string, string>) => Promise<number>;
  confirm: (message: string) => boolean;
}): Promise<boolean> {
  if (opts.selectedCount <= 0) return true;
  const count = await opts.countSendable(dmCsvSendableCountParams(opts.filters));
  return opts.confirm(dmCsvSelectionConfirmText(count));
}
