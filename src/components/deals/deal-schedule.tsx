"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { ChevronDown, ChevronRight, FileText, ListChecks, Plus } from "lucide-react";
import { CollapsePanel } from "@/components/ui/collapse-panel";
import { useFreshIds } from "@/components/ui/row-presence";
import { useInlineInput } from "@/components/ui/inline-edit-cell";
import { useRememberedOpen } from "@/hooks/use-remembered-open";
import { Button } from "@/components/ui/button";
import { SelectBox, inputCls } from "@/components/deals/form-parts";
import { dealsApi, errorText, type UserOption } from "@/lib/deals/client";
import {
  COMPLETION_HINTS, MORTGAGE_UNKNOWN_NOTE, PRE_INTRODUCTION_NOTE, SCHEDULE_GROUPS, SCHEDULE_LIMITS, addYmdDays, scheduleBadge, scheduleGroupOf, type ScheduleGroup,
} from "@/lib/deals/schedule";
import type { ScheduleItemView } from "@/lib/deals/schedule-sync";
import { DOC_LINK_ROLE_LABELS } from "@/lib/deals/doc-links/constants";
import type { DocProgress } from "@/lib/deals/doc-links/staff-store";
import { formatJstDateTime } from "@/lib/deals/datetime";
import type { RequestDraftCopyView } from "@/lib/deals/request-drafts/store";
import { RequestDraftDialog } from "@/components/deals/deal-request-draft";

const BADGE_CLS = {
  done: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  muted: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300",
  overdue: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  soon: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  normal: "bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
} as const;

export type ScheduleActions = {
  onUpdate: (itemId: string, body: Record<string, unknown>) => void;
  onCompletePre: () => void;
  onOpenDraft?: (item: ScheduleItemView) => void;
  busy?: boolean;
};

const openItem = (i: ScheduleItemView) => !i.completed && !i.excluded;

function ItemRow({ item, today, users, actions, fresh = false, justDone = false, dueSaved = false }: { item: ScheduleItemView; today: string; users: UserOption[]; actions: ScheduleActions; fresh?: boolean; justDone?: boolean; dueSaved?: boolean }) {
  const badge = scheduleBadge(item, today);
  // P6(M66): 期限は Enter で保存・Esc で元に戻す(そのあと離れても保存しない)。変換中の Enter は保存しない。
  const dueKeys = useInlineInput({ original: item.dueDate, onSave: (v) => actions.onUpdate(item.id, { dueDate: v }) });
  // 担当が退職などで選択肢に無くても、今の名前を出す。
  const options = users.map((u) => ({ value: u.id, label: u.name }));
  if (item.assigneeId && !users.some((u) => u.id === item.assigneeId)) options.unshift({ value: item.assigneeId, label: item.assigneeName ?? "(担当)" });
  const notes = [
    item.mortgageUnknown && openItem(item) ? MORTGAGE_UNKNOWN_NOTE : null,
    item.preIntroduction && openItem(item) ? PRE_INTRODUCTION_NOTE : null,
    item.completionHint && openItem(item) ? COMPLETION_HINTS[item.completionHint] : null,
  ].filter((n): n is string => !!n);
  return (
    <li data-schedule-item={item.id} data-pm-row-in={fresh ? "" : undefined} className="grid items-center gap-2 py-2 sm:grid-cols-[1fr_9rem_10rem_auto]">
      <div className="min-w-0 space-y-0.5">
        <label className="flex items-start gap-2">
          <input
            type="checkbox" className="mt-1" checked={item.completed} disabled={item.excluded || actions.busy} aria-label={`${item.label}を完了にする`}
            data-pm-done-in={justDone ? "" : undefined}
            onChange={(e) => actions.onUpdate(item.id, { completed: e.target.checked })}
          />
          <span className={item.completed || item.excluded ? "text-gray-500 line-through dark:text-gray-400" : "text-gray-900 dark:text-gray-100"}>{item.label}</span>
        </label>
        <p className="flex flex-wrap items-center gap-1.5 pl-5 text-xs">
          <span className={`rounded px-1.5 py-0.5 font-medium ${BADGE_CLS[badge.tone]}`}>{badge.text}</span>
          {item.autoCompleted && item.completed && <span className="text-gray-500 dark:text-gray-400">自動で完了</span>}
          {item.isManual && <span className="text-gray-500 dark:text-gray-400">手入力</span>}
          {item.dueManual && !item.isManual && <span className="text-gray-500 dark:text-gray-400">期限を手で変更</span>}
        </p>
        {notes.map((n) => <p key={n} className="pl-5 text-xs text-amber-800 dark:text-amber-300">{n}</p>)}
        {!!item.requestTemplates && !item.excluded && actions.onOpenDraft && (
          <p className="pl-5">
            <Button variant="ghost" size="sm" onClick={() => actions.onOpenDraft?.(item)}>
              <FileText className="h-4 w-4" />
              依頼文を作る
            </Button>
          </p>
        )}
      </div>
      <input
        key={item.dueDate} type="date" defaultValue={item.dueDate} aria-label={`${item.label}の期限`} className={inputCls} disabled={actions.busy || item.completed}
        data-pm-saved={dueSaved ? "" : undefined}
        onKeyDown={dueKeys.onKeyDown} onInput={dueKeys.onInput} onBlur={dueKeys.onBlur}
      />
      <SelectBox
        label="担当" value={item.assigneeId ?? ""} options={options} allowEmpty={!item.assigneeId} disabled={actions.busy || item.completed}
        onChange={(v) => { if (v) actions.onUpdate(item.id, { assigneeId: v }); }}
      />
      {item.completed ? <span /> : item.excluded ? (
        <Button variant="ghost" size="sm" disabled={actions.busy} onClick={() => actions.onUpdate(item.id, { excluded: false })}>戻す</Button>
      ) : (
        <Button variant="ghost" size="sm" disabled={actions.busy} onClick={() => actions.onUpdate(item.id, { excluded: true })}>対象外にする</Button>
      )}
    </li>
  );
}

