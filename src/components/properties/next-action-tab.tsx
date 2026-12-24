"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import {
  Plus,
  Check,
  Loader2,
  Calendar,
  Trash2,
  ClipboardList,
} from "lucide-react";
import {
  fetchNextActions as apiFetchNextActions,
  fetchUsers as apiFetchUsers,
  createNextAction,
  updateNextAction,
  deleteNextAction,
} from "@/lib/api-client";
import { jstToday, nextActionDeadline } from "@/lib/notifications/reminder-schedule";
import { Button } from "@/components/ui/button";
import { useNotices } from "@/components/notifications/notice-provider";
import { deferDelete, isPendingDelete, subscribePendingDeletes } from "@/lib/ui/deferred-delete";

/**
 * 期限切れか。時刻あり=予定日＋時刻(日本時間)を過ぎた、時刻なし=予定日が日本時間の今日より前。
 * (以前は予定日の UTC 0時=日本時間 9:00 で比べていたため、今日の予定が朝から期限切れに見えた)
 */
export function isNextActionOverdue(scheduledAt: string, scheduledTime: string | null | undefined, now: Date): boolean {
  const date = new Date(scheduledAt);
  if (scheduledTime) return nextActionDeadline(date, scheduledTime) < now.getTime();
  return date.toISOString().slice(0, 10) < jstToday(now);
}

interface ActionData {
  id: string;
  propertyId: string;
  content: string;
  actionType: string | null;
  scheduledAt: string;
  scheduledTime: string | null;
  isCompleted: boolean;
  completedAt: string | null;
  assignee: { id: string; name: string };
  creator: { id: string; name: string };
  createdAt: string;
}

