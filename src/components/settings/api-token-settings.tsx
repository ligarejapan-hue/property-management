"use client";

/**
 * 設定 > API トークン(2026-12-25 発注者・iPhone のショートカットから間取り図を送る)。
 *
 * - 発行・名前の変更(編集)・作り直し・無効化ができる。自分の分だけ。
 * - 値は**発行・作り直しの直後に1回だけ**見せる(閉じると二度と出せない=サーバーも持っていない)。
 *   ショートカットに貼るために、コピーのボタンと、選んでコピーできる欄の両方を出す(iPhone でコピーが効かないとき用)。
 * - 作り直し・無効化の前に確認の窓を出す(使っているショートカットがすぐ動かなくなるため)。
 * - 発行・作り直しは今のパスワードを入れてもらう(古いログインのままトークンを作らせない・@codex #911 P2)。
 */
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Pencil, Plus, RefreshCw, Ban } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModalShell } from "@/components/ui/modal-shell";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CopyButton } from "@/components/ui/copy-button";
import { formatJaDateTime } from "@/lib/format-datetime";
import { API_TOKEN_NAME_MAX, MAX_ACTIVE_API_TOKENS_PER_USER } from "@/lib/api-token/limits";
import {
  createApiToken,
  fetchApiTokens,
  regenerateApiToken,
  renameApiToken,
  revokeApiToken,
  type ApiTokenData,
} from "@/lib/api-client";

type Confirming = { kind: "regenerate" | "revoke"; token: ApiTokenData } | null;

/** パスワードの欄(発行・作り直しで使う)。保存しない=ブラウザに覚えさせない。 */
function PasswordField({ value, onChange, onEnter }: { value: string; onChange: (v: string) => void; onEnter: () => void }) {
  return (
    <label className="block text-sm">
      <span className="text-xs text-fg-3">今のパスワード(ログインのパスワード)</span>
      <input
        type="password"
        autoComplete="current-password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) onEnter(); }}
        className="mt-0.5 w-full rounded-md border border-gray-300 px-3 py-2 dark:border-gray-700 dark:bg-gray-900"
      />
    </label>
  );
}

