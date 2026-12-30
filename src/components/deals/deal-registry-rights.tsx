"use client";

import { useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { dealsApi, errorText } from "@/lib/deals/client";
import type { RegistryRightsResultView, RegistryRightsView } from "@/lib/deals/registry-rights";
import { REGISTRY_PAGE_LIMIT_NOTE } from "@/lib/registry-strike/history";

const FORMER_LABEL = { cancelled: "抹消済み", transferred: "移転済み", renamed: "変更前の氏名" } as const;

const dateJa = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" });

/**
 * 物件の謄本の登記の現況(設計 §4.6.1)。確認用で、取引のデータには書き込まない。
 * 土地のある物件は土地・建物(筆・棟)ごとに分けて出す(数値照合と同じ読み方)。ほかは全部事項の最新の1件。
 * 物件の無い取引・全部事項の添付が無い取引では何も出さない。権利者名は「所有者の閲覧」もある人だけ(サーバーで伏せる)。
 */
export function DealRegistryRights({ dealId, propertyId }: { dealId: string; propertyId: string | null }) {
  const [rights, setRights] = useState<RegistryRightsResultView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!propertyId) return;
    let alive = true;
    dealsApi.registryRights(dealId)
      .then((r) => { if (alive) { setRights(r.rights); setError(null); } })
      .catch((e) => { if (alive) setError(`謄本の登記の現況を読み込めませんでした: ${errorText(e)}`); });
    return () => { alive = false; };
  }, [dealId, propertyId]);

  if (!propertyId) return null;
  if (error) return <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>;
  if (!rights || rights.status === "none") return null;
  if (rights.status === "parts") {
    const count = (side: string) => rights.parts.filter((p) => p.side === side).length;
    const seen: Record<string, number> = {};
    return (
      <div className="space-y-3">
        {rights.gap && <Caution>謄本を確認してください({rights.gap})。</Caution>}
        {rights.parts.map((p, i) => {
          seen[p.side] = (seen[p.side] ?? 0) + 1;
          const label = count(p.side) > 1 ? `${p.side}(${seen[p.side]}通目)` : p.side;
          return (
            <div key={i} className="space-y-1" data-testid="registry-rights-part">
              <p className="text-xs font-semibold text-gray-700 dark:text-gray-300">{label}</p>
              <RightsBody rights={p.view} />
            </div>
          );
        })}
      </div>
    );
  }
  return <RightsBody rights={rights} />;
}

function Caution({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="status">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      {children}
    </p>
  );
}

