"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Pencil, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { ModalShell } from "@/components/ui/modal-shell";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DOC_KINDS, DOC_STAGES } from "@/lib/doc-classify/classify";
import {
  CUSTOM_KIND_NAME_MAX,
  CUSTOM_KIND_STAGES,
  checkCustomKindName,
  sortCustomKinds,
} from "@/lib/doc-classify/custom-kinds";
import {
  deleteCustomDocKind,
  fetchCustomDocKindUsage,
  updateCustomDocKind,
  type CustomDocKindData,
} from "@/lib/api-client";
import { reloadCustomDocKinds, useCustomDocKinds } from "@/components/doc-kinds/use-custom-doc-kinds";
import { NewDocKindDialog } from "@/components/doc-kinds/doc-kind-select";

/**
 * システム管理 › 添付ファイルの種類(2026-11-30 発注者「種類を新しく作れるように」「登録ミスに備えて直す手段」)。
 * - 作った種類の名前・段階・並び順を直す、使わないにする/使うに戻す(管理者だけ・サーバーも断る)。
 * - 段階を直すと、その種類が付いている添付も新しい段階のフォルダへ移る。名前を直すと、そろえた名前の頭も変わる。
 * - 決まった種類(コードの表)は直せない=見せるだけ。
 * - 1件も使われていない作った種類だけ「削除」を出す(2026-12-11 発注者・実機確認の試しの種類を片付ける)。
 *   使われているか(ゴミ箱の添付・受け取り箱も数える)はサーバーが数える。消すときもサーバーが数え直す(409)。
 */

const STAGE_OPTIONS = DOC_STAGES.filter((s) => (CUSTOM_KIND_STAGES as readonly string[]).includes(s.code));