/** 時期ごとの「完了の数/項目の数」。この時期で完了が増えたときだけ数を弾ませる(視差効果を減らす人には動かさない)。 */
function GroupCount({ rows, justDone }: { rows: readonly ScheduleItemView[]; justDone: ReadonlySet<string> }) {
  const doneN = rows.filter((r) => r.completed).length;
  const bumped = rows.some((r) => justDone.has(r.id));
  return (
    <span
      key={bumped ? `bump-${doneN}` : "still"}
      data-pm-group-count
      className={`inline-block rounded px-1 font-medium tabular-nums ${
        doneN === rows.length ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300"
      } ${bumped ? "animate-pm-pop motion-reduce:animate-none" : ""}`}
    >
      {doneN}/{rows.length}
      <span className="sr-only">件完了</span>
    </span>
  );
}

/** 「決済までの段取り」の見た目。時期ごとにまとめ、期限超過・あと何日・完了が分かるようにする。 */
export function DealScheduleView({
  items, today, settlementDate, users, actions, addForm, docProgress = [], requestDraftCopies = [],
}: {
  docProgress?: DocProgress[];
  requestDraftCopies?: RequestDraftCopyView[];
  items: ScheduleItemView[];
  today: string;
  settlementDate: string | null;
  users: UserOption[];
  actions: ScheduleActions;
  addForm?: React.ReactNode;
}) {
  const open = items.filter(openItem);
  const overdue = open.filter((i) => i.dueDate < today && !i.preIntroduction).length;
  const pre = open.filter((i) => i.preIntroduction).length;
  const done = items.filter((i) => i.completed).length;
  const active = items.filter((i) => !i.excluded);
  // 期限が近い(導入前の項目がある・7日以内)かは、初めだけ決める(完了を押して超過が0件になっても、作業中に閉じない)。
  // 画面の動きの改善 P1b(M18・2026-12-20 発注者決定): 期限が近い時期は必ず開く。それ以外は、前に開け閉めしたとおり
  //   (この端末に覚える・鍵は決まった名前だけで、取引の ID などは入れない=どの取引でも同じ)。
  const [nearDue] = useState(() => pre > 0 || open.some((i) => i.dueDate <= addYmdDays(today, 7)));
  const [remembered, setRemembered] = useRememberedOpen("deal-schedule", false);
  const [manual, setManual] = useState<boolean | null>(null);
  const isOpen = manual ?? (nearDue || remembered);
  const toggle = () => {
    const next = !isOpen;
    setManual(next);
    setRemembered(next);
  };
  const panelId = useId();
  // 画面の動きの改善 P3-3(M19): 足した段取り(読み直して初めて出た行)を一瞬色付けする。初めて出したときは光らせない。
  //   段取りは消さない(対象外へ移すだけ=同じ行)ので、縮めて消す動きは無い。
  const freshIds = useFreshIds(items.map((i) => i.id));
  // 画面の動きの改善 P5-1(M07): 完了になった項目のチェックを小さく弾ませる(0.16秒)。保存して読み直したあと=本当に完了に
  //   なってから。初めて出したときは弾ませない。時期ごとの見出しに「完了の数/項目の数」を出し、増えたら数を弾ませる。
  // P6(M66): 期限が変わった行(保存して読み直したあと)の期限の欄を一瞬光らせる。新しく足した行・初めて出したときは光らせない。
  const dueFresh = useFreshIds(items.map((i) => `${i.id}:${i.dueDate}`));
  const dueSaved = (i: ScheduleItemView) => dueFresh.has(`${i.id}:${i.dueDate}`) && !freshIds.has(i.id);
  const justDone = useFreshIds(items.filter((i) => i.completed && !i.excluded).map((i) => i.id));
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  const excluded = items.filter((i) => i.excluded);
  const groups = (Object.keys(SCHEDULE_GROUPS) as ScheduleGroup[])
    .map((g) => ({ g, rows: active.filter((i) => scheduleGroupOf(i, settlementDate) === g) }))
    .filter((x) => x.rows.length > 0);
  return (
    <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-800 dark:bg-gray-900">
      {/* data-ui=raw: 欄の開閉の見出し(幅いっぱいの行・ボタンの形ではない) */}
      <button
        data-ui="raw"
        type="button"
        onClick={toggle}
        aria-expanded={isOpen}
        aria-controls={panelId}
        className="flex w-full cursor-pointer flex-wrap items-center gap-2 text-left font-semibold text-gray-800 dark:text-gray-200"
      >
        <Chevron className="h-4 w-4 text-gray-400" aria-hidden="true" />
        <ListChecks className="h-4 w-4" aria-hidden="true" />
        決済までの段取り
        {items.length > 0 ? (
          <span className="text-xs font-normal text-gray-600 dark:text-gray-400">
            完了 {done}/{active.length}件{overdue > 0 ? `・期限超過 ${overdue}件` : ""}
          </span>
        ) : null}
      </button>
      <CollapsePanel open={isOpen} id={panelId}>
      {items.length === 0 && (
        <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">契約日か決済日を入れると、段取りを作ります。</p>
      )}
      {docProgress.map((p, i) => {
        const who = `${DOC_LINK_ROLE_LABELS[p.partyRole]}${p.partyName ? ` ${p.partyName}` : ""}`;
        return p.received === p.total ? (
          <p key={i} className="mt-2 rounded-md border border-green-200 bg-green-50 px-2 py-1.5 text-xs text-green-900 dark:border-green-900 dark:bg-green-950 dark:text-green-200">
            {who}:必要な書類がすべて受領になりました({p.received}/{p.total})
          </p>
        ) : (
          <p key={i} className="mt-2 text-xs text-gray-600 dark:text-gray-400">{who}:提出書類の受領 {p.received}/{p.total}</p>
        );
      })}
      {pre > 0 && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <span>段取りを作る前に期限が過ぎていた項目が{pre}件あります。{PRE_INTRODUCTION_NOTE}。</span>
          <Button variant="secondary" size="sm" disabled={actions.busy} onClick={actions.onCompletePre}>導入前の項目をまとめて完了にする</Button>
        </div>
      )}
      {groups.map(({ g, rows }) => (
        <section key={g} className="mt-3">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 dark:text-gray-400">
            {SCHEDULE_GROUPS[g]}
            <GroupCount rows={rows} justDone={justDone} />
          </h3>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {rows.map((i) => <ItemRow key={i.id} item={i} today={today} users={users} actions={actions} fresh={freshIds.has(i.id)} justDone={justDone.has(i.id)} dueSaved={dueSaved(i)} />)}
          </ul>
        </section>
      ))}
      {excluded.length > 0 && (
        <section className="mt-3">
          <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400">対象外</h3>
          <ul className="divide-y divide-gray-100 dark:divide-gray-800">
            {excluded.map((i) => <ItemRow key={i.id} item={i} today={today} users={users} actions={actions} fresh={freshIds.has(i.id)} />)}
          </ul>
        </section>
      )}
      {addForm}
      {requestDraftCopies.length > 0 && (
        <section className="mt-3 border-t border-gray-100 pt-3 dark:border-gray-800">
          <h3 className="text-xs font-semibold text-gray-500 dark:text-gray-400">依頼文のコピー履歴</h3>
          <ul className="mt-1 space-y-0.5 text-xs text-gray-600 dark:text-gray-400">
            {requestDraftCopies.map((c, i) => <li key={i}>{formatJstDateTime(c.at)} {c.userName ?? "(不明)"} {c.templateLabel}</li>)}
          </ul>
        </section>
      )}
      </CollapsePanel>
    </div>
  );
}

