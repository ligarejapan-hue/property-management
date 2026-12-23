/**
 * 通知 段階2の件数の窓口(`GET /api/notifications/summary`)の中身(設計書 §5.1)。
 *
 * - 返すのは件数・不透明な値・時刻だけ。物件名・住所・申込者名などの PII は返さない。
 * - 区分ごとに、今の一覧と**同じ権限判定**を使う(新しい規則を作らない・設計書 §9)。
 *   見られない区分は null。
 */
import prisma from "@/lib/prisma";
import { ApiError } from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { propertyRecordScopeFilter } from "@/lib/property-record-guard";
import { canAccessPropertyRecord } from "@/lib/property-access";
import { checkSaleDmAccessFor } from "@/lib/sale-dm-letter/route-guard";
import { recomputeCounts } from "@/lib/registry-fetch/bulk/jobs";
import {
  BOUNDARY_UUID,
  decodeEventCursor,
  encodeEventCursor,
  seenKey,
  type CursorKind,
  type EventCursor,
  type NotificationKeys,
} from "./opaque";
import {
  AFTER_CURSOR_LIMIT,
  REREAD_PAGE,
  advanceCursor,
  afterCursorWhere,
  pageAfterWhere,
  rereadWhere,
} from "./event-cursor";
import { isTimedNextAction, jstDateToDbDate, jstToday, nextActionDeadline, nextActionReminderSlot } from "./reminder-schedule";
import { DRIVE_CONNECTION_ID } from "@/lib/drive/connection";
import { driveAlertParts } from "@/lib/drive/failure-alert";
import { addYmdDays, jstMorningSendAt, scheduleNoticeSlot } from "@/lib/deals/schedule";
import { propertyVisibilityScopeWhere } from "@/lib/property-list-query";
import { findMissingRegistryOwnerReviewPerm } from "@/lib/registry-owner-check/permissions";

type PermissionList = Parameters<typeof hasPermission>[0];

export interface SummarySession {
  id: string;
  role: string;
}

export interface NextActionSummary {
  today: number;
  overdue: number;
  /**
   * dueTime = 時刻ありで「期限の5分前」の回(slot 0)のときだけ、その時刻("HH:MM")。
   * 画面は「15:00 の次回対応が1件あります」と出す(設計書 §2 N5)。時刻は PII ではない。
   */
  reminders: Array<{ key: string; slot: number; dueTime?: string }>;
}

export interface InquirySummary {
  open: number;
  /** 新着の見た印。通知を受け取る設定(inquiryNotifyEnabled)の人にだけ返す。 */
  newKeys: string[] | null;
  cursor: string | null;
  cursorAt: number | null;
  initialSeenKeys?: string[];
}

export interface RegistryJobSummary {
  completed: Array<{ key: string; href: string; done: number; failed: number; skipped: number; chargedButFailed: number }>;
  cursor: string;
  cursorAt: number;
  initialSeenKeys?: string[];
}

export interface DriveSyncSummary {
  /** 見回りが続けて失敗しているときだけ。回数は管理画面と同じ数え方。 */
  alert: { key: string; failures: number } | null;
}

export interface DealScheduleSummary {
  today: number;
  tomorrow: number;
  overdue: number;
  /** 朝9時を過ぎたら、項目・期限・対象・日ごとの印。 */
  reminders: Array<{ key: string }>;
}

/** お客様から届いて、まだ受領・差し戻しをしていない書類の数(サイドバーの「取引」の丸・M06 2026-12-24)。 */
export interface DealDocReviewSummary {
  submitted: number;
}

/** 謄本の名義の確認で、まだ判断していない食い違いの数(サイドバーの「謄本の名義の確認」の丸・M06)。 */
export interface OwnerCheckSummary {
  mismatch: number;
}