export default function DocKindsAdminPage() {
  const { kinds, canManage, canCreate, loaded } = useCustomDocKinds();
  const [editing, setEditing] = useState<CustomDocKindData | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 種類の id → 使われている件数。読めるまで(または読めなかったら)削除ボタンは出さない。
  const [usage, setUsage] = useState<Record<string, { attachments: number; inbox: number }> | null>(null);
  const [deleting, setDeleting] = useState<CustomDocKindData | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // 読み直しの合図(削除に失敗したとき=件数が変わっているかもしれない)。種類の一覧が変わったときも読み直す。
  const [usageTick, setUsageTick] = useState(0);
  useEffect(() => {
    if (!canManage) return;
    let alive = true;
    fetchCustomDocKindUsage()
      .then((r) => { if (alive) setUsage(r.usage); })
      .catch(() => { if (alive) setUsage(null); });
    return () => { alive = false; };
  }, [canManage, kinds, usageTick]);
  const canDelete = (k: CustomDocKindData) => {
    const u = usage?.[k.id];
    return !!u && u.attachments === 0 && u.inbox === 0;
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    const k = deleting;
    setDeleteBusy(true);
    setError(null);
    setNotice(null);
    try {
      await deleteCustomDocKind(k.id);
      await reloadCustomDocKinds();
      setNotice(`「${k.name}」を削除しました`);
    } catch (e) {
      // 使われている(409)などの理由はサーバーの文をそのまま出す。
      setError(e instanceof Error ? e.message : "削除できませんでした");
      setUsageTick((t) => t + 1);
    } finally {
      setDeleteBusy(false);
      setDeleting(null);
    }
  };

  const run = async (k: CustomDocKindData, patch: Parameters<typeof updateCustomDocKind>[1], done: string) => {
    setBusyId(k.id);
    setError(null);
    setNotice(null);
    try {
      await updateCustomDocKind(k.id, patch);
      await reloadCustomDocKinds();
      setNotice(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : "直せませんでした");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <PageHeader
        title="添付ファイルの種類"
        description="添付ファイルの種類のうち、人が作った種類を直します(名前・段階・並び順・使わない)。決まった種類は変えられません。使わないにした種類は選ぶ一覧から消えますが、付いている添付はそのままで、名前も出し続けます。"
      />

      {loaded && !canManage && (
        <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>種類を直せるのは管理者だけです。</span>
        </div>
      )}
      {notice && (
        <div className="rounded-md border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-800 dark:border-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-xs text-red-800 dark:border-red-700 dark:bg-red-950/40 dark:text-red-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {canCreate && (
        <div>
          <Button onClick={() => setCreating(true)}>＋ 種類を新しく作る</Button>
        </div>
      )}

      {STAGE_OPTIONS.map((stage) => {
        const mine = sortCustomKinds(kinds.filter((k) => k.stage === stage.code));
        const fixed = DOC_KINDS.filter((k) => k.stage === stage.code && k.code !== "bundle_original");
        return (
          <section
            key={stage.code}
            className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900"
          >
            <h2 className="text-sm font-semibold text-gray-900 dark:text-gray-100">
              {stage.short} {stage.label}
            </h2>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              決まった種類(変えられません): {fixed.map((k) => k.label).join("・")}
            </p>
            {mine.length === 0 ? (
              <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">作った種類はまだありません。</p>
            ) : (
              <ul className="mt-3 divide-y divide-gray-100 dark:divide-gray-800">
                {mine.map((k, i) => (
                  <li key={k.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span
                      className={`min-w-0 flex-1 text-sm ${
                        k.isActive ? "text-gray-900 dark:text-gray-100" : "text-gray-400 line-through dark:text-gray-500"
                      }`}
                    >
                      {k.name}
                      {!k.isActive && <span className="ml-2 text-xs no-underline">(使わない)</span>}
                    </span>
                    {canManage && (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`${k.name}を上へ`}
                          disabled={busyId !== null || i === 0}
                          onClick={() => run(k, { move: "up" }, `「${k.name}」を上へ動かしました`)}
                        >
                          <ArrowUp className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`${k.name}を下へ`}
                          disabled={busyId !== null || i === mine.length - 1}
                          onClick={() => run(k, { move: "down" }, `「${k.name}」を下へ動かしました`)}
                        >
                          <ArrowDown className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busyId !== null}
                          onClick={() => setEditing(k)}
                        >
                          <Pencil className="mr-1 h-3.5 w-3.5" />
                          編集
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={busyId !== null}
                          onClick={() =>
                            run(
                              k,
                              { isActive: !k.isActive },
                              k.isActive ? `「${k.name}」を使わないにしました` : `「${k.name}」を使うに戻しました`,
                            )
                          }
                        >
                          {k.isActive ? "使わない" : "使うに戻す"}
                        </Button>
                        {canDelete(k) && (
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={busyId !== null || deleteBusy}
                            onClick={() => setDeleting(k)}
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" />
                            削除
                          </Button>
                        )}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      {editing && (
        <EditDocKindDialog
          kind={editing}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            setError(null);
            setNotice(msg);
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`「${deleting.name}」を削除しますか`}
          message="この種類は、どの添付にも受け取り箱にも使われていません。削除すると選ぶ一覧から消え、元に戻せません(同じ名前でまた作れます)。"
          busy={deleteBusy}
          onCancel={() => setDeleting(null)}
          onConfirm={confirmDelete}
        />
      )}
      {creating && (
        <NewDocKindDialog
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            setNotice("種類を作りました");
          }}
        />
      )}
    </div>
  );
}

function EditDocKindDialog({
  kind,
  onClose,
  onSaved,
}: {
  kind: CustomDocKindData;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(kind.name);
  const [stage, setStage] = useState(kind.stage);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const checked = checkCustomKindName(name);
    if (!checked.ok) {
      setError(checked.reason);
      return;
    }
    const patch: { name?: string; stage?: string } = {};
    if (checked.name !== kind.name) patch.name = checked.name;
    if (stage !== kind.stage) patch.stage = stage;
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const r = await updateCustomDocKind(kind.id, patch);
      await reloadCustomDocKinds();
      const parts = [`「${r.kind.name}」に直しました`];
      if (patch.stage) parts.push(`付いている添付 ${r.movedAttachments} 件を新しい段階へ移しました`);
      if (patch.name) parts.push(`ファイル名の表示 ${r.retitledAttachments} 件を新しい名前にしました`);
      onSaved(parts.join("。"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "直せませんでした");
      setSaving(false);
    }
  };
  return (
    <ModalShell
      size="sm"
      title="種類を直す"
      onClose={saving ? undefined : onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            やめる
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving ? "直しています…" : "直す"}
          </Button>
        </>
      }
    >
      <fieldset disabled={saving} className="m-0 min-w-0 space-y-3 border-0 p-0">
        <label className="block text-sm">
          <span className="text-xs text-gray-500 dark:text-gray-400">種類の名前({CUSTOM_KIND_NAME_MAX}文字まで)</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={CUSTOM_KIND_NAME_MAX * 2}
            className="mt-0.5 w-full rounded-md border border-gray-300 px-3 py-2 dark:border-gray-700 dark:bg-gray-900"
          />
        </label>
        <label className="block text-sm">
          <span className="text-xs text-gray-500 dark:text-gray-400">段階(入れるフォルダ)</span>
          <select
            value={stage}
            onChange={(e) => setStage(e.target.value)}
            className="mt-0.5 w-full rounded-md border border-gray-300 px-3 py-2 dark:border-gray-700 dark:bg-gray-900"
          >
            {STAGE_OPTIONS.map((s) => (
              <option key={s.code} value={s.code}>
                {s.short} {s.label}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          段階を直すと、この種類が付いている添付も新しい段階のフォルダへ移ります。名前を直すと、ファイル名の表示の頭も新しい名前になります(Google ドライブへ写したファイルは、次の同期で名前だけ変わります。フォルダは前のままです)。
        </p>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      </fieldset>
    </ModalShell>
  );
}
