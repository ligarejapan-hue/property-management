"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { updateSaleDmInquiryStage, type SaleDmInquiryAdConversion } from "@/lib/api-client";
import {
  INQUIRY_STAGES,
  INQUIRY_STAGE_FIELD,
  INQUIRY_STAGE_LABEL,
  parseJstLocalInput,
  toJstLocalInput,
  type InquiryStage,
} from "@/lib/sale-dm-letter/inquiry-stage";

const KIND_LABEL: Record<"google" | "yahoo" | "chatgpt", string> = { google: "Google", yahoo: "Yahoo!", chatgpt: "ChatGPT" };

function formatJst(iso: string): string {
  return new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/**
 * 広告用の公開ページの申込の「その後の段階」(広告の成約データを送り返す準備・2026-12-20 発注者)。
 * 査定実施・媒介契約・成約のそれぞれに日時を入れる・直す・消す。権限はサーバー(stage route)で確かめる=権限が無ければエラーを行に出す。
 * どの広告のクリックIDがあるか(値は出さない)と、Google 広告用の CSV に出るか(gclid があるか=csvEligible)も添える。
 */
export function InquiryStageLine({ inquiryId, adConversion, onChanged }: {
  inquiryId: string;
  adConversion: SaleDmInquiryAdConversion;
  onChanged: () => void | Promise<void>;
}) {
  const [editing, setEditing] = useState<InquiryStage | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = (stage: InquiryStage) => {
    const cur = adConversion.stages[INQUIRY_STAGE_FIELD[stage]];
    setValue(toJstLocalInput(cur ? new Date(cur) : new Date()));
    setEditing(stage);
    setError(null);
  };

  const save = async (stage: InquiryStage, at: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await updateSaleDmInquiryStage(inquiryId, stage, at);
      setEditing(null);
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "段階を記録できませんでした");
    } finally {
      setBusy(false);
    }
  };

  const submit = (stage: InquiryStage) => {
    const d = parseJstLocalInput(value);
    if (!d) {
      setError("日時を入れてください");
      return;
    }
    void save(stage, d.toISOString());
  };

  return (
    <div className="mt-1 space-y-1" data-inquiry-stage-line="1">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-gray-500">その後の段階</span>
        {INQUIRY_STAGES.map((stage) => {
          const at = adConversion.stages[INQUIRY_STAGE_FIELD[stage]];
          return (
            <span key={stage} className="inline-flex items-center gap-1">
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 font-medium ${
                  at
                    ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
                    : "bg-gray-100 text-gray-500 dark:bg-gray-800 dark:text-gray-400"
                }`}
                data-stage={stage}
              >
                {INQUIRY_STAGE_LABEL[stage]} {at ? formatJst(at) : "未"}
              </span>
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => open(stage)}>
                {at ? "直す" : "記録"}
              </Button>
            </span>
          );
        })}
      </div>
      <p className="text-xs text-gray-500">
        広告のクリックID: {adConversion.clickIdKinds.length > 0 ? adConversion.clickIdKinds.map((k) => KIND_LABEL[k]).join("・") : "なし"}
        {adConversion.csvEligible
          ? "(段階を記録すると Google 広告用の CSV に出ます)"
          : adConversion.clickIdKinds.includes("google")
            ? "(gclid が無いため Google 広告用の CSV には出ません)"
            : ""}
      </p>
      {editing ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-1">
            <span>{INQUIRY_STAGE_LABEL[editing]}の日時</span>
            <input
              type="datetime-local"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="rounded-md border border-gray-300 px-1.5 py-1 text-xs dark:border-gray-700 dark:bg-gray-900"
              aria-label={`${INQUIRY_STAGE_LABEL[editing]}の日時`}
            />
          </label>
          <Button type="button" size="sm" disabled={busy} onClick={() => submit(editing)}>
            保存
          </Button>
          {adConversion.stages[INQUIRY_STAGE_FIELD[editing]] ? (
            <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void save(editing, null)}>
              この段階を消す
            </Button>
          ) : null}
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => { setEditing(null); setError(null); }}>
            やめる
          </Button>
        </div>
      ) : null}
      {error ? <p className="text-xs text-red-600" role="alert">{error}</p> : null}
    </div>
  );
}