function AddItemForm({ today, users, defaultAssignee, busy, onAdd }: {
  today: string; users: UserOption[]; defaultAssignee: string | null; busy: boolean; onAdd: (body: { label: string; dueDate: string; assigneeId: string | null }) => Promise<boolean>;
}) {
  const [label, setLabel] = useState("");
  const [dueDate, setDueDate] = useState(today);
  const [assigneeId, setAssigneeId] = useState(defaultAssignee ?? "");
  const submit = async () => {
    if (!label.trim() || !dueDate) return;
    if (await onAdd({ label: label.trim(), dueDate, assigneeId: assigneeId || null })) setLabel("");
  };
  return (
    <div className="mt-3 grid items-center gap-2 border-t border-gray-100 pt-3 sm:grid-cols-[1fr_9rem_10rem_auto] dark:border-gray-800">
      <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={SCHEDULE_LIMITS.label} aria-label="足す作業名" placeholder="足す作業名" className={inputCls} />
      <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} aria-label="足す作業の期限" className={inputCls} />
      <SelectBox label="担当" value={assigneeId} onChange={setAssigneeId} options={users.map((u) => ({ value: u.id, label: u.name }))} allowEmpty />
      <Button variant="secondary" size="sm" disabled={busy || !label.trim() || !dueDate} onClick={() => void submit()}>
        <Plus className="h-4 w-4" />
        足す
      </Button>
    </div>
  );
}