/** 謄本1通ぶんの登記の現況。(テストから描けるように公開) */
export function RightsBody({ rights }: { rights: RegistryRightsView }) {
  if (rights.status === "none") return null;
  if (rights.status === "unreadable") {
    if (rights.pageLimit) return <Caution>{REGISTRY_PAGE_LIMIT_NOTE}</Caution>;
    return <Caution>謄本を確認してください(添付の全部事項から登記の現況を判定できませんでした)。</Caution>;
  }
  const from = `謄本(全部事項・${dateJa(rights.attachmentCreatedAt)} 添付)`;
  if (!rights.activeRights.length && !rights.cautions.length && !rights.notes.length) {
    return (
      <div className="space-y-2">
        <p className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          {from}では、抵当権などは残っていません。
        </p>
        <Struck rights={rights} />
      </div>
    );
  }
  return (
    <div className="space-y-2">
    <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="status">
      {rights.activeRights.length > 0 && (
        <>
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            抵当権などが残っています({rights.activeRights.length}件・{from})
          </p>
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left"><th className="py-1 pr-2">順位</th><th className="py-1 pr-2">目的</th><th className="py-1 pr-2">債権額・極度額</th><th className="py-1">権利者</th></tr>
            </thead>
            <tbody>
              {rights.activeRights.map((r) => (
                <tr key={`${r.rank}-${r.purpose}`} className="border-t border-amber-200 dark:border-amber-900">
                  <td className="py-1 pr-2 tabular-nums">{r.rank}番</td>
                  <td className="py-1 pr-2">{r.purpose}</td>
                  <td className="py-1 pr-2">{r.amount ?? "—"}</td>
                  <td className="py-1">{r.holder ?? "(所有者の閲覧の権限がある人だけに表示)"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs">決済時の書類確認書に、抹消の依頼・抹消費用・抹消書類の受け取りを自動で足します。</p>
        </>
      )}
      {rights.cautions.length > 0 && (
        <p className="flex items-center gap-2 font-semibold">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          注意: {rights.cautions.map((c) => `${c.section} ${c.rank}番 ${c.purpose}`).join("・")}が残っています。
        </p>
      )}
      {rights.notes.length > 0 && <ul className="list-disc pl-5 text-xs">{rights.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </div>
    <Struck rights={rights} />
    </div>
  );
}

/** 抹消済みの事項(消さずに残す・今の権利の判定には入っていない)。古いサーバーの返事には無い。 */
function Struck({ rights }: { rights: Extract<RegistryRightsView, { status: "ok" }> }) {
  const s = rights.struck;
  if (!s) return null;
  const total = s.cancelled.kouku + s.cancelled.otsuku;
  if (total === 0 && s.formerOwnerCount === 0) return null;
  const badge = "inline-block whitespace-nowrap rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 ring-1 ring-gray-200 dark:bg-gray-800 dark:text-gray-300 dark:ring-gray-700";
  return (
    <details className="rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-600 dark:border-gray-800 dark:text-gray-400" data-testid="registry-struck">
      <summary className="cursor-pointer font-medium">
        抹消済みの事項(登記 {total}件{s.formerOwnerCount > 0 ? `・過去の名義人 ${s.formerOwnerCount}名` : ""})
      </summary>
      <p className="mt-2 text-xs">下線のある事項(抹消事項)と、あとの登記で消えたものです。今の所有者・残っている権利には入れていません。</p>
      {s.formerOwnerCount > 0 && (s.formerOwners.length > 0 ? (
        <table className="mt-2 w-full text-xs">
          <thead>
            <tr className="text-left"><th className="py-1 pr-2">順位</th><th className="py-1 pr-2">過去の名義人</th><th className="py-1 pr-2">当時の持分</th><th className="py-1">扱い</th></tr>
          </thead>
          <tbody>
            {s.formerOwners.map((f, i) => (
              <tr key={i} className="border-t border-gray-200 dark:border-gray-800" data-testid="registry-former-owner">
                <td className="py-1 pr-2 tabular-nums">{f.rank}番</td>
                <td className="py-1 pr-2">{f.name}</td>
                <td className="py-1 pr-2 tabular-nums">{f.share ?? "—"}</td>
                <td className="py-1"><span className={badge}>{FORMER_LABEL[f.reason]}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mt-2 text-xs" data-testid="registry-former-owner-hidden">過去の名義人 {s.formerOwnerCount}名(名前は、所有者の閲覧の権限がある人だけに表示)</p>
      ))}
      {s.entries.length > 0 && (
        <table className="mt-2 w-full text-xs">
          <thead>
            <tr className="text-left"><th className="py-1 pr-2">区</th><th className="py-1 pr-2">順位</th><th className="py-1 pr-2">目的</th><th className="py-1 pr-2">権利者</th><th className="py-1">扱い</th></tr>
          </thead>
          <tbody>
            {s.entries.map((e, i) => (
              <tr key={i} className="border-t border-gray-200 dark:border-gray-800" data-testid="registry-cancelled-entry">
                <td className="py-1 pr-2">{e.section}</td>
                <td className="py-1 pr-2 tabular-nums">{e.rank}番{e.annotation ? `付記${e.annotation}号` : ""}</td>
                <td className="py-1 pr-2">{e.purpose}</td>
                <td className="py-1 pr-2">{e.holder ?? "—"}</td>
                <td className="py-1"><span className={badge}>抹消済み</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}
