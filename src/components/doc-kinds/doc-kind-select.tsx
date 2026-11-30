"use client";

/**
 * 書類の種類を選ぶ一覧(添付タブ・受け取り箱・PDF を分ける画面の共通・2026-11-30)。
 * 段階ごとに「決まった種類 → 作った種類」を並べ、一番下に「＋ 種類を新しく作る」。
 * 押すと名前と段階を入れる小さな画面が出て、作るとそのまま選んだ状態になる。
 * ⚠作れない人(現地担当・物件を編集できない人)には「＋ 種類を新しく作る」を出さない(サーバーも断る)。
 */
import { useState, type ReactNode } from "react";
import { ModalShell } from "@/components/ui/modal-shell";
import { Button } from "@/components/ui/button";
import RoleLink from "@/components/ui/role-link";
import { DOC_STAGES } from "@/lib/doc-classify/classify";
import {
  CUSTOM_KIND_NAME_MAX,
  CUSTOM_KIND_STAGES,
  checkCustomKindName,
  isCustomKindCode,
  kindOptionGroups,
} from "@/lib/doc-classify/custom-kinds";
import { createCustomDocKind } from "@/lib/api-client";
import { reloadCustomDocKinds, useCustomDocKinds } from "./use-custom-doc-kinds";

/** 「＋ 種類を新しく作る」の選択肢の値(種類の code にはならない)。 */
export const NEW_KIND_OPTION = "__new_doc_kind__";

export default function DocKindSelect({
  value,
  onChange,
  disabled,
  className,
  ariaLabel,
  before,
  after,
  excludeFixed,
}: {
  /** 選んでいる種類の code。"" はその他。 */
  value: string;
  /** 選んだ種類の code。"" はその他(呼ぶ側の取り決めのまま渡す)。 */
  onChange: (code: string) => void;
  disabled?: boolean;
  className?: string;
  ariaLabel: string;
  /** 段階の前に置く選択肢(「その他」「謄本」など)。 */
  before?: ReactNode;
  /** 段階のあと・「＋ 種類を新しく作る」の前に置く選択肢。 */
  after?: ReactNode;
  /** 一覧に出さない決まった種類(元のファイルなど)。 */
  excludeFixed?: readonly string[];
}) {
  const { kinds, canCreate, loaded } = useCustomDocKinds();
  const [creating, setCreating] = useState(false);
  const groups = kindOptionGroups(kinds, { currentCode: value, excludeFixed });
  // 作った種類の一覧を読む前(または読めなかった)は、今の種類が選択肢に無い=先頭の選択肢が選ばれて見えてしまう。
  //   その間は今の種類を「読み込み中」として残す(別の種類に見せない・提出前レビュー)。
  const missingCurrent =
    isCustomKindCode(value) && !groups.some((g) => g.options.some((o) => o.code === value));
  return (
    <>
      <select
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          if (e.target.value === NEW_KIND_OPTION) {
            // 選んだ状態は変えない(作り終えたら作った種類を選ぶ・やめたら元のまま)。
            setCreating(true);
            return;
          }
          onChange(e.target.value);
        }}
        className={className}
      >
        {missingCurrent && (
          <option value={value} disabled>
            {loaded ? "(種類を読み込めませんでした)" : "(読み込み中…)"}
          </option>
        )}
        {before}
        {groups.map((g) => (
          <optgroup key={g.stage} label={g.label}>
            {g.options.map((o) => (
              <option key={o.code} value={o.code}>
                {o.label}
              </option>
            ))}
          </optgroup>
        ))}
        {after}
        {canCreate && <option value={NEW_KIND_OPTION}>＋ 種類を新しく作る</option>}
      </select>
      {creating && (
        <NewDocKindDialog
          onClose={() => setCreating(false)}
          onCreated={(code) => {
            setCreating(false);
            onChange(code);
          }}
        />
      )}
    </>
  );
}

const STAGE_OPTIONS = DOC_STAGES.filter((s) => (CUSTOM_KIND_STAGES as readonly string[]).includes(s.code));

export function NewDocKindDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (code: string) => void }) {
  const [name, setName] = useState("");
  const [stage, setStage] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const checked = checkCustomKindName(name);
    if (!checked.ok) {
      setError(checked.reason);
      return;
    }
    if (stage === "") {
      setError("段階を選んでください");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { kind } = await createCustomDocKind({ name: checked.name, stage });
      await reloadCustomDocKinds();
      onCreated(kind.code);
    } catch (e) {
      setError(e instanceof Error ? e.message : "作れませんでした");
      setSaving(false);
    }
  };
  return (
    <ModalShell
      size="sm"
      title="種類を新しく作る"
      onClose={saving ? undefined : onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            やめる
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving ? "作っています…" : "作って選ぶ"}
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
            <option value="">選んでください</option>
            {STAGE_OPTIONS.map((s) => (
              <option key={s.code} value={s.code}>
                {s.short} {s.label}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          作った種類は、次からどの書類にも選べます。名前の打ち間違いは管理者が
          <RoleLink href="/admin/doc-kinds" minRole="admin">
            システム管理 › 添付ファイルの種類
          </RoleLink>
          で直せます。本人確認書類の段階には作れません。
        </p>
        {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      </fieldset>
    </ModalShell>
  );
}
