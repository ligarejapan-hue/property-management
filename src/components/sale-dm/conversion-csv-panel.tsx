"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { saleDmConversionCsvUrl } from "@/lib/api-client";

/**
 * Google 広告のオフラインコンバージョン用 CSV の出力(広告の成約データを送り返す準備・2026-12-20 発注者)。
 * 出すのはクリックID・段階・日時だけ。広告管理画面の「クリック ID を使ったコンバージョンのインポート」に手でアップロードする。
 * 権限はサーバーで確かめる(今ある売却DMの CSV 出力と同じ)。断られたら理由をここに出す。
 */
export function ConversionCsvPanel() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "error" | "info"; text: string } | null>(null);

  const download = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(saleDmConversionCsvUrl(from, to), { credentials: "same-origin" });
      if (!res.ok) {
        let text = "CSV を出力できませんでした";
        try {
          const j = (await res.json()) as { error?: { message?: string }; message?: string };
          text = j.error?.message ?? j.message ?? text;
        } catch {
          // 本文が JSON でなければ決まった文言のまま。
        }
        setMessage({ kind: "error", text });
        return;
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "google-ads-conversions.csv";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      const lines = (await blob.text()).split("\r\n").filter((l) => l !== "").length - 2;
      setMessage({ kind: "info", text: lines > 0 ? `${lines}行を出力しました。` : "出力する段階がありませんでした(見出しだけの CSV です)。" });
    } catch {
      setMessage({ kind: "error", text: "CSV を出力できませんでした" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-900" data-conversion-csv-panel="1">
      <h2 className="text-sm font-semibold text-gray-800 dark:text-gray-100">広告の成約データ(Google 広告用 CSV)</h2>
      <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
        広告ページからの申込で、Google のクリックIDがあり「その後の段階」を記録したものを出します。中身はクリックID・段階(査定実施・媒介契約・成約)・日時だけです。
        Google 広告の「クリック ID を使ったコンバージョンのインポート」にアップロードしてください。要確認の申込は出しません。
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <label className="inline-flex items-center gap-1">
          <span>段階の日付</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="期間の始め" className="rounded-md border border-gray-300 px-1.5 py-1 dark:border-gray-700 dark:bg-gray-900" />
        </label>
        <span>〜</span>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="期間の終わり" className="rounded-md border border-gray-300 px-1.5 py-1 dark:border-gray-700 dark:bg-gray-900" />
        <span className="text-gray-500">(空なら全部)</span>
        <Button type="button" size="sm" disabled={busy} onClick={() => void download()}>
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
          CSV を出力
        </Button>
      </div>
      {message ? (
        <p className={`mt-1 text-xs ${message.kind === "error" ? "text-red-600" : "text-gray-600 dark:text-gray-400"}`} role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
