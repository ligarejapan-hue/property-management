/**
 * 添付の「謄本に移す」「通常に戻す」(2026-12-14 発注者・12-15 案a)。
 *
 * - 通常の添付に入った謄本 PDF を、謄本(type registry)へ移す。
 * - 戻せるのは「謄本に移す」で移したものだけ(案A)。有料取得の謄本・最初から謄本で入れたものは戻せない。
 *   見分けは操作の記録(audit_logs の attachment_type_change)=移すときに同じ取引の中で書く
 *   (writeAuditLog は取引の外で失敗を握りつぶすので、見分けの印には使わない)。
 * - 登記状況(案a): 戻して物件の謄本が0件になったとき、移したときに自動で取得済に上げていて、
 *   そのあとだれも変えていない場合だけ未確認へ戻す。それ以外は下げない。
 * ⚠記録の detail は操作・ID・真偽だけ(ファイル名・所有者名・本文は入れない)。
 */

export const ATTACHMENT_TYPE_CHANGE_ACTION = "attachment_type_change";

export type AttachmentMoveDirection = "registry" | "general";

export interface TypeChangeRecord {
  to: AttachmentMoveDirection;
  /** 移したときに登記状況を自動で取得済に上げたか */
  statusRaised: boolean;
  /** 上げたときの変更履歴の行(上げていなければ null) */
  statusChangeLogId: string | null;
}

/** 監査の detail から、移した・戻した記録を読む。形が違えば null。 */
export function parseTypeChangeDetail(detail: unknown): TypeChangeRecord | null {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  if (d.to !== "registry" && d.to !== "general") return null;
  return {
    to: d.to,
    statusRaised: d.statusRaised === true,
    statusChangeLogId: typeof d.statusChangeLogId === "string" ? d.statusChangeLogId : null,
  };
}

export interface TypeChangeAuditReader {
  auditLog: {
    findMany: (args: {
      where: { action: string; targetTable: string; targetId: { in: string[] } };
      orderBy: Array<{ createdAt: "desc" } | { id: "desc" }>;
      select: { targetId: true; detail: true };
    }) => Promise<Array<{ targetId: string | null; detail: unknown }>>;
  };
}

/** 添付ごとの、いちばん新しい「移した・戻した」記録。 */
export async function latestTypeChanges(
  db: TypeChangeAuditReader,
  attachmentIds: string[],
): Promise<Map<string, TypeChangeRecord>> {
  const out = new Map<string, TypeChangeRecord>();
  if (attachmentIds.length === 0) return out;
  const rows = await db.auditLog.findMany({
    where: { action: ATTACHMENT_TYPE_CHANGE_ACTION, targetTable: "attachments", targetId: { in: attachmentIds } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { targetId: true, detail: true },
  });
  for (const row of rows) {
    if (!row.targetId || out.has(row.targetId)) continue;
    const rec = parseTypeChangeDetail(row.detail);
    if (rec) out.set(row.targetId, rec);
  }
  return out;
}

/** 「通常に戻す」を出してよいか=いちばん新しい記録が「謄本に移した」。 */
export function isMovedFromGeneral(latest: TypeChangeRecord | null | undefined): boolean {
  return latest?.to === "registry";
}

/**
 * 戻したあと、登記状況を未確認へ戻すか(案a・純関数)。次が全部そろったときだけ true。
 * - いまの登記状況が取得済
 * - 戻したあとの謄本が0件
 * - 物件の登記状況の変更履歴のいちばん新しい行が、「謄本に移す」で自動で上げた行のどれか
 *   (=そのあとだれも変えていない。人が直した・取得で変わったなら新しい行がある)
 */
export function decideStatusRevert(args: {
  registryStatus: string;
  registryCountAfter: number;
  latestStatusLog: { id: string; source: string; newValue: string | null } | null;
  raisedLogIds: ReadonlySet<string>;
}): boolean {
  if (args.registryStatus !== "obtained") return false;
  if (args.registryCountAfter !== 0) return false;
  const log = args.latestStatusLog;
  if (!log || log.source !== "auto" || log.newValue !== "obtained") return false;
  return args.raisedLogIds.has(log.id);
}
