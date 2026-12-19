"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BarChart3, Calculator, FileSpreadsheet, FileText, Loader2, Mail, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dealsApi, dealDocumentFileUrl, errorText, type DealDocumentView, type DealMailSendView } from "@/lib/deals/client";
import { formatJaDateTime } from "@/lib/format-datetime";
import BusinessDocsSection from "./business-docs-section";
import DealMailSendDialog from "./deal-mail-send-dialog";

const LINK_CLS =
  "inline-flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800";

/**
 * 書類タブ(設計 §5)。発行した書類の履歴と、書類を作る画面への入口・決済の書類の発行(段5)。
 * 履歴はタブを開いたときに読み直す(資金計画表の画面で発行して戻ってきたときも新しいものが出る)。
 */
export default function DealDocumentsPanel({ dealId, active, resale, onIssued }: { dealId: string; active: boolean; resale: boolean; onIssued?: () => void }) {
  const [docs, setDocs] = useState<DealDocumentView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  // 「メールで送る」の小窓(null=閉じている・配列=最初に選んでおく書類)。
  const [mailDocs, setMailDocs] = useState<string[] | null>(null);
  const [mailTick, setMailTick] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    dealsApi.documents(dealId)
      .then((r) => { if (alive) { setDocs(r.documents); setError(null); } })
      .catch((e) => { if (alive) setError(`発行の履歴を読み込めませんでした: ${errorText(e)}`); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [dealId, active, tick]);

  const reload = () => {
    setLoading(true);
    setTick((t) => t + 1);
    onIssued?.();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/deals/${dealId}/funding-plan`} className={LINK_CLS}>
          <Calculator className="h-4 w-4" />
          資金計画表を作る・発行する
        </Link>
        {/* 事業計画書は買取再販の取引だけ(依頼書 4.2)。 */}
        {resale && (
          <Link href={`/deals/${dealId}/business-plan`} className={LINK_CLS}>
            <BarChart3 className="h-4 w-4" />
            事業計画書を作る・発行する
          </Link>
        )}
        <Button variant="secondary" size="sm" onClick={() => setMailDocs([])}>
          <Mail className="h-4 w-4" />
          メールで送る
        </Button>
        <Button variant="ghost" size="sm" onClick={reload} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          読み込み直す
        </Button>
      </div>
      <BusinessDocsSection dealId={dealId} active={active} refresh={tick} onIssued={reload} />
      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">発行の履歴</h3>
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      {docs === null && !error && (
        <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> 読み込み中…</div>
      )}
      {docs !== null && docs.length === 0 && (
        <p className="text-sm text-gray-500 dark:text-gray-400">発行した書類はまだありません。資金計画表{resale ? "・事業計画書" : ""}の画面の「保存して発行」で作れます。</p>
      )}
      {docs !== null && docs.length > 0 && (
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
          {docs.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{d.title}</span>
                <span className="ml-2 text-xs text-gray-500">第{d.version}版</span>
                <span className="block text-xs text-gray-500 dark:text-gray-400">
                  {formatJaDateTime(d.issuedAt)} ・ {d.issuedByName}
                </span>
              </span>
              {d.hasPdf && (
                <a href={dealDocumentFileUrl(dealId, d.id, "pdf")} target="_blank" rel="noopener noreferrer" className={LINK_CLS}>
                  <FileText className="h-4 w-4" />
                  PDF
                </a>
              )}
              {d.hasXlsx && (
                <a href={dealDocumentFileUrl(dealId, d.id, "xlsx")} className={LINK_CLS}>
                  <FileSpreadsheet className="h-4 w-4" />
                  Excel
                </a>
              )}
              {d.hasPdf && (
                <Button variant="secondary" size="sm" onClick={() => setMailDocs([d.id])} aria-label={`${d.title} 第${d.version}版をメールで送る`}>
                  <Mail className="h-4 w-4" />
                  送る
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <DealMailHistory dealId={dealId} active={active} reloadKey={mailTick + tick} />
      {mailDocs !== null && (
        <DealMailSendDialog
          dealId={dealId}
          initialDocIds={mailDocs}
          onClose={() => setMailDocs(null)}
          onSent={() => setMailTick((t) => t + 1)}
        />
      )}
    </div>
  );
}

const STATE_TEXT: Record<string, string> = { 送信済み: "text-teal-700 dark:text-teal-300", 送信中: "text-gray-500" };
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)}MB`;

/** メールの送付履歴(新しい順)。行を押すと宛先ごとの結果と付けたファイルを開く。 */
function DealMailHistory({ dealId, active, reloadKey }: { dealId: string; active: boolean; reloadKey: number }) {
  const [items, setItems] = useState<DealMailSendView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    dealsApi.mailSends(dealId)
      .then((r) => { if (alive) { setItems(r.items); setError(null); } })
      .catch((e) => { if (alive) setError(`メールの送付履歴を読み込めませんでした: ${errorText(e)}`); });
    return () => { alive = false; };
  }, [dealId, active, reloadKey]);
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">メールの送付履歴</h3>
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      {items !== null && items.length === 0 && (
        <p className="text-sm text-gray-500 dark:text-gray-400">メールで送った記録はまだありません。</p>
      )}
      {items !== null && items.length > 0 && (
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
          {items.map((s) => {
            const to = s.recipients.filter((r) => !r.isSelfCopy);
            const done = to.filter((r) => r.state === "送信済み").length;
            return (
              <li key={s.id} className="px-3 py-2 text-sm">
                <Button variant="ghost" size="sm" className="w-full justify-start text-left" onClick={() => setOpenId((o) => (o === s.id ? null : s.id))}>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium" data-pii-protected="true" data-pii-surface="dashboard">{s.subject}</span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      {`${formatJaDateTime(s.createdAt)} ・ ${s.sentByName} ・ ${to.length}人中 ${done}人に送信済み ・ ${s.attachments.length}ファイル`}
                    </span>
                  </span>
                </Button>
                {openId === s.id && (
                  <div className="mt-1 space-y-1 pl-3 text-xs" data-pii-protected="true" data-pii-surface="dashboard">
                    <ul>
                      {s.recipients.map((r) => (
                        <li key={r.id}>
                          {`${r.isSelfCopy ? "控え ・ " : ""}${r.to} ・ `}
                          <span className={STATE_TEXT[r.state] ?? "text-rose-600"}>{r.state}</span>
                        </li>
                      ))}
                    </ul>
                    <p className="text-gray-500">{s.senderMode === "self" ? "差出人: 自分の名前で送信" : "差出人: info のまま送信"}</p>
                    <ul>
                      {s.attachments.map((a) => <li key={`${a.kind}-${a.id}`}>{`${a.fileName}(${mb(a.fileSize)})`}</li>)}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
