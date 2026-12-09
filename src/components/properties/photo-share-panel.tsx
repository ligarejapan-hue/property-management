"use client";

/**
 * 写真タブの「共有リンク」(2026-12-09 発注者・承認済みの画面イメージ①②)。
 * - 一覧: 題名/メモ・枚数・期限・開かれた回数・作った人。操作=リンクをコピー・案内文をコピー・期限を延ばす・無効にする・作り直す。
 * - 作る小窓: 選んだ写真・相手に見せる題名(空でよい)・有効な日数・社内用メモ。作ったらその場でリンクと案内文をコピーできる。
 */
import { useCallback, useEffect, useState } from "react";
import { Link2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModalShell } from "@/components/ui/modal-shell";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { createPhotoShare, fetchPhotoShares, updatePhotoShare } from "@/lib/api-client";
import {
  PHOTO_SHARE_DAY_CHOICES, PHOTO_SHARE_DEFAULT_DAYS, PHOTO_SHARE_MEMO_MAX, PHOTO_SHARE_STATE_LABELS, PHOTO_SHARE_TITLE_MAX,
  photoShareExpiresAt, photoShareExpiresOn,
} from "@/lib/photo-share/constants";
import type { PhotoShareView, PhotoSharesResponse } from "@/lib/photo-share/types";

export interface SharePhotoThumb {
  id: string;
  src: string | null;
}

const STATE_COLOR: Record<PhotoShareView["state"], string> = {
  active: "text-emerald-700 dark:text-emerald-300",
  expired: "text-amber-700 dark:text-amber-300",
  revoked: "text-red-700 dark:text-red-300",
};