export interface NotificationSummary {
  nextActions: NextActionSummary | null;
  inquiries: InquirySummary | null;
  registryJobs: RegistryJobSummary | null;
  driveSync: DriveSyncSummary | null;
  dealSchedule: DealScheduleSummary | null;
  dealDocReview: DealDocReviewSummary | null;
  ownerCheck: OwnerCheckSummary | null;
}

export interface SummaryInput {
  session: SummarySession;
  permissions: PermissionList;
  inquiryCursor: string | null;
  registryCursor: string | null;
  now: Date;
  keys: NotificationKeys;
}

const DAY = 24 * 60 * 60 * 1000;

/** 読めないカーソルの区分ごとのエラーコード(画面はこれを見て、その区分だけ初回からやり直す)。 */
export const BAD_CURSOR_CODE: Record<CursorKind, string> = {
  inquiry: "BAD_INQUIRY_CURSOR",
  registry_job: "BAD_REGISTRY_CURSOR",
};

export async function buildNotificationSummary(input: SummaryInput): Promise<NotificationSummary> {
  const [nextActions, inquiries, registryJobs, driveSync, dealSchedule, dealDocReview, ownerCheck] = await Promise.all([
    nextActionSummary(input),
    inquirySummary(input),
    registryJobSummary(input),
    driveSyncSummary(input),
    dealScheduleSummary(input),
    dealDocReviewSummary(input),
    ownerCheckSummary(input),
  ]);
  return { nextActions, inquiries, registryJobs, driveSync, dealSchedule, dealDocReview, ownerCheck };
}

// ---------- 次回対応(N4) ----------

async function nextActionSummary({ session, permissions, now, keys }: SummaryInput): Promise<NextActionSummary | null> {
  // 次回対応 API(GET /api/properties/[id]/next-actions)と同じ2段: property:read + 物件の担当範囲。
  if (!hasPermission(permissions, "property", "read")) return null;
  const scope = propertyRecordScopeFilter(session);
  const base = { assignedTo: session.id, isCompleted: false, ...(scope ? { property: scope } : {}) };
  const today = jstToday(now);
  const todayDb = jstDateToDbDate(today);
  // 知らせは期限(予定日の 9:00)から1週間で止まるので、8日前より古い予定日は回の計算に要らない。
  const oldest = new Date(todayDb.getTime() - 8 * DAY);
  const [todayCount, overdueCount, recent] = await Promise.all([
    prisma.nextAction.count({ where: { ...base, scheduledAt: todayDb } }),
    prisma.nextAction.count({ where: { ...base, scheduledAt: { lt: todayDb } } }),
    prisma.nextAction.findMany({
      // 上限は明日まで: 時刻ありで 0:00〜0:04 の予定は、最初の回(5分前)が前日の夜に来るため
      // (今日までだと日付が変わるまで読まれず、5分前の知らせを落とす・提出前レビュー)。
      // まだ回が来ていない行は nextActionReminderSlot が null を返すので、広げても出過ぎない。
      where: { ...base, scheduledAt: { gte: oldest, lte: new Date(todayDb.getTime() + DAY) } },
      select: { id: true, scheduledAt: true, scheduledTime: true, updatedAt: true, reminderRevAt: true },
      orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    }),
  ]);
  const reminders: NextActionSummary["reminders"] = [];
  for (const r of recent) {
    // 期限 T: 時刻ありは予定日＋時刻、時刻なしは予定日の 9:00(段階3・設計書 §7.4)。
    const deadline = nextActionDeadline(r.scheduledAt, r.scheduledTime);
    const slot = nextActionReminderSlot(deadline, now.getTime(), { timed: isTimedNextAction(r.scheduledTime) });
    if (slot === null) continue;
    // rev(担当と期限の版)は段階3から DB のトリガーが進める reminderRevAt(設計書 §5.2・§6)。
    // 既存行は updatedAt で埋めてあるので、段階2の値と一致する(反映の前後で同じ回が出直さない)。
    const rev = (r.reminderRevAt ?? r.updatedAt).toISOString();
    const timed = isTimedNextAction(r.scheduledTime);
    reminders.push({
      key: seenKey(keys, session.id, "next_action", [r.id, String(deadline), rev, String(slot)]),
      slot,
      ...(timed && slot === 0 ? { dueTime: r.scheduledTime as string } : {}),
    });
  }
  return { today: todayCount, overdue: overdueCount, reminders };
}

