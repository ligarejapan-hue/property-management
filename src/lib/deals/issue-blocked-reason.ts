/**
 * 画面の動きの改善 P1b(M50): 書類の「発行する」が押せない理由と、直す場所(欄の id)。
 *
 * 押せない条件そのものは今までどおり business-docs-section.tsx が決める。ここは「どれで押せないか」を
 * 1つ選んで、短い文と直す場所を返すだけ(条件を足したり変えたりしない)。
 * ⚠文は画面に今ある言い方に合わせ、入力の中身(名前・住所など)は入れない。
 */
export const ISSUE_TARGET = {
  blocking: "doc-issue-blocking",
  exempt: "doc-issue-exempt",
  kind: "doc-issue-kind",
  matters: "doc-issue-matters",
  keys: "doc-issue-keys",
  costs: "doc-issue-costs",
  fee: "doc-issue-fee",
  belongings: "doc-issue-belongings",
} as const;

export interface IssueBlockInput {
  /** 取引の画面で入れないと出せないもの(doc.blocking)。 */
  blocking: number;
  needsDecision: boolean;
  needsKind: boolean;
  /** 委任状で、委任する事項が1つも無い。 */
  noMatters: boolean;
  /** 鍵受領書で、書きかけの行がある。 */
  keysIncomplete: boolean;
  /** 残金決済のご案内(売主様)で、書きかけの諸費用の行がある。 */
  costsIncomplete: boolean;
  /** 残金決済のご案内(買主様)で、登記費用の金額が読めない。 */
  feeInvalid: boolean;
  /** 1ページに収まらない(行が多すぎる)ときの文。先頭が諸費用なら costs。 */
  tooMany: string[];
  tooManyIsCosts: boolean;
}

export interface IssueBlockedReason {
  reason: string;
  target: string;
}

/** 押せない理由を1つ(上から順に先に直すもの)。押せるなら null。 */
export function issueBlockedReason(i: IssueBlockInput): IssueBlockedReason | null {
  if (i.blocking > 0) return { reason: "取引の画面で入れる項目が足りません(上の赤い知らせ)", target: ISSUE_TARGET.blocking };
  if (i.needsDecision) return { reason: "印紙の欄で、非課税か課税かを選んでください", target: ISSUE_TARGET.exempt };
  if (i.needsKind) return { reason: "種類を選んでください", target: ISSUE_TARGET.kind };
  if (i.noMatters) return { reason: "委任する事項を1つ以上選ぶか、そのほかの事項を書いてください", target: ISSUE_TARGET.matters };
  if (i.keysIncomplete) return { reason: "鍵の行に書きかけがあります(番号・種類と本数をそろえてください)", target: ISSUE_TARGET.keys };
  if (i.costsIncomplete) return { reason: "諸費用の行に書きかけがあります(名前と金額をそろえてください)", target: ISSUE_TARGET.costs };
  if (i.feeInvalid) return { reason: "登記費用の金額を確かめてください(数字だけ)", target: ISSUE_TARGET.fee };
  if (i.tooMany.length > 0) {
    return { reason: i.tooMany[0], target: i.tooManyIsCosts ? ISSUE_TARGET.costs : ISSUE_TARGET.belongings };
  }
  return null;
}