export default function NextActionTab({
  propertyId,
}: {
  propertyId: string;
}) {
  const [actions, setActions] = useState<ActionData[]>([]);
  // 画面の動きの改善 M36: 消したあと5秒は取り消せる。消すのを待っている項目は画面の外の印で持つ
  //   (タブを移って戻っても出さない・@codex #902 P2)。この画面の印=自分が押したものかの見分け。
  const originRef = useRef({});
  const { toast } = useNotices();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [showForm, setShowForm] = useState(false);

  const fetchActions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const json = await apiFetchNextActions(propertyId, showCompleted);
      setActions((json.data as ActionData[]).filter((a) => !isPendingDelete(`next_action:${a.id}`)));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "アクション取得に失敗しました",
      );
    } finally {
      setLoading(false);
    }
  }, [propertyId, showCompleted]);

  useEffect(() => {
    fetchActions();
  }, [fetchActions]);

  // 前の画面(タブを移る前)で消した項目を戻した・消せなかった → この画面に出すため読み直す。
  useEffect(
    () =>
      subscribePendingDeletes((key, outcome, origin) => {
        if (origin === originRef.current || !key.startsWith("next_action:") || outcome === "done") return;
        void fetchActions();
      }),
    [fetchActions],
  );

  const toggleComplete = async (action: ActionData) => {
    try {
      await updateNextAction(propertyId, action.id, { isCompleted: !action.isCompleted });
      fetchActions();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "更新に失敗しました",
      );
    }
  };

  // 画面の動きの改善 M36: 押したら画面から隠し、「元に戻す」の小窓が閉じたら(5秒)本当に消す。
  //   戻したら元の位置へ。消せなかったら戻して知らせる。タブを閉じるときはその場で消す(deferDelete)。
  const handleDeleteAction = (actionId: string) => {
    const index = actions.findIndex((a) => a.id === actionId);
    const action = actions[index];
    if (!action) return;
    setActions((prev) => prev.filter((a) => a.id !== actionId));
    const putBack = () => {
      setActions((prev) => {
        if (prev.some((a) => a.id === actionId)) return prev;
        const next = [...prev];
        next.splice(Math.min(index, next.length), 0, action);
        return next;
      });
    };
    deferDelete({
      key: `next_action:${actionId}`,
      origin: originRef.current,
      run: ({ keepalive }) => deleteNextAction(propertyId, actionId, { keepalive }),
      show: ({ onUndo, onClose }) =>
        toast({ tone: "green", icon: "check", title: "次回対応を消しました", undo: { label: "元に戻す", onUndo }, onClose }),
      onUndo: putBack,
      // 消えたあとも印は残す(消す前に始まった読み直しが、古い一覧で戻さないように)。
      onFailed: (err) => {
        putBack();
        setError(err instanceof Error ? err.message : "削除に失敗しました");
      },
    });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
        <span className="ml-2 text-sm text-gray-500 dark:text-gray-400">読み込み中...</span>
      </div>
    );
  }

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <Button variant="primary" onClick={() => setShowForm(!showForm)}>
            <Plus className="h-4 w-4" />
            追加
          </Button>
          <label className="flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-300">
            <input
              type="checkbox"
              checked={showCompleted}
              onChange={(e) => setShowCompleted(e.target.checked)}
              className="rounded border-gray-300 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            />
            完了済みも表示
          </label>
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-300">
          {error}
        </div>
      )}

      {showForm && (
        <CreateActionForm
          propertyId={propertyId}
          onCreated={() => {
            setShowForm(false);
            fetchActions();
          }}
          onCancel={() => setShowForm(false)}
        />
      )}

      {actions.length === 0 ? (
        <div className="flex flex-col items-center py-12 text-gray-400 dark:text-gray-500">
          <ClipboardList className="h-8 w-8 mb-2" />
          <p className="text-sm">アクションはまだありません</p>
        </div>
      ) : (
        <div className="space-y-2">
          {actions.map((action) => {
            const isOverdue =
              !action.isCompleted &&
              isNextActionOverdue(action.scheduledAt, action.scheduledTime, new Date());
            return (
              <div
                key={action.id}
                className={`flex items-start gap-3 rounded-md border p-3 ${
                  action.isCompleted
                    ? "border-gray-200 bg-gray-50 opacity-60 dark:border-gray-800 dark:bg-gray-900"
                    : isOverdue
                      ? "border-red-200 bg-red-50 dark:border-red-500/20 dark:bg-red-500/10"
                      : "border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900"
                }`}
              >
                {/* data-ui=raw: 完了のチェック枠(四角いチェックボックス型・ボタンの形をしていない) */}
                <button
                  data-ui="raw"
                  onClick={() => toggleComplete(action)}
                  className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
                    action.isCompleted
                      ? "border-green-500 bg-green-500 text-white"
                      : "border-gray-300 hover:border-blue-400 dark:border-gray-700"
                  }`}
                >
                  {action.isCompleted && <Check className="h-3 w-3" />}
                </button>
                <div className="flex-1 min-w-0">
                  <p
                    className={`text-sm ${
                      action.isCompleted
                        ? "line-through text-gray-500 dark:text-gray-400"
                        : "text-gray-800 dark:text-gray-100"
                    }`}
                  >
                    {action.content}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                    {action.actionType && (
                      <span className="rounded bg-blue-100 px-1.5 py-0.5 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">
                        {action.actionType}
                      </span>
                    )}
                    <span className="flex items-center gap-0.5">
                      <Calendar className="h-3 w-3" />
                      {new Date(action.scheduledAt).toLocaleDateString("ja-JP", { timeZone: "UTC" })}
                      {action.scheduledTime ? ` ${action.scheduledTime}` : ""}
                    </span>
                    <span>担当: {action.assignee.name}</span>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleDeleteAction(action.id)}
                  className="shrink-0 text-gray-400 hover:text-red-500 dark:text-gray-500"
                  title="削除"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------- Create form ----------

function CreateActionForm({
  propertyId,
  onCreated,
  onCancel,
}: {
  propertyId: string;
  onCreated: () => void;
  onCancel: () => void;
}) {
  const [content, setContent] = useState("");
  const [actionType, setActionType] = useState("");
  // 初期値は日本時間の今日(UTC の日付だと朝9時まで前日になっていた)。
  const [scheduledAt, setScheduledAt] = useState(() => jstToday(new Date()));
  // 時刻(任意)。入れると、その5分前に知らせる(通知 段階3)。空なら朝9時に知らせる。
  const [scheduledTime, setScheduledTime] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [users, setUsers] = useState<Array<{ id: string; name: string }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch users for assignee dropdown
  useEffect(() => {
    async function loadUsers() {
      try {
        const json = await apiFetchUsers();
        const list = json.data ?? [];
        setUsers(Array.isArray(list) ? list : []);
        if (list.length > 0 && !assignedTo) {
          setAssignedTo(list[0].id);
        }
      } catch {
        // ignore — user can type ID manually
      }
    }
    loadUsers();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || !assignedTo) return;

    setSubmitting(true);
    setError(null);

    try {
      await createNextAction(propertyId, {
        content: content.trim(),
        actionType: actionType || null,
        scheduledAt,
        scheduledTime: scheduledTime || null,
        assignedTo,
      });
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "作成に失敗しました");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="mb-4 rounded-md border border-blue-200 bg-blue-50 p-4 dark:border-blue-500/40 dark:bg-blue-500/20"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <input
            type="text"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="アクション内容"
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          />
        </div>
        <div>
          <input
            type="text"
            value={actionType}
            onChange={(e) => setActionType(e.target.value)}
            placeholder="種別 (任意: 電話, 訪問, 確認 等)"
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          />
        </div>
        <div>
          <input
            type="date"
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          />
        </div>
        <div>
          <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
            <span className="shrink-0">時刻（任意）</span>
            <input
              type="time"
              value={scheduledTime}
              onChange={(e) => setScheduledTime(e.target.value.slice(0, 5))}
              aria-label="時刻（任意）"
              className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
            />
          </label>
          <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">入れるとその5分前に、空なら当日の朝9時にお知らせします。</p>
        </div>
        <div>
          <select
            value={assignedTo}
            onChange={(e) => setAssignedTo(e.target.value)}
            className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
          >
            <option value="">担当者を選択</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}
      <div className="mt-3 flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={submitting || !content.trim() || !assignedTo}
        >
          {submitting ? "作成中..." : "作成"}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          キャンセル
        </Button>
      </div>
    </form>
  );
}