// ---------- 新着の読み出し(申込・謄本ジョブ共通) ----------

type EventField = "submittedAt" | "completedAt";
type FetchPage = (where: object, take: number) => Promise<Array<{ id: string; t: Date }>>;

interface EventRead {
  cursor: EventCursor;
  /** 新しく返す行(①カーソルより後+②読み直し)。初回は空。 */
  rows: Array<{ id: string; t: Date }>;
  /** 初回だけ: 読み直し範囲にすでにある行(画面は見た扱いにする)。 */
  initialSeen: Array<{ id: string; t: Date }> | null;
}

/** ②読み直しを100件ずつめくって全件読む(件数で打ち切らない・設計書 §5.1)。 */
async function readAll(fetchPage: FetchPage, field: EventField, where: object): Promise<Array<{ id: string; t: Date }>> {
  const out: Array<{ id: string; t: Date }> = [];
  let last: EventCursor | null = null;
  for (;;) {
    const page = await fetchPage({ AND: [where, pageAfterWhere(field, last)] }, REREAD_PAGE);
    out.push(...page);
    if (page.length < REREAD_PAGE) return out;
    const tail = page[page.length - 1];
    last = { t: tail.t, i: tail.id };
  }
}

async function readEvents(args: {
  fetchPage: FetchPage;
  field: EventField;
  baseWhere: object;
  cursorRaw: string | null;
  kind: CursorKind;
  session: SummarySession;
  keys: NotificationKeys;
  now: Date;
}): Promise<EventRead> {
  const { fetchPage, field, baseWhere, cursorRaw, kind, session, keys, now } = args;
  if (cursorRaw === null) {
    // 初回: サーバーの今と境界値 UUID。読み直し範囲にすでにある出来事は見た扱いにさせる(設計書 §5.2)。
    const c0: EventCursor = { t: now, i: BOUNDARY_UUID };
    const seen = await readAll(fetchPage, field, { AND: [baseWhere, rereadWhere(field, c0)] });
    return { cursor: c0, rows: [], initialSeen: seen };
  }
  const c = decodeEventCursor(keys, session.id, kind, cursorRaw);
  // 読めないカーソルは初期化とみなさない(その間の新着を取りこぼすため)。
  // どちらの区分のカーソルかをコードで返し、画面はその区分だけを捨てる(もう片方は正しい位置から
  // 続ける=その間の新着を見た扱いにしない・@codex #466 P2)。
  if (!c) throw new ApiError(400, "通知の位置が読めません", BAD_CURSOR_CODE[kind]);
  const [after, reread] = await Promise.all([
    fetchPage({ AND: [baseWhere, afterCursorWhere(field, c)] }, AFTER_CURSOR_LIMIT),
    readAll(fetchPage, field, { AND: [baseWhere, rereadWhere(field, c)] }),
  ]);
  const next = advanceCursor(c, after.map((r) => ({ t: r.t, i: r.id })));
  return { cursor: next, rows: [...after, ...reread], initialSeen: null };
}

// ---------- 査定申込(N6) ----------