export default function ApiTokenSettings() {
  const [tokens, setTokens] = useState<ApiTokenData[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<ApiTokenData | "new" | null>(null);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  /** 発行・作り直しの直後の値(この窓を閉じたら捨てる)。 */
  const [shown, setShown] = useState<{ name: string; value: string } | null>(null);

  const reload = useCallback(async () => {
    try {
      setTokens(await fetchApiTokens());
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "読み込めませんでした");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    fetchApiTokens()
      .then((rows) => { if (alive) setTokens(rows); })
      .catch((e: unknown) => { if (alive) setLoadError(e instanceof Error ? e.message : "読み込めませんでした"); });
    return () => { alive = false; };
  }, []);

  const activeCount = tokens?.filter((t) => !t.revokedAt).length ?? 0;
  const canCreate = tokens !== null && activeCount < MAX_ACTIVE_API_TOKENS_PER_USER;

  const runRevoke = async () => {
    if (!confirming) return;
    setConfirmBusy(true);
    setError(null);
    try {
      const r = await revokeApiToken(confirming.token.id);
      setNotice(`「${r.name}」を無効にしました。このトークンを使うショートカットは送れなくなります`);
      setConfirming(null);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "できませんでした");
      setConfirming(null);
      await reload();
    } finally {
      setConfirmBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-line bg-surface p-4 text-sm text-fg-2">
        <p>
          iPhone の「ショートカット」アプリから、PanoRoom で書き出した間取り図の PDF を物件の「間取り・3D」に送るときに使います。
          トークンは<b>あなたの権限で</b>動きます(見られない物件には送れません)。ほかの人に教えないでください。
        </p>
        <p className="mt-2">
          なくしたときや、iPhone を替えたときは「作り直す」、使わなくなったら「無効にする」を押してください。
        </p>
        <p className="mt-2">
          ショートカットの作り方は{" "}
          <a href="/docs/manual.html#iphone-shortcut" target="_blank" rel="noopener noreferrer" className="text-indigo-600 underline dark:text-indigo-400">
            取り扱いマニュアル「iPhone のショートカットから間取り図を送る」
          </a>
          を見てください。送れるのは PDF だけ・8MB までです。
        </p>
      </div>

      {notice && (
        <p role="status" className="rounded-md border border-green-300 bg-green-50 px-3 py-2 text-sm text-green-800 dark:border-green-800 dark:bg-green-950 dark:text-green-200">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
          {error}
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-fg-3">
          使えるトークン {activeCount} / {MAX_ACTIVE_API_TOKENS_PER_USER} 個
        </p>
        <Button size="sm" onClick={() => { setNotice(null); setEditing("new"); }} disabled={!canCreate}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          トークンを発行
        </Button>
      </div>

      {loadError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{loadError}</p>}
      {tokens === null && !loadError && <p className="text-sm text-fg-3">読み込み中…</p>}
      {tokens !== null && tokens.length === 0 && (
        <p className="rounded-lg border border-dashed border-line px-4 py-8 text-center text-sm text-fg-3">
          まだトークンはありません。「トークンを発行」から作ってください。
        </p>
      )}
      {tokens !== null && tokens.length > 0 && (
        <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
          {tokens.map((t) => (
            <li key={t.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                  <KeyRound className="h-4 w-4 shrink-0 text-fg-3" aria-hidden="true" />
                  <span className="break-all">{t.name}</span>
                  {t.revokedAt ? (
                    <span className="rounded bg-gray-200 px-1.5 py-0.5 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-300">無効</span>
                  ) : (
                    <span className="rounded bg-green-100 px-1.5 py-0.5 text-xs text-green-800 dark:bg-green-950 dark:text-green-200">使える</span>
                  )}
                </p>
                <p className="mt-0.5 text-xs text-fg-3">
                  <span className="font-mono">{t.tokenPrefix}…</span>
                  {" ・ "}作成 {formatJaDateTime(t.createdAt)}
                  {" ・ "}最後に使った日時 {t.lastUsedAt ? formatJaDateTime(t.lastUsedAt) : "まだ使っていません"}
                  {t.revokedAt ? ` ・ 無効にした日時 ${formatJaDateTime(t.revokedAt)}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button variant="secondary" size="sm" onClick={() => { setNotice(null); setEditing(t); }} aria-label={`「${t.name}」の名前を直す`}>
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  編集
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => { setNotice(null); setConfirming({ kind: "regenerate", token: t }); }}
                  disabled={t.revokedAt !== null && !canCreate}
                  aria-label={`「${t.name}」を作り直す`}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  作り直す
                </Button>
                {!t.revokedAt && (
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => { setNotice(null); setConfirming({ kind: "revoke", token: t }); }}
                    aria-label={`「${t.name}」を無効にする`}
                  >
                    <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                    無効にする
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <TokenNameDialog
          token={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onCreated={(name, value) => {
            setEditing(null);
            setShown({ name, value });
            setNotice(`「${name}」を発行しました`);
            void reload();
          }}
          onRenamed={(name) => {
            setEditing(null);
            setNotice(`名前を「${name}」に直しました`);
            void reload();
          }}
        />
      )}

      {confirming?.kind === "revoke" && (
        <ConfirmDialog
          title={`「${confirming.token.name}」を無効にしますか`}
          message="このトークンを使うショートカットは、すぐに送れなくなります。あとで「作り直す」を押すと、新しい値でまた使えます。"
          confirmLabel="無効にする"
          busy={confirmBusy}
          onCancel={() => setConfirming(null)}
          onConfirm={runRevoke}
        />
      )}
      {confirming?.kind === "regenerate" && (
        <RegenerateDialog
          token={confirming.token}
          onClose={() => setConfirming(null)}
          onDone={(name, value) => {
            setConfirming(null);
            setShown({ name, value });
            setNotice(`「${name}」を作り直しました。前の値はもう使えません`);
            void reload();
          }}
          onGone={(message) => {
            setConfirming(null);
            setError(message);
            void reload();
          }}
        />
      )}

      {shown && <ShowTokenOnceDialog name={shown.name} value={shown.value} onClose={() => setShown(null)} />}
    </div>
  );
}

function TokenNameDialog({
  token,
  onClose,
  onCreated,
  onRenamed,
}: {
  token: ApiTokenData | null;
  onClose: () => void;
  onCreated: (name: string, value: string) => void;
  onRenamed: (name: string) => void;
}) {
  const [name, setName] = useState(token?.name ?? "");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const trimmed = name.trim();
    if (trimmed.length === 0 || trimmed.length > API_TOKEN_NAME_MAX) {
      setError(`名前を1〜${API_TOKEN_NAME_MAX}文字で入れてください`);
      return;
    }
    if (token && trimmed === token.name) {
      onClose();
      return;
    }
    if (!token && password === "") {
      setError("今のパスワードを入れてください");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (token) {
        const r = await renameApiToken(token.id, trimmed);
        onRenamed(r.name);
      } else {
        const r = await createApiToken(trimmed, password);
        onCreated(r.token.name, r.value);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存できませんでした");
      setSaving(false);
    }
  };
  return (
    <ModalShell
      size="sm"
      title={token ? "トークンの名前を直す" : "トークンを発行"}
      onClose={saving ? undefined : onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            やめる
          </Button>
          <Button onClick={submit} disabled={saving} loading={saving} loadingLabel={token ? "直す" : "発行する"}>
            {token ? "直す" : "発行する"}
          </Button>
        </>
      }
    >
      <fieldset disabled={saving} className="m-0 min-w-0 space-y-3 border-0 p-0">
        <label className="block text-sm">
          <span className="text-xs text-fg-3">名前({API_TOKEN_NAME_MAX}文字まで・どの iPhone 用か分かる名前)</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit(); }}
            maxLength={API_TOKEN_NAME_MAX * 2}
            placeholder="例: 自分の iPhone"
            className="mt-0.5 w-full rounded-md border border-gray-300 px-3 py-2 dark:border-gray-700 dark:bg-gray-900"
          />
        </label>
        {!token && (
          <>
            <PasswordField value={password} onChange={setPassword} onEnter={() => void submit()} />
            <p className="text-xs text-fg-3">発行すると、トークンの値を1回だけ表示します。閉じる前にショートカットへ貼ってください。</p>
          </>
        )}
        {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      </fieldset>
    </ModalShell>
  );
}

function RegenerateDialog({
  token,
  onClose,
  onDone,
  onGone,
}: {
  token: ApiTokenData;
  onClose: () => void;
  onDone: (name: string, value: string) => void;
  onGone: (message: string) => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (password === "") {
      setError("今のパスワードを入れてください");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await regenerateApiToken(token.id, password);
      onDone(r.token.name, r.value);
    } catch (e) {
      const message = e instanceof Error ? e.message : "作り直せませんでした";
      // パスワード違い・上限・回数オーバーは窓の中で伝える(入れ直せる)。無いトークンは窓を閉じる。
      if ((e as { status?: number }).status === 404) {
        onGone(message);
        return;
      }
      setError(message);
      setBusy(false);
    }
  };
  return (
    <ModalShell
      size="sm"
      title={`「${token.name}」を作り直しますか`}
      onClose={busy ? undefined : onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            キャンセル
          </Button>
          <Button onClick={submit} disabled={busy} loading={busy} loadingLabel="作り直す">
            作り直す
          </Button>
        </>
      }
    >
      <fieldset disabled={busy} className="m-0 min-w-0 space-y-3 border-0 p-0">
        <p className="text-sm text-fg-2">
          {token.revokedAt
            ? "新しい値を作って、また使えるようにします。ショートカットには新しい値を入れ直してください。"
            : "新しい値を作ります。今の値はすぐに使えなくなるので、このトークンを使うショートカットには新しい値を入れ直してください。"}
        </p>
        <PasswordField value={password} onChange={setPassword} onEnter={() => void submit()} />
        {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      </fieldset>
    </ModalShell>
  );
}

function ShowTokenOnceDialog({ name, value, onClose }: { name: string; value: string; onClose: () => void }) {
  const [copyFailed, setCopyFailed] = useState(false);
  return (
    <ModalShell
      size="md"
      title={`「${name}」のトークン`}
      onClose={onClose}
      footer={<Button onClick={onClose}>閉じる(もう表示できません)</Button>}
    >
      <div className="space-y-3 text-sm">
        <p className="text-amber-800 dark:text-amber-300" role="alert">
          この値は<b>今だけ</b>表示します。閉じると二度と表示できません(システムも元の値を持っていません)。
          ショートカットの「トークン」の欄に貼ってから閉じてください。
        </p>
        <label className="block">
          <span className="text-xs text-fg-3">トークン(長押しで選んでコピーもできます)</span>
          <textarea
            readOnly
            value={value}
            rows={2}
            onFocus={(e) => e.currentTarget.select()}
            className="mt-0.5 w-full resize-none break-all rounded-md border border-gray-300 bg-gray-50 px-3 py-2 font-mono text-xs dark:border-gray-700 dark:bg-gray-900"
          />
        </label>
        <CopyButton size="sm" variant="secondary" getText={() => value} onError={() => setCopyFailed(true)}>
          トークンをコピー
        </CopyButton>
        {copyFailed && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            コピーできませんでした。上の欄を長押しして選び、コピーしてください。
          </p>
        )}
      </div>
    </ModalShell>
  );
}
