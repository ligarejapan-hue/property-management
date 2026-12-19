"use client";

import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import { Button } from "@/components/ui/button";
import {
  dealsApi,
  errorText,
  DealApiError,
  type DealMailAgent,
  type DealMailCandidates,
  type DealMailSendResult,
} from "@/lib/deals/client";
import {
  DEAL_MAIL_STATE_LABEL,
  addRecipient,
  afterDealSendError,
  dealMailFormState,
  failedRecipients,
  type DealMailResultState,
} from "@/lib/deals/mail-send-form";
import { safeUuidV4 } from "@/lib/random-id";

const inputCls = "w-full rounded-md border border-gray-300 px-2 py-1.5 text-sm dark:border-gray-700 dark:bg-gray-900";
const WARN_CLS = "rounded bg-amber-50 px-2 py-1 text-amber-800 dark:bg-amber-950 dark:text-amber-200";
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)}MB`;
const limitLabel = (n: number) => `${Math.round((n / 1024 / 1024) * 10) / 10}MB`;
const jstDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" });
};
const STATE_CLS: Record<DealMailResultState, string> = {
  sent: "text-teal-700 dark:text-teal-300",
  failed: "text-rose-600",
  unknown: "text-amber-700 dark:text-amber-300",
  sending: "text-gray-500",
};

/**
 * 取引の書類を「メールで送る」小窓(書類タブ)。1人ずつ別のメールで送る(ほかの宛先は見えない)・自分に控えを1通。
 * 開くたびに押し直しの鍵を1つ作る(同じ鍵の押し直しは前の結果を返す=2通目は出ない)。
 */
export default function DealMailSendDialog({
  dealId,
  initialDocIds = [],
  onClose,
  onSent,
}: {
  dealId: string;
  initialDocIds?: string[];
  onClose: () => void;
  onSent: () => void;
}) {
  const [c, setC] = useState<DealMailCandidates | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [agents, setAgents] = useState<DealMailAgent[]>([]);
  const [sender, setSender] = useState<"self" | "info">("self");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [pickedDocs, setPickedDocs] = useState<string[]>(initialDocIds);
  const [pickedAtts, setPickedAtts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DealMailSendResult | null>(null);
  const [token, setToken] = useState(() => safeUuidV4());

  useEffect(() => {
    let alive = true;
    dealsApi.mailCandidates(dealId)
      .then((d) => {
        if (!alive) return;
        setC(d);
        setSubject(d.subject);
        setBody(d.body);
        // 自分のアドレスが無いと返信先にできない=info から送る。
        if (!d.me.email) setSender("info");
        // 選べない書類(古い版で消えたなど)は外す。
        setPickedDocs((p) => p.filter((id) => d.documents.some((x) => x.id === id)));
      })
      .catch((e: unknown) => { if (alive) setLoadError(errorText(e)); });
    return () => { alive = false; };
  }, [dealId]);

  // 業者一覧から探す(打つのが止まってから)。アドレスを打っている間・空のときは探さない(古い候補は出さない)。
  const agentQuery = draft.trim();
  const searchAgents = agentQuery.length >= 1 && !agentQuery.includes("@");
  useEffect(() => {
    if (!searchAgents) return;
    let alive = true;
    const t = setTimeout(() => {
      dealsApi.mailAgents(dealId, agentQuery)
        .then((r) => { if (alive) setAgents(r.agents); })
        .catch(() => { if (alive) setAgents([]); });
    }, 300);
    return () => { alive = false; clearTimeout(t); };
  }, [dealId, agentQuery, searchAgents]);
  const shownAgents = searchAgents ? agents : [];

  const max = c?.limits.maxRecipients ?? 0;
  const add = (raw: string) => {
    const r = addRecipient(recipients, raw, max);
    setRecipients(r.list);
    setDraftError(r.error);
    if (!r.error) setDraft("");
  };
  const previous = useMemo(() => {
    const q = draft.trim().toLowerCase();
    return (c?.previousRecipients ?? [])
      .filter((a) => !recipients.some((x) => x.toLowerCase() === a.toLowerCase()))
      .filter((a) => q === "" || a.toLowerCase().includes(q))
      .slice(0, 8);
  }, [c, draft, recipients]);

  const st = c
    ? dealMailFormState({
        documents: c.documents.map((d) => ({ id: d.id, fileSize: null, warning: null })),
        attachments: c.attachments.map((a) => ({ id: a.id, fileSize: a.fileSize, warning: a.warning })),
        pickedDocs, pickedAtts, recipients, subject, body,
        mailConfigured: c.mailConfigured,
        maxTotalBytes: c.limits.maxTotalBytes, maxFiles: c.limits.maxFiles, maxRecipients: c.limits.maxRecipients,
        busy,
      })
    : null;
  const toggle = (set: typeof setPickedDocs) => (id: string) => set((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const submit = async (to: string[], useToken: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await dealsApi.sendMail(dealId, {
        to, subject: subject.trim(), body, documentIds: pickedDocs, attachmentIds: pickedAtts, sender, clientToken: useToken,
      });
      setResult(r);
      onSent();
      // 送れなかった宛先だけ送り直すときは新しい鍵(下のボタンで作る)。
    } catch (e) {
      const code = e instanceof DealApiError ? e.code : null;
      const d = afterDealSendError(code);
      if (d.renewToken) setToken(safeUuidV4());
      if (code === "SEND_FAILED") onSent();
      setError(
        d.unknown
          ? "送れたか分かりません(通信が切れました)。もう一度押すと、送れていたかを確かめます(2通目は出ません)"
          : errorText(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const retryFailed = () => {
    if (!result) return;
    const failed = failedRecipients(result.results);
    if (failed.length === 0) return;
    const next = safeUuidV4();
    setToken(next);
    setRecipients(failed);
    setResult(null);
    void submit(failed, next);
  };

  const failedCount = result ? failedRecipients(result.results).length : 0;
  const unknownCount = result ? result.results.filter((r) => r.state === "unknown" || r.state === "sending").length : 0;

  const footer = result ? (
    <div className="flex gap-2">
      {failedCount > 0 && (
        <Button variant="secondary" onClick={retryFailed} disabled={busy}>送れなかった宛先にもう一度送る</Button>
      )}
      <Button onClick={onClose} disabled={busy}>閉じる</Button>
    </div>
  ) : (
    <div className="flex gap-2">
      <Button variant="secondary" onClick={onClose} disabled={busy}>やめる</Button>
      <Button onClick={() => void submit(recipients, token)} disabled={!st?.canSend}>
        {busy ? "送信中…" : `${recipients.length}人に送る`}
      </Button>
    </div>
  );

  const fromPreview = c
    ? sender === "self"
      ? `${c.me.name}（${c.companyName}）`
      : "メール設定の差出人のまま"
    : "";

  return (
    <ModalShell size="lg" title="メールで送る" onClose={busy ? undefined : onClose} footer={footer}>
      {loadError ? (
        <p role="alert" className="text-sm text-rose-600">{loadError}</p>
      ) : !c || !st ? (
        <p className="text-sm text-gray-500">読み込み中…</p>
      ) : result ? (
        <div className="space-y-2 text-sm" data-pii-protected="true" data-pii-surface="dashboard">
          <p className="font-medium">
            {failedCount === 0 && unknownCount === 0 ? "全員に送りました。" : "送り終わりました。結果を確かめてください。"}
          </p>
          <ul className="space-y-1">
            {result.results.map((r) => (
              <li key={r.recipientId} className="flex flex-wrap gap-2">
                <span>{r.to}</span>
                <span className={STATE_CLS[r.state]}>{DEAL_MAIL_STATE_LABEL[r.state]}</span>
              </li>
            ))}
          </ul>
          {unknownCount > 0 && (
            <p className={WARN_CLS}>「届いたか分かりません」の宛先は、自動では送り直しません。相手に届いたか確かめてください。</p>
          )}
          <p className="text-xs text-gray-500">
            {result.selfCopy === "sent"
              ? "控えを自分に送りました。"
              : result.selfCopy === "skipped"
                ? "控えは送っていません(自分のメールアドレスが登録されていないか、宛先に自分が入っています)。"
                : "控えを自分に送れませんでした(相手へのメールには影響ありません)。"}
          </p>
          {error && <p role="alert" className="rounded bg-rose-50 px-2 py-1 text-rose-700 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          {!c.mailConfigured && (
            <p className={WARN_CLS}>
              管理画面のメール設定が必要です。<a href="/admin/mail-settings" className="underline">メール設定を開く</a>
            </p>
          )}
          <div>
            <span className="text-xs text-gray-500">宛先(最大 {c.limits.maxRecipients} 人)</span>
            <div className="flex flex-wrap items-center gap-1" data-pii-protected="true" data-pii-surface="dashboard">
              {recipients.map((r) => (
                <span key={r} className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200">
                  {r}
                  <Button variant="ghost" size="sm" className="px-1 py-0" aria-label={`${r} を外す`} disabled={busy}
                    onClick={() => setRecipients((l) => l.filter((x) => x !== r))}>
                    <X className="h-3 w-3" />
                  </Button>
                </span>
              ))}
            </div>
            <input
              aria-label="宛先を足す"
              type="email"
              value={draft}
              readOnly={busy}
              placeholder="メールアドレスを入れて Enter・会社名で業者を探せます"
              onChange={(e) => { setDraft(e.target.value); setDraftError(null); }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(draft); }
              }}
              onBlur={() => { if (draft.includes("@")) add(draft); }}
              className={`${inputCls} mt-1`}
            />
            {draftError && <span className="text-xs font-bold text-rose-600">{draftError}</span>}
            {(shownAgents.length > 0 || previous.length > 0) && (
              <div className="mt-1 space-y-1 rounded border border-gray-200 p-1 dark:border-gray-700" data-pii-protected="true" data-pii-surface="dashboard">
                {shownAgents.length > 0 && <p className="text-xs text-gray-500">業者一覧</p>}
                {shownAgents.map((a) => (
                  <Button key={a.id} variant="ghost" size="sm" className="w-full justify-start text-left" disabled={busy}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => add(a.email ?? "")}>
                    {`${a.companyName}${a.branchName ? ` ${a.branchName}` : ""} ・ ${a.email}`}
                  </Button>
                ))}
                {previous.length > 0 && <p className="text-xs text-gray-500">この取引で前に送った宛先</p>}
                {previous.map((p) => (
                  <Button key={p} variant="ghost" size="sm" className="w-full justify-start text-left" disabled={busy}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => add(p)}>
                    {p}
                  </Button>
                ))}
              </div>
            )}
            <p className="mt-1 text-xs text-gray-500">1人ずつ別のメールで送ります（ほかの宛先は見えません）</p>
          </div>

          <fieldset>
            <legend className="text-xs text-gray-500">差出人</legend>
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-1">
                <input type="radio" name="deal-mail-sender" checked={sender === "self"} disabled={busy || !c.me.email} onChange={() => setSender("self")} />
                自分
              </label>
              <label className="flex items-center gap-1">
                <input type="radio" name="deal-mail-sender" checked={sender === "info"} disabled={busy} onChange={() => setSender("info")} />
                info(会社の代表アドレス)
              </label>
            </div>
            <p className="mt-1 text-xs text-gray-500" data-pii-protected="true" data-pii-surface="dashboard">
              {`相手に見える名前: ${fromPreview}`}
              {c.fromAddress ? ` ・ 送るアドレス: ${c.fromAddress}` : ""}
              {sender === "self" && c.me.email ? ` ・ 返信先: ${c.me.email}` : " ・ 返信先: 送るアドレスのまま"}
            </p>
            {!c.me.email && <p className="text-xs text-gray-500">自分のメールアドレスが登録されていないため「自分」は選べません。</p>}
          </fieldset>

          <label className="block">
            <span className="text-xs text-gray-500">件名</span>
            <input aria-label="件名" value={subject} readOnly={busy} onChange={(e) => setSubject(e.target.value)} maxLength={c.limits.subject} className={inputCls} />
            {st.subjectTooLong && <span className="text-xs font-bold text-rose-600">{`件名は ${c.limits.subject} 文字までです。短くしてください`}</span>}
          </label>
          <label className="block">
            <span className="text-xs text-gray-500">本文</span>
            <textarea aria-label="本文" value={body} readOnly={busy} onChange={(e) => setBody(e.target.value)} rows={8} maxLength={c.limits.body} className={inputCls} />
            {st.bodyTooLong && <span className="text-xs font-bold text-rose-600">{`本文は ${c.limits.body} 文字までです。短くしてください`}</span>}
          </label>

          <fieldset>
            <legend className="text-xs text-gray-500">発行した書類(PDF)</legend>
            {c.documents.length === 0 ? (
              <p className="text-xs text-gray-500">PDF の書類はまだありません。</p>
            ) : (
              <ul className="space-y-1">
                {c.documents.map((d) => (
                  <li key={d.id}>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={pickedDocs.includes(d.id)} disabled={busy} onChange={() => toggle(setPickedDocs)(d.id)} />
                      <span>{d.title}</span>
                      <span className="text-xs text-gray-500">{`第${d.version}版`}</span>
                      {jstDate(d.issuedAt) && <span className="text-xs text-gray-500">{`${jstDate(d.issuedAt)} 発行`}</span>}
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <fieldset>
            <legend className="text-xs text-gray-500">取引の添付ファイル</legend>
            {c.attachments.length === 0 ? (
              <p className="text-xs text-gray-500">送れる添付ファイルはありません。</p>
            ) : (
              <ul className="space-y-1">
                {c.attachments.map((a) => (
                  <li key={a.id}>
                    <label className="flex flex-wrap items-center gap-2">
                      <input type="checkbox" checked={pickedAtts.includes(a.id)} disabled={busy} onChange={() => toggle(setPickedAtts)(a.id)} />
                      <span>{a.fileName}</span>
                      <span className="text-xs text-gray-500">{mb(a.fileSize)}</span>
                      {jstDate(a.createdAt) && <span className="text-xs text-gray-500">{`${jstDate(a.createdAt)} 登録`}</span>}
                    </label>
                    {a.warning && pickedAtts.includes(a.id) && <p className={`ml-6 text-xs ${WARN_CLS}`}>{a.warning}</p>}
                  </li>
                ))}
              </ul>
            )}
          </fieldset>

          <p className={`text-xs ${st.tooLarge ? "font-bold text-rose-600" : "text-gray-500"}`}>
            {`添付ファイルの合計 ${mb(st.total)} / ${limitLabel(c.limits.maxTotalBytes)}`}
            {st.hasUnknownSize && "(発行した書類の大きさは、送るときに確かめます)"}
            {st.tooLarge && `(${limitLabel(c.limits.maxTotalBytes)} を超えています。ファイルを減らしてください)`}
          </p>
          {st.tooMany && <p className="text-xs font-bold text-rose-600">{`一度に送れるのは ${c.limits.maxFiles} ファイルまでです`}</p>}
          {st.warnings.map((w) => <p key={w} className={WARN_CLS}>{w}</p>)}
          <p className="text-xs text-gray-500">
            {c.me.email ? "控えを自分に送ります(ファイルは付けません)。" : "自分のメールアドレスが登録されていないため、控えは送りません。"}
          </p>
          {error && <p role="alert" className="rounded bg-rose-50 px-2 py-1 text-rose-700 dark:bg-rose-950 dark:text-rose-200">{error}</p>}
        </div>
      )}
    </ModalShell>
  );
}