async function inquirySummary({ session, inquiryCursor, now, keys }: SummaryInput): Promise<InquirySummary | null> {
  // 申込一覧 API と同じ: requireSaleDmAccess と同一の条件(checkSaleDmAccessFor)+ field_staff は担当範囲。
  let access;
  try {
    access = await checkSaleDmAccessFor(session.id);
  } catch {
    return null;
  }
  if (!access.ok) return null;
  const scopeWhere =
    session.role === "field_staff"
      ? { draft: { property: { OR: [{ createdBy: session.id }, { assignedTo: session.id }] } } }
      : {};
  const [open, user] = await Promise.all([
    prisma.dmInquiry.count({ where: { ...scopeWhere, handleStatus: "open" } }),
    prisma.user.findUnique({ where: { id: session.id }, select: { isActive: true, inquiryNotifyEnabled: true } }),
  ]);
  // 新着の知らせは、メール通知と同じく管理者が通知 ON にした在籍中の人だけ(設計書 §2 N6)。
  if (!user?.isActive || !user.inquiryNotifyEnabled) {
    return { open, newKeys: null, cursor: null, cursorAt: null };
  }
  const fetchPage: FetchPage = async (where, take) => {
    const rows = await prisma.dmInquiry.findMany({
      where,
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
      take,
      select: { id: true, submittedAt: true },
    });
    return rows.map((r) => ({ id: r.id, t: r.submittedAt }));
  };
  const read = await readEvents({ fetchPage, field: "submittedAt", baseWhere: scopeWhere, cursorRaw: inquiryCursor, kind: "inquiry", session, keys, now });
  const key = (id: string) => seenKey(keys, session.id, "inquiry", [id]);
  return {
    open,
    newKeys: read.rows.map((r) => key(r.id)),
    cursor: encodeEventCursor(keys, session.id, "inquiry", read.cursor),
    cursorAt: read.cursor.t.getTime(),
    ...(read.initialSeen ? { initialSeenKeys: read.initialSeen.map((r) => key(r.id)) } : {}),
  };
}

// ---------- 謄本の一括取得の完了(N7) ----------

async function registryJobSummary({ session, permissions, registryCursor, now, keys }: SummaryInput): Promise<RegistryJobSummary | null> {
  // ジョブの画面・API と同じ権限(requireBulkSession: registry:auto_fetch + property:read)を今も
  // 持っている人だけ。作成者でも権限を外されたら出さない(@codex #466 P1)。
  if (!hasPermission(permissions, "registry", "auto_fetch") || !hasPermission(permissions, "property", "read")) return null;
  // ジョブは作成者本人だけ(getBulkJobProgress と同じ)。
  const baseWhere = { requestedById: session.id, status: "completed", completedAt: { not: null } };
  const fetchPage: FetchPage = async (where, take) => {
    const rows = await prisma.registryFetchJob.findMany({
      where,
      orderBy: [{ completedAt: "asc" }, { id: "asc" }],
      take,
      select: { id: true, completedAt: true },
    });
    return rows.filter((r) => r.completedAt !== null).map((r) => ({ id: r.id, t: r.completedAt as Date }));
  };
  const read = await readEvents({ fetchPage, field: "completedAt", baseWhere, cursorRaw: registryCursor, kind: "registry_job", session, keys, now });
  const key = (id: string) => seenKey(keys, session.id, "registry_job", [id]);
  const ids = [...new Set(read.rows.map((r) => r.id))];
  const completed: RegistryJobSummary["completed"] = [];
  if (ids.length > 0) {
    const items = await prisma.registryFetchJobItem.findMany({
      where: { jobId: { in: ids } },
      select: { jobId: true, status: true, property: { select: { createdBy: true, assignedTo: true } } },
    });
    for (const id of ids) {
      // 件数は今見られる物件の項目だけで数え直す(担当から外れた物件の結果を出さない・設計書 §5.1)。
      const visible = items.filter((it) => it.jobId === id && it.property !== null && canAccessPropertyRecord(session, it.property));
      if (visible.length === 0) continue;
      const c = recomputeCounts(visible);
      completed.push({
        key: key(id),
        href: `/properties/registry-fetch/${id}`,
        done: c.done,
        failed: c.failed,
        skipped: c.skipped,
        chargedButFailed: c.chargedButFailed,
      });
    }
  }
  return {
    completed,
    cursor: encodeEventCursor(keys, session.id, "registry_job", read.cursor),
    cursorAt: read.cursor.t.getTime(),
    ...(read.initialSeen ? { initialSeenKeys: read.initialSeen.map((r) => key(r.id)) } : {}),
  };
}