/** 読んで出す。取引の保存・書類の発行で読み直す。 */
/** 「決済・引渡し」を完了にしたときの、取引の状態の知らせ(2026-11-20 発注者「完了になったら状態を決済完了に自動変更」)。 */
export function settleNoticeText(dealStatus: string | undefined): string | null {
  if (dealStatus === "settled") return "取引の状態を「決済完了」にしました。";
  if (dealStatus === "forbidden") return "取引の状態は変えていません(状態を変えられるのは管理者と担当者だけです)。";
  if (dealStatus === "conflict") return "ほかの人が同時に取引を更新したため、取引の状態は変えていません。基本タブで「決済完了」にしてください。";
  return null;
}

export function DealSchedule({ dealId, users, defaultAssignee, revision, onDealStatusChanged }: {
  dealId: string; users: UserOption[]; defaultAssignee: string | null; revision: string;
  /** 「決済・引渡し」の完了で取引の状態が決済完了になった(画面の取引を読み直す)。 */
  onDealStatusChanged?: (r: { caseStatusNotChanged: boolean }) => void;
}) {
  const [data, setData] = useState<{ items: ScheduleItemView[]; today: string; settlementDate: string | null; docProgress: DocProgress[]; requestDraftCopies: RequestDraftCopyView[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draftItem, setDraftItem] = useState<ScheduleItemView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await dealsApi.schedule(dealId);
    setData(res);
    setError(null);
  }, [dealId]);

  useEffect(() => {
    let alive = true;
    dealsApi.schedule(dealId)
      .then((res) => { if (alive) { setData(res); setError(null); } })
      .catch((e) => { if (alive) setError(errorText(e)); });
    return () => { alive = false; };
  }, [dealId, revision]);

  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!data) return error ? <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p> : null;
  return (
    <div className="space-y-1">
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      {notice && <p className="text-sm text-gray-700 dark:text-gray-300" role="status">{notice}</p>}
      <DealScheduleView
        items={data.items} today={data.today} settlementDate={data.settlementDate} users={users} docProgress={data.docProgress} requestDraftCopies={data.requestDraftCopies}
        actions={{
          busy,
          onOpenDraft: setDraftItem,
          onUpdate: (itemId, body) => void run(async () => {
            setNotice(null);
            const r = await dealsApi.updateScheduleItem(dealId, itemId, body);
            setNotice(settleNoticeText(r.dealStatus));
            if (r.dealStatus === "settled") onDealStatusChanged?.({ caseStatusNotChanged: r.caseStatusNotChanged === true });
          }),
          onCompletePre: () => void run(() => dealsApi.completePreScheduleItems(dealId)),
        }}
        addForm={
          <AddItemForm
            today={data.today} users={users} defaultAssignee={defaultAssignee} busy={busy}
            onAdd={(body) => run(() => dealsApi.addScheduleItem(dealId, body))}
          />
        }
      />
      {draftItem && (
        <RequestDraftDialog
          dealId={dealId} itemId={draftItem.id} itemLabel={draftItem.label} onClose={() => setDraftItem(null)}
          onCopied={() => { load().catch(() => {}); }}
        />
      )}
    </div>
  );
}