function jpDay(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const w = "日月火水木金土"[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}(${w})`;
}

/** 日数の選び(3・7・14・30日)。 */
function DayChoices({ days, onChange, disabled }: { days: number; onChange: (d: number) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="有効な日数">
      {PHOTO_SHARE_DAY_CHOICES.map((d) => (
        <Button key={d} size="sm" variant={d === days ? "primary" : "secondary"} aria-pressed={d === days} disabled={disabled} onClick={() => onChange(d)}>
          {d}日
        </Button>
      ))}
    </div>
  );
}

const untilText = (days: number) => `${jpDay(photoShareExpiresOn(photoShareExpiresAt(new Date(), days)))} の終わりまで使えます。`;

export default function PhotoSharePanel({
  propertyId, selected, createOpen, onCloseCreate, onCreated,
}: {
  propertyId: string;
  /** 小窓に出す、選んだ写真(写真タブの並び順)。 */
  selected: SharePhotoThumb[];
  createOpen: boolean;
  onCloseCreate: () => void;
  /** リンクを作ったあと(写真タブの選択を外すなど)。 */
  onCreated?: () => void;
}) {
  const [data, setData] = useState<PhotoSharesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 作る小窓の入力
  const [title, setTitle] = useState("");
  const [memo, setMemo] = useState("");
  const [days, setDays] = useState<number>(PHOTO_SHARE_DEFAULT_DAYS);
  const [created, setCreated] = useState<{ share: PhotoShareView; skipped: number } | null>(null);
  // 一覧の操作の小窓
  const [extendTarget, setExtendTarget] = useState<PhotoShareView | null>(null);
  const [rotateTarget, setRotateTarget] = useState<PhotoShareView | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<PhotoShareView | null>(null);
  const [actionDays, setActionDays] = useState<number>(PHOTO_SHARE_DEFAULT_DAYS);

  const load = useCallback(async () => {
    try {
      setData(await fetchPhotoShares(propertyId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "共有リンクの読み込みに失敗しました");
    }
  }, [propertyId]);
  useEffect(() => { void load(); }, [load]);

  // 小窓を開くたびに入力を初めに戻す。
  useEffect(() => {
    if (createOpen) {
      setTitle(""); setMemo(""); setDays(PHOTO_SHARE_DEFAULT_DAYS); setCreated(null); setError(null);
    }
  }, [createOpen]);

  const copy = (text: string, what: string) => {
    const done = navigator.clipboard?.writeText(text);
    if (!done) { setError("コピーできませんでした。もう一度お試しください。"); return; }
    done.then(
      () => { setError(null); setNotice(`${what}をコピーしました。ご自分の LINE やメールで送ってください。`); },
      () => setError("コピーできませんでした。もう一度お試しください。"),
    );
  };

  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true); setError(null); setNotice(null);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "うまくいきませんでした");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitCreate = () =>
    void run(async () => {
      const r = await createPhotoShare(propertyId, { photoIds: selected.map((p) => p.id), title: title.trim() || null, memo: memo.trim() || null, days });
      setCreated(r);
      onCreated?.();
    });

  const titleTooLong = [...title.trim()].length > PHOTO_SHARE_TITLE_MAX;
  const memoTooLong = [...memo.trim()].length > PHOTO_SHARE_MEMO_MAX;
  const canManage = data?.canManage ?? false;
  const shares = data?.shares ?? [];

  return (
    <section className="space-y-3 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900" data-testid="photo-share-panel">
      <h3 className="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-gray-100">
        <Link2 className="h-4 w-4" />共有リンク
      </h3>
      <p className="text-xs text-gray-600 dark:text-gray-400">
        リンクを知っている人は、ログインせずに写真を見て保存できます。写真の位置情報は外して渡します。写真を削除すると、リンクからも見えなくなります。
      </p>
      {data && !data.configured && canManage && (
        <p className="rounded bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">共有リンクの設定がまだ済んでいないため、リンクを作れません(管理者の作業)。</p>
      )}
      {notice && <p className="text-sm text-emerald-700 dark:text-emerald-300" role="status">{notice}</p>}
      {error && !createOpen && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}

      {!data ? (
        <p className="text-sm text-gray-500 dark:text-gray-400"><Loader2 className="inline h-4 w-4 animate-spin" /> 読み込み中</p>
      ) : shares.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">まだ共有リンクはありません。写真を選んで「共有リンクを作る」を押すと作れます。</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-gray-600 dark:border-gray-800 dark:text-gray-400">
                <th className="p-2 font-semibold">題名 / メモ</th>
                <th className="p-2 font-semibold">枚数</th>
                <th className="p-2 font-semibold">期限</th>
                <th className="p-2 font-semibold">開かれた回数</th>
                <th className="p-2 font-semibold">作った人</th>
                {canManage && <th className="p-2 font-semibold">操作</th>}
              </tr>
            </thead>
            <tbody>
              {shares.map((s) => (
                <tr key={s.id} className={`border-b border-gray-100 align-top dark:border-gray-800 ${s.state === "active" ? "text-gray-900 dark:text-gray-100" : "text-gray-500 dark:text-gray-400"}`} data-testid="photo-share-row">
                  <td className="p-2">
                    <div className="font-semibold">{s.title ?? "(題名なし)"}</div>
                    {s.memo && <div className="whitespace-pre-line text-xs text-gray-600 dark:text-gray-400">メモ: {s.memo}</div>}
                  </td>
                  <td className="p-2">{s.photoCount}枚</td>
                  <td className="p-2">
                    <div>{jpDay(s.expiresOn)} まで</div>
                    <div className={`text-xs font-bold ${STATE_COLOR[s.state]}`}>{PHOTO_SHARE_STATE_LABELS[s.state]}</div>
                  </td>
                  <td className="p-2">{s.viewCount}回{s.downloadCount > 0 && `(保存 ${s.downloadCount}回)`}</td>
                  <td className="p-2">{s.createdByName ?? "—"}</td>
                  {canManage && (
                    <td className="p-2">
                      <div className="flex flex-wrap gap-1.5">
                        {s.state === "active" && s.url && (
                          <>
                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => copy(s.url!, "リンク")}>リンクをコピー</Button>
                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => copy(s.message!, "案内文")}>案内文をコピー</Button>
                          </>
                        )}
                        {s.state !== "revoked" && (
                          <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setActionDays(PHOTO_SHARE_DEFAULT_DAYS); setExtendTarget(s); }}>期限を延ばす</Button>
                        )}
                        {s.state !== "revoked" && (
                          <Button size="sm" variant="danger" disabled={busy} onClick={() => setRevokeTarget(s)}>無効にする</Button>
                        )}
                        {s.photoCount > 0 && (
                          <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setActionDays(PHOTO_SHARE_DEFAULT_DAYS); setRotateTarget(s); }}>作り直す</Button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canManage && shares.length > 0 && (
        <p className="text-xs text-gray-600 dark:text-gray-400">「作り直す」は同じ写真・題名で新しいリンクを作り、前のリンクは使えなくします(リンクが漏れたときなど)。</p>
      )}

      {createOpen && (
        <ModalShell
          title={created ? "共有リンクを作りました" : `共有リンクを作る(${selected.length}枚)`}
          size="lg"
          onClose={onCloseCreate}
          footer={created ? (
            <Button variant="secondary" onClick={onCloseCreate}>閉じる</Button>
          ) : (
            <>
              <Button variant="secondary" onClick={onCloseCreate} disabled={busy}>やめる</Button>
              <Button variant="primary" onClick={submitCreate} disabled={busy || selected.length === 0 || titleTooLong || memoTooLong || data?.configured === false} loading={busy} loadingLabel="作成中">
                リンクを作る
              </Button>
            </>
          )}
        >
          {created ? (
            <div className="space-y-3" data-testid="photo-share-created">
              {created.skipped > 0 && (
                <p className="rounded bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  {created.skipped}枚は、位置情報を外せない形などのため入れていません。
                </p>
              )}
              <p className="text-sm text-gray-700 dark:text-gray-200">{created.share.photoCount}枚・{jpDay(created.share.expiresOn)} の終わりまで使えます。</p>
              {created.share.url && (
                <>
                  <code className="block break-all rounded bg-gray-100 px-2 py-1.5 text-xs text-gray-900 dark:bg-gray-800 dark:text-gray-100">{created.share.url}</code>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" onClick={() => copy(created.share.url!, "リンク")}>リンクをコピー</Button>
                    <Button size="sm" variant="secondary" onClick={() => copy(created.share.message!, "案内文")}>LINE・メール用の案内文をコピー</Button>
                  </div>
                  <pre className="whitespace-pre-wrap rounded border border-gray-200 bg-gray-50 px-2 py-1.5 font-sans text-xs text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200">{created.share.message}</pre>
                </>
              )}
              {notice && <p className="text-sm text-emerald-700 dark:text-emerald-300" role="status">{notice}</p>}
              {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-5 gap-1.5">
                {selected.slice(0, 10).map((p) => (
                  <div key={p.id} className="aspect-[4/3] overflow-hidden rounded bg-gray-100 dark:bg-gray-800">
                    {p.src && <img src={p.src} alt="" className="h-full w-full object-contain" />}
                  </div>
                ))}
              </div>
              {selected.length > 10 && <p className="text-xs text-gray-500 dark:text-gray-400">ほか {selected.length - 10}枚</p>}
              <label className="flex flex-col gap-1 text-sm text-gray-700 dark:text-gray-300">
                相手に見せる題名(空でもよい・{PHOTO_SHARE_TITLE_MAX}文字まで)
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="例: 物件の写真"
                  data-testid="photo-share-title"
                  className="rounded-md border border-gray-300 px-2 py-1.5 text-sm text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                />
                <span className={`text-xs ${titleTooLong ? "text-red-600 dark:text-red-400" : "text-gray-500 dark:text-gray-400"}`}>
                  {titleTooLong ? `${PHOTO_SHARE_TITLE_MAX}文字までにしてください。` : "住所・お名前は入れないでください。ページの見出しになります。"}
                </span>
              </label>
              <div className="flex flex-col gap-1 text-sm text-gray-700 dark:text-gray-300">
                有効な日数
                <DayChoices days={days} onChange={setDays} disabled={busy} />
                <span className="text-xs text-gray-500 dark:text-gray-400">{untilText(days)}あとから延ばせます(最長30日)。</span>
              </div>
              <label className="flex flex-col gap-1 text-sm text-gray-700 dark:text-gray-300">
                メモ(社内用・相手には出ません)
                <textarea
                  rows={2}
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  placeholder="例: ○○不動産 ご担当者へ"
                  data-testid="photo-share-memo"
                  className="rounded-md border border-gray-300 px-2 py-1.5 text-sm text-gray-900 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
                />
                {memoTooLong && <span className="text-xs text-red-600 dark:text-red-400">{PHOTO_SHARE_MEMO_MAX}文字までにしてください。</span>}
              </label>
              {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
            </div>
          )}
        </ModalShell>
      )}

      {extendTarget && (
        <ModalShell
          title="期限を延ばす"
          onClose={() => setExtendTarget(null)}
          footer={(
            <>
              <Button variant="secondary" onClick={() => setExtendTarget(null)} disabled={busy}>やめる</Button>
              <Button
                variant="primary" disabled={busy} loading={busy} loadingLabel="保存中"
                onClick={() => void run(async () => { await updatePhotoShare(propertyId, extendTarget.id, { action: "extend", days: actionDays }); }).then((ok) => { if (ok) { setExtendTarget(null); setNotice("期限を延ばしました。"); } })}
              >延ばす</Button>
            </>
          )}
        >
          <div className="space-y-2 text-sm text-gray-700 dark:text-gray-300">
            <p>今日から数えて、何日使えるようにしますか(URL は変わりません)。</p>
            <DayChoices days={actionDays} onChange={setActionDays} disabled={busy} />
            <p className="text-xs text-gray-500 dark:text-gray-400">{untilText(actionDays)}</p>
          </div>
        </ModalShell>
      )}

      {rotateTarget && (
        <ModalShell
          title="リンクを作り直す"
          onClose={() => setRotateTarget(null)}
          footer={(
            <>
              <Button variant="secondary" onClick={() => setRotateTarget(null)} disabled={busy}>やめる</Button>
              <Button
                variant="primary" disabled={busy} loading={busy} loadingLabel="作成中"
                onClick={() => void run(async () => { await updatePhotoShare(propertyId, rotateTarget.id, { action: "rotate", days: actionDays }); }).then((ok) => { if (ok) { setRotateTarget(null); setNotice("新しいリンクを作りました。前のリンクは使えません。新しいリンクをコピーして渡してください。"); } })}
              >作り直す</Button>
            </>
          )}
        >
          <div className="space-y-2 text-sm text-gray-700 dark:text-gray-300">
            <p>同じ写真({rotateTarget.photoCount}枚)・題名で新しいリンクを作ります。<b>前のリンクは使えなくなります。</b></p>
            <DayChoices days={actionDays} onChange={setActionDays} disabled={busy} />
            <p className="text-xs text-gray-500 dark:text-gray-400">{untilText(actionDays)}</p>
          </div>
        </ModalShell>
      )}

      {revokeTarget && (
        <ConfirmDialog
          title="このリンクを無効にしますか？"
          message="無効にすると、このリンクは二度と使えません(相手には「このリンクは使えません」と出ます)。同じ写真を渡し直すときは「作り直す」を使ってください。"
          confirmLabel="無効にする"
          busy={busy}
          onCancel={() => setRevokeTarget(null)}
          onConfirm={() => void run(async () => { await updatePhotoShare(propertyId, revokeTarget.id, { action: "revoke" }); }).then((ok) => { if (ok) { setRevokeTarget(null); setNotice("リンクを無効にしました。"); } })}
        />
      )}
    </section>
  );
}