// ---------- 決済までの段取り(朝の通知と同じ対象) ----------

async function dealScheduleSummary({ session, permissions, now, keys }: SummaryInput): Promise<DealScheduleSummary | null> {
  if (!hasPermission(permissions, "deal", "read")) return null;
  const today = jstToday(now);
  const rows = await prisma.dealScheduleItem.findMany({
    where: {
      assigneeId: session.id, completedAt: null, excludedAt: null,
      dueDate: { lte: jstDateToDbDate(addYmdDays(today, 1)) },
      deal: { status: { not: "cancelled" } },
    },
    select: { id: true, dueDate: true, preIntroduction: true },
  });
  const counts = { today: 0, tomorrow: 0, overdue: 0 };
  const reminders: DealScheduleSummary["reminders"] = [];
  const morning = now.getTime() >= jstMorningSendAt(today);
  for (const r of rows) {
    const dueDate = r.dueDate.toISOString().slice(0, 10);
    const slot = scheduleNoticeSlot({ dueDate, completed: false, excluded: false, preIntroduction: r.preIntroduction }, today);
    if (!slot) continue;
    counts[slot] += 1;
    if (morning) reminders.push({ key: seenKey(keys, session.id, "deal_schedule", [r.id, dueDate, slot, today]) });
  }
  return { ...counts, reminders };
}

// ---------- 確認待ちの提出書類(M06・2026-12-24) ----------

async function dealDocReviewSummary({ permissions }: SummaryInput): Promise<DealDocReviewSummary | null> {
  // 取引の一覧と同じ権限(deal:read)。取引には担当の範囲の絞りが無い=全員同じ数。
  if (!hasPermission(permissions, "deal", "read")) return null;
  // ⚠止めたリンク・中止した取引の書類は数えない(確認の手が要らない)。期限切れのリンクで届いた分は数える。
  const submitted = await prisma.dealDocRequest.count({
    where: { status: "submitted", link: { revokedAt: null, deal: { status: { not: "cancelled" } } } },
  });
  return { submitted };
}

// ---------- 謄本の名義の確認の食い違い(M06・2026-12-24) ----------

async function ownerCheckSummary({ session, permissions }: SummaryInput): Promise<OwnerCheckSummary | null> {
  // 一覧(GET /api/registry-owner-checks)と同じ権限・同じ条件(現地担当は見られる物件だけ)。
  if (findMissingRegistryOwnerReviewPerm(permissions, "view")) return null;
  const scope = propertyVisibilityScopeWhere(session);
  const mismatch = await prisma.registryOwnerCheck.count({
    where: {
      result: "mismatch",
      decision: null,
      stale: false,
      property: { isArchived: false, ...(scope ? { AND: [scope] } : {}) },
    },
  });
  return { mismatch };
}

// ---------- ドライブの見回りが続けて失敗している(第2段b の続き) ----------

async function driveSyncSummary({ session, permissions, keys }: SummaryInput): Promise<DriveSyncSummary | null> {
  // ドライブ連携の画面・API と同じ権限(requireDriveAdmin: user_management:write)。
  if (!hasPermission(permissions, "user_management", "write")) return null;
  // ⚠エラー文・アカウントのメールは読まない(知らせは定型文だけ)。トークンは「つないでいるか」を見るだけ。
  const row = await prisma.driveConnection.findUnique({
    where: { id: DRIVE_CONNECTION_ID },
    select: { refreshTokenEnc: true, consecutiveFailures: true, connectedAt: true, lastSyncAt: true },
  });
  const parts = driveAlertParts(row);
  if (!parts || !row) return { alert: null };
  return { alert: { key: seenKey(keys, session.id, "drive_sync", parts), failures: row.consecutiveFailures } };
}
