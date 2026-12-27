"use client";

import { useEffect, useMemo, useState } from "react";
import { FileOutput, FileText, Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModalShell } from "@/components/ui/modal-shell";
import { ReasonButton } from "@/components/ui/reason-button";
import { ISSUE_TARGET, issueBlockedReason } from "@/lib/deals/issue-blocked-reason";
import { Field, inputCls } from "./form-parts";
import { DocFormFields } from "./doc-form-fields";
import { clearFormValues, fitFormValues } from "@/lib/deals/documents/forms/values";
import type { FormValues } from "@/lib/deals/documents/forms/types";
import { appendLines, missingLines } from "@/lib/deals/documents/missing-lines";
import { NEEDS_SELLER_PARTY, NEEDS_SELLER_PARTY_MESSAGE } from "@/lib/deals/documents/business/receipt-issuer";
import { useDraftAutosave, useDraftExists, useRestoredDraft } from "@/hooks/use-draft";
import { DraftRestoredNotice, DraftTooLargeNotice } from "@/components/drafts/draft-notices";
import { dealDocumentDraftKey, parseDealDocumentDraft, sameAsInitial, type DealDocumentDraft } from "@/lib/drafts/screens/deal-document";
import { CHECKLIST_TEXT_MAX } from "@/lib/deals/checklist";
import { BELONGINGS_LINES_MAX, SELLER_COST_ROWS_MAX, lineCount } from "@/lib/deals/documents/business/settlement-guide-limits";
import { dealsApi, dealDocumentFileUrl, DealApiError, errorText, type AvailableDocument } from "@/lib/deals/client";
import { useIssueCrosscheck } from "./use-issue-crosscheck";
import { MEDIATION_GUIDE_KEYS, defaultMediationGuides } from "@/lib/deals/documents/mediation-guides";
import { PayMethodsField, payEntriesOf, payEntriesToSend } from "./checklist-pay-field";

const RECEIPTS = new Set(["deposit_receipt", "balance_receipt", "settlement_receipt"]);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const CHECKLISTS = new Set(["checklist_contract", "checklist_settlement"]);
const payOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** 書類タブのまとまり(一覧表の group と同じ順)。 */
const GROUPS = [
  { key: "contract", label: "契約・媒介の書類" },
  { key: "settlement", label: "決済の書類" },
  { key: "other", label: "そのほかの書類" },
  { key: "oc", label: "OC の書類" },
  { key: "checklist", label: "書類確認書" },
] as const;
type Issued = { id: string; title: string; version: number };
/** 発行の結果。also = 一緒に出した書類(媒介契約書と説明書)・alsoFailed = 一緒に出せなかったときの知らせ。 */
type IssueDone = Issued & { also?: Issued[]; alsoFailed?: string };
type KeyRow = { label: string; count: string };
const keyRowsOf = (v: unknown): KeyRow[] => (Array.isArray(v) ? (v as KeyRow[]) : []);
/** 番号も本数も空の行(送らない=全部空なら手書きの欄5行で出る・2026-11-14 発注者)。 */
const keyRowBlank = (k: KeyRow) => k.label.trim() === "" && k.count.trim() === "";
/** 鍵の行が出せる形か(空の行か、本数が 1〜99。番号・種類は空でもよい)。 */
const keyRowOk = (k: KeyRow) => keyRowBlank(k) || (/^\d+$/.test(k.count.trim()) && Number(k.count) >= 1 && Number(k.count) <= 99);
/**
 * 鍵受領書の小窓の鍵の行の初めの値 = 取引の物件タブの「鍵」で記録した行(本数は文字に)。記録が無ければ空の1行。
 * (2026-11-26 発注者「鍵の番号・種類と本数を記録しておく箇所」)
 */
export function keyFormRowsOf(recorded: unknown): KeyRow[] {
  const rows = Array.isArray(recorded)
    ? (recorded as { label?: unknown; count?: unknown }[])
      .filter((r) => r && typeof r.count === "number")
      .map((r) => ({ label: typeof r.label === "string" ? r.label : "", count: String(r.count) }))
    : [];
  return rows.length ? rows : [{ label: "", count: "" }];
}
type CostRow = { label: string; amount: string };
const costRowsOf = (v: unknown): CostRow[] => (Array.isArray(v) ? (v as CostRow[]) : []);
/** 金額の欄の文字(数で来た初期値・控えも文字にそろえる)。 */
const yenText = (v: unknown) => (typeof v === "number" ? String(v) : str(v));
/** 空か、0 以上の整数(桁区切りのカンマは可)。 */
export const optionalYenOk = (v: unknown) => { const t = yenText(v).replace(/,/g, "").trim(); return t === "" || (/^\d{1,13}$/.test(t) && Number(t) <= 1_000_000_000_000); };
/** 送るときの金額(空は null)。 */
export const optionalYenToSend = (v: unknown) => { const t = yenText(v).replace(/,/g, "").trim(); return t === "" ? null : Number(t); };
/** 諸費用の行が出せる形か(項目名があり、金額が 0 以上の整数)。 */
const costRowOk = (r: CostRow) => r.label.trim() !== "" && /^\d{1,13}$/.test(r.amount.replace(/,/g, ""));

/** 領収書で空欄で出る部分の知らせ(発行は止めない・2026-11-05 発注者)。精算金・自社発行も同じひな形なので出す(2026-12-15)。 */
export function PartyReceiptNotes({ notes }: { notes: string[] }) {
  if (!notes.length) return null;
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="status">
      <p>この領収書は、次の部分を空欄で出します(手で書き入れられます)。</p>
      <ul className="mt-1 list-disc pl-5">{notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </div>
  );
}

/** 発行できない理由。売主の当事者がいない手付金・残金の領収書は登録を促す文(2026-11-06 発注者)・ほかは「〜が無いと出せません」。 */
export function BlockingNotice({ blocking }: { blocking: string[] }) {
  if (!blocking.length) return null;
  const others = blocking.filter((b) => b !== NEEDS_SELLER_PARTY);
  return (
    <div className="space-y-1 text-sm text-red-600 dark:text-red-400" role="alert">
      {others.length > 0 && <p>{others.join("・")}が無いと出せません。取引の画面で入れてください。</p>}
      {blocking.includes(NEEDS_SELLER_PARTY) && <p>{NEEDS_SELLER_PARTY_MESSAGE}</p>}
    </div>
  );
}

/**
 * 契約のご案内: 今の当事者で作った初めの値にあって、お持ちいただくものの欄に無い行の知らせ(2026-11-15 発注者)。
 * 小窓は前回の入力から始まるので、あとから当事者が変わって増えた行(委任状・実印 など)に気づけるようにする。
 * 勝手には足さない(「足す」を押したときだけ欄の末尾に入れる)。
 */
export function BelongingsAddNotice({ lines, onAdd }: { lines: string[]; onAdd: () => void }) {
  if (!lines.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="status">
      <p>今の当事者では{lines.map((l) => `「${l}」`).join("")}も初めの値に入ります。</p>
      <Button variant="secondary" size="sm" onClick={onAdd}>足す</Button>
    </div>
  );
}

/** 仲介手数料のお支払い先の欄(残金決済のご案内の買主様・売主様・2026-12-15)。 */
function BrokeragePayeeField({ value, onChange }: { value: unknown; onChange: (v: string | null) => void }) {
  return (
    <Field label="仲介手数料のお支払い先">
      <textarea value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)} maxLength={300} rows={2} aria-label="仲介手数料のお支払い先" className={inputCls} />
      <span className="mt-0.5 block text-xs text-gray-500">初めは「お金の受け渡し」の仲介手数料の払い方と口座が入ります。空にすると「(当日までにご案内いたします)」と出します。</span>
    </Field>
  );
}

/** 空欄が無いときの一言。準備チェックリストは種類を選ぶまで発行できないので、「そろっています」とは言わない(2026-11-15)。 */
export function ReadyNotice({ needsKind }: { needsKind: boolean }) {
  return <p className="text-sm text-gray-600 dark:text-gray-400">{needsKind ? "種類を選んでください。" : "必要な項目はそろっています。"}</p>;
}

/**
 * 空欄があるときの確認。準備チェックリストで種類を選んでいない間は「空欄のまま出す」も押せないので、
 * 一覧の前に「種類を選んでください。」を出す(押せない理由が分かるように・2026-11-16 実機確認314)。
 */
export function MissingNotice({ missing, needsKind }: { missing: string[]; needsKind: boolean }) {
  return (
    <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="alert">
      {needsKind && <p className="font-medium">種類を選んでください。</p>}
      <p>次の項目が空欄です。取引の画面で入れるか、空欄のまま出してください。</p>
      <ul className="mt-1 list-disc pl-5">{missing.map((m) => <li key={m}>{m}</li>)}</ul>
    </div>
  );
}

/**
 * 業務書類(段5)。その取引で出せる書類を並べ、「発行」→ 出す前の確認(空欄の項目・発行のときに選ぶもの)→ 発行。
 * 空欄があっても発行できる(「空欄のまま出す」)。判定はサーバーの一覧表の結果をそのまま出す(設計 §4.3)。
 */
/** refresh = 書類タブの「読み込み直す」の回数(押したら出せる書類と取引の版も読み直す・最終レビュー)。 */
export default function BusinessDocsSection({ dealId, active, refresh, onIssued }: { dealId: string; active: boolean; refresh: number; onIssued: () => void }) {
  const [docs, setDocs] = useState<AvailableDocument[] | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<AvailableDocument | null>(null);
  const [done, setDone] = useState<IssueDone | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    dealsApi.availableDocuments(dealId)
      .then((r) => { if (alive) { setDocs(r.documents); setVersion(r.version); setError(null); } })
      .catch((e) => { if (alive) setError(`出せる書類を読み込めませんでした: ${errorText(e)}`); });
    return () => { alive = false; };
  }, [dealId, active, tick, refresh]);

  return (
    <section className="space-y-2">
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      {docs === null && !error && <div className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> 読み込み中…</div>}
      {done && (
        <p className="flex flex-wrap items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200" role="status">
          {done.title} 第{done.version}版を発行しました。
          <a href={dealDocumentFileUrl(dealId, done.id, "pdf")} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
            <FileText className="h-4 w-4" />
            PDF を開く
          </a>
          {(done.also ?? []).map((a) => (
            <span key={a.id} className="inline-flex flex-wrap items-center gap-2">
              あわせて {a.title} 第{a.version}版も発行しました。
              <a href={dealDocumentFileUrl(dealId, a.id, "pdf")} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
                <FileText className="h-4 w-4" />
                PDF を開く
              </a>
            </span>
          ))}
        </p>
      )}
      {done?.alsoFailed && (
        <p className="text-sm text-red-600 dark:text-red-400" role="alert">{done.alsoFailed}</p>
      )}
      {docs && GROUPS.map((g) => {
        const list = docs.filter((d) => d.group === g.key);
        if (!list.length) return null;
        return (
          <div key={g.key} className="space-y-1.5">
            <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">{g.label}</h3>
            <ul className="flex flex-wrap gap-2">
              {list.map((d) => (
                <li key={d.docType}>
                  <DocButton dealId={dealId} doc={d} onOpen={() => { setDone(null); setOpen(d); }} />
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {open && (
        <IssueDialog
          key={open.docType}
          dealId={dealId}
          doc={open}
          version={version}
          guides={open.docType === "mediation" ? (docs ?? []).filter((d) => (MEDIATION_GUIDE_KEYS as readonly string[]).includes(d.docType)) : []}
          onCancel={() => setOpen(null)}
          onDone={(r) => { setOpen(null); setDone(r); setTick((t) => t + 1); onIssued(); }}
        />
      )}
    </section>
  );
}

/** 小窓の初めの値(前回の入力・初期値)。鍵の行の本数・諸費用の金額は入力しやすいよう文字で持ち、送るときに数にする。 */
function initialValuesOf(doc: AvailableDocument): Record<string, unknown> {
  if (doc.docType === "key_receipt") return { ...doc.defaults, keys: keyFormRowsOf(doc.defaults.keys) };
  if (doc.docType === "settlement_guide_seller") {
    return { ...doc.defaults, costs: (doc.defaults.costs as { label: string; amount: number }[] ?? []).map((r) => ({ label: r.label, amount: String(r.amount) })) };
  }
  return doc.defaults;
}

/**
 * 控えから続けるときの初めの値。項目の表のある書類は、書式が変わる前の控えの合わない項目だけ初めの値に戻す
 * (そのまま送ると発行で 422 になる・2026-10-30)。dropped = 戻した項目があった(小窓で知らせる)。
 */
export function restoredValuesOf(
  doc: Pick<AvailableDocument, "form" | "issuers">, saved: Record<string, unknown> | undefined, initial: Record<string, unknown>,
): { values: Record<string, unknown>; dropped: boolean } {
  if (!saved) return { values: initial, dropped: false };
  // 領収書: 控えの発行者が今は選べない(手付金・残金の「自社」を外した・2026-11-06 / 当事者を消した)なら初めの値に戻す。
  if (doc.issuers && !doc.issuers.some((i) => i.value === saved.issuer)) return { values: { ...saved, issuer: initial.issuer }, dropped: true };
  if (!doc.form) return { values: saved, dropped: false };
  return fitFormValues(doc.form, saved, initial as FormValues);
}

/** 書類のボタン。入力の途中の控えがあれば「(入力の途中)」を添える(サーバー描画では出さない)。 */
function DocButton({ dealId, doc: d, onOpen }: { dealId: string; doc: AvailableDocument; onOpen: () => void }) {
  const hasDraft = useDraftExists(dealDocumentDraftKey(dealId, d.docType));
  return (
    <Button variant="secondary" size="sm" onClick={onOpen}>
      <FileOutput className="h-4 w-4" />
      {d.label}
      {d.missing.length > 0 && <span className="ml-1 text-xs text-amber-700 dark:text-amber-400">(空欄 {d.missing.length})</span>}
      {hasDraft && <span className="ml-1 text-xs text-indigo-700 dark:text-indigo-300">(入力の途中)</span>}
    </Button>
  );
}

function IssueDialog({ dealId, doc, version, guides, onCancel, onDone }: {
  dealId: string; doc: AvailableDocument; version: number;
  /** 媒介契約書と一緒に出せる「媒介契約の前の説明書」(この取引で出せるものだけ・媒介契約書のときだけ渡す)。 */
  guides: AvailableDocument[];
  onCancel: () => void; onDone: (r: IssueDone) => void;
}) {
  // 入力の控え(別の画面へ移って戻っても続きから・設計 第2段階 §3.2)。× と「入力に戻る」は残し、発行の成功と「最初からやり直す」で消す。
  const draftKeyValue = dealDocumentDraftKey(dealId, doc.docType);
  const restored = useRestoredDraft(draftKeyValue, parseDealDocumentDraft);
  const [initial] = useState(() => initialValuesOf(doc));
  const [start] = useState(() => restoredValuesOf(doc, restored?.data.values, initial));
  const [values, setValues] = useState<Record<string, unknown>>(start.values);
  // 古い控えの合わない項目を初めの値に戻したことの知らせ(2026-10-30)
  const [outdated, setOutdated] = useState(start.dropped);
  const [restoredShown, setRestoredShown] = useState(restored != null);
  const draftData = useMemo<DealDocumentDraft>(() => ({ rev: 1, values }), [values]);
  const isEmpty = useMemo(() => sameAsInitial(initial), [initial]);
  const draft = useDraftAutosave(draftKeyValue, draftData, isEmpty, restored);
  const discardDraft = () => {
    draft.discard();
    setValues(initial);
    setRestoredShown(false);
    setOutdated(false);
  };
  const crosscheck = useIssueCrosscheck(dealId, doc.docType);
  const [issuing, setBusy] = useState(false);
  // 発行の前の照合を読んでいる間も押せない。
  const busy = issuing || crosscheck.checking;
  const [error, setError] = useState<string | null>(null);
  const set = (k: string, v: unknown) => {
    // 両手の取引: 依頼の内容・宛先(売主様用⇔買主様用)を切り替えたら、その分の前回の入力(無ければ初めの値)に入れ替える。
    // 売主様用の入力を買主様用に持ち込まない(発注者決定 2026-10-29)。
    const switched = doc.rememberBy === k && typeof v === "string" ? doc.starts?.[v] : undefined;
    setValues((x) => (switched && x[k] !== v ? { ...switched } : { ...x, [k]: v }));
  };
  // 媒介契約書: 一緒に出す説明書。依頼の内容を切り替えたら、その内容の初めの選び方に戻す(売却=売却用・購入=購入用・交換=両方)。
  const guideKeys = guides.map((g) => g.docType);
  const [guidePick, setGuidePick] = useState<{ kind: unknown; keys: string[] } | null>(null);
  const pickedGuides: string[] = guidePick && guidePick.kind === values.requestKind ? guidePick.keys : defaultMediationGuides(values.requestKind, guideKeys);
  const toggleGuide = (key: string, on: boolean) => setGuidePick({
    kind: values.requestKind, keys: guideKeys.filter((k) => (k === key ? on : pickedGuides.includes(k))),
  });
  const receipt = RECEIPTS.has(doc.docType);
  const issuer = doc.issuers?.find((i) => i.value === values.issuer) ?? null;
  // 個人の発行者は、非課税か課税かを決めるまで発行できない(設計 §4.3)。
  const needsDecision = receipt && issuer?.individual === true && values.exempt == null;
  const matters = Array.isArray(values.matters) ? (values.matters as string[]) : [];
  const keyRows = keyRowsOf(values.keys);
  // 前の版の下書きには登記費用・抹消のご案内の項目が無い=そのときは初期値を使う。
  const registrationFee = values.registrationFee === undefined ? doc.defaults.registrationFee : values.registrationFee;
  const cancellationNotice = (values.cancellationNotice === undefined ? doc.defaults.cancellationNotice : values.cancellationNotice) === true;
  const costRows = costRowsOf(values.costs);
  // 残金決済のご案内(買主様・売主様)は1ページだけ(2026-12-15 発注者「2ページにはしない」)。上限を超えたら出せない。
  const settlementGuide = doc.docType === "settlement_guide" || doc.docType === "settlement_guide_seller";
  const tooMany = settlementGuide
    ? [
      ...(doc.docType === "settlement_guide_seller" && costRows.length > SELLER_COST_ROWS_MAX
        ? [`諸費用は${SELLER_COST_ROWS_MAX}行までです(今 ${costRows.length}行)。同じ種類の費用を1行にまとめてください。`] : []),
      ...(lineCount(str(values.belongings)) > BELONGINGS_LINES_MAX
        ? [`お持ちいただくものは${BELONGINGS_LINES_MAX}行までです(今 ${lineCount(str(values.belongings))}行)。`] : []),
    ]
    : [];
  // 仲介手数料のお支払い先: 当社がこの相手から受け取る取引だけ欄を出す(初めの値に入っているときだけ)。前の版の控えに無ければ初めの値。
  const showBrokeragePayee = settlementGuide && "brokeragePayee" in doc.defaults;
  const brokeragePayee = values.brokeragePayee === undefined ? doc.defaults.brokeragePayee : values.brokeragePayee;
  // 委任状は委任する事項が1つ以上になるまで発行できない(サーバーも 422)。鍵受領書は書きかけの行(番号だけで本数が無いなど)があるうちは出せない。
  // 準備チェックリストは種類を選ぶまで出せない(押せない条件と、出す前の確認の一言で同じものを使う)。
  const needsKind = doc.docType === "prep_checklist" && !str(values.kind);
  const incomplete = (doc.docType === "power_of_attorney" && !matters.length && !str(values.otherMatter).trim())
    || (doc.docType === "key_receipt" && !keyRows.every(keyRowOk))
    || (doc.docType === "settlement_guide_seller" && !costRows.every(costRowOk))
    || (doc.docType === "settlement_guide" && !optionalYenOk(registrationFee))
    || tooMany.length > 0
    || needsKind;
  // 画面の動きの改善 P1b(M50): 押せない理由と直す場所(上と同じ条件から1つ選ぶだけ。条件は変えない)。
  const blockedReason = issueBlockedReason({
    blocking: doc.blocking.length,
    needsDecision: !!needsDecision,
    needsKind,
    noMatters: doc.docType === "power_of_attorney" && !matters.length && !str(values.otherMatter).trim(),
    keysIncomplete: doc.docType === "key_receipt" && !keyRows.every(keyRowOk),
    costsIncomplete: doc.docType === "settlement_guide_seller" && !costRows.every(costRowOk),
    feeInvalid: doc.docType === "settlement_guide" && !optionalYenOk(registrationFee),
    tooMany,
    tooManyIsCosts: doc.docType === "settlement_guide_seller" && costRows.length > SELLER_COST_ROWS_MAX,
  });
  const setCost = (i: number, patch: Partial<CostRow>) => set("costs", costRows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const setKey = (i: number, patch: Partial<KeyRow>) => set("keys", keyRows.map((k, j) => (j === i ? { ...k, ...patch } : k)));
  const choices = doc.choices ?? {};
  // 契約のご案内: 選んでいる宛先の、今の当事者での初めの値にあって欄に無い行(前回の入力のあとで当事者が変わった分)。
  // 宛先ごとに見るので、売主様あての値を買主様あてに持ち込まない。出したことの無い宛先は欄が初めの値なので空(2026-11-15 発注者)。
  const addable = doc.docType === "contract_guide"
    ? missingLines(str(values.belongings), str(doc.freshDefaults?.[str(values.addressee)]?.belongings))
    : [];
  const pay = payOf(values.pay);
  // 契約のご案内は、選んでいる宛先の当事者が空欄かどうかで出す前の確認を作り直す(サーバーは初めの値の宛先で見る)。
  // 準備チェックリストの種類はこの小窓で選ぶので、選んだら「物件の種別」を外す。
  const missing = doc.docType === "contract_guide"
    ? [...doc.missing.filter((m) => m !== "売主" && m !== "買主"), ...(choices.addresseeMissing ?? []).filter((c) => c.value === values.addressee).map((c) => c.label)]
    : doc.docType === "prep_checklist"
      ? doc.missing.filter((m) => m !== "物件の種別" || !str(values.kind))
      // 媒介契約書は、選んでいる依頼の内容(売却=売主・購入=買主)で「依頼者」を作り直す。
      : doc.docType === "mediation"
        ? [
          ...((choices.clientMissing ?? []).some((c) => c.value === (values.requestKind === "purchase" ? "buyer" : "seller")) ? ["依頼者"] : []),
          ...doc.missing.filter((m) => m !== "依頼者"),
        ]
        : doc.missing;

  const issue = async () => {
    setBusy(true);
    setError(null);
    try {
      const options = receipt
        ? { ...values, exempt: issuer?.individual ? values.exempt ?? null : null, receivedOn: str(values.receivedOn) || null }
        : doc.docType === "key_receipt"
          ? { ...values, keys: keyRows.filter((k) => !keyRowBlank(k)).map((k) => ({ label: k.label.trim(), count: Number(k.count) })), receivedOn: str(values.receivedOn) || null }
          : doc.docType === "power_of_attorney"
            ? { ...values, otherMatter: str(values.otherMatter).trim() || null, signedOn: str(values.signedOn) || null }
            : doc.docType === "landlord_change_notice" || doc.docType === "manager_change_notice"
              ? { ...values, changeOn: str(values.changeOn) || null }
              : doc.docType === "settlement_guide_seller"
                ? {
                  ...values, costs: costRows.map((r) => ({ label: r.label.trim(), amount: Number(r.amount.replace(/,/g, "")) })), cancellationNotice,
                  ...(showBrokeragePayee ? { brokeragePayee: brokeragePayee ?? null } : {}),
                }
                : doc.docType === "settlement_guide"
                  ? { ...values, registrationFee: optionalYenToSend(registrationFee), ...(showBrokeragePayee ? { brokeragePayee: brokeragePayee ?? null } : {}) }
                : CHECKLISTS.has(doc.docType)
                  ? { ...values, pay: Object.fromEntries(Object.entries(pay).map(([k, v]) => [k, payEntriesToSend(payEntriesOf(v))])) }
                  : values;
      const r = await dealsApi.issueDocument(dealId, doc.docType, version, options);
      // 媒介契約書を出せたら、選んだ説明書を続けて出す。説明書だけ失敗しても媒介契約書は出ている=そのことを知らせる。
      const also: Issued[] = [];
      const failed: string[] = [];
      if (doc.docType === "mediation") {
        for (const g of guides.filter((x) => pickedGuides.includes(x.docType))) {
          try {
            const a = await dealsApi.issueDocument(dealId, g.docType, version);
            also.push({ id: a.id, title: a.title, version: a.version });
          } catch (e) {
            failed.push(`${g.label}(${errorText(e)})`);
          }
        }
      }
      draft.close();
      onDone({
        id: r.id, title: r.title, version: r.version, also,
        ...(failed.length ? { alsoFailed: `媒介契約書は発行しましたが、${failed.join("・")}は発行できませんでした。書類の一覧から発行し直してください。` } : {}),
      });
    } catch (e) {
      setError(e instanceof DealApiError && e.code === "VERSION_CONFLICT"
        ? "取引がほかの人に更新されました。書類タブを開き直してから、もう一度発行してください。"
        : errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title={`${doc.label}を発行`}
      size="lg"
      onClose={busy ? undefined : onCancel}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>入力に戻る</Button>
          <ReasonButton
            onClick={() => void crosscheck.guard(() => void issue())}
            disabled={busy || needsDecision || incomplete || doc.blocking.length > 0}
            disabledReason={busy ? null : blockedReason?.reason}
            reasonTargetId={blockedReason?.target}
            reasonPlacement="above"
            loading={busy}
            loadingLabel="発行中"
          >
            {missing.length ? "空欄のまま出す" : "発行する"}
          </ReasonButton>
        </>
      }
    >
      <div className="space-y-4">
        {restored && restoredShown && <DraftRestoredNotice savedAt={restored.savedAt} onDiscard={discardDraft} />}
        {draft.tooLarge && <DraftTooLargeNotice kind="input" />}
        {outdated && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="status">
            書式が新しくなったため、前回の入力の一部を読み込めませんでした。その項目は初めの値に戻しています。確かめてから発行してください。
          </p>
        )}
        <div id={ISSUE_TARGET.blocking}>
          <BlockingNotice blocking={doc.blocking} />
        </div>
        {missing.length > 0 ? (
          <MissingNotice missing={missing} needsKind={needsKind} />
        ) : (
          <ReadyNotice needsKind={needsKind} />
        )}
        {receipt && doc.issuers && (
          <>
            {issuer && <PartyReceiptNotes notes={(choices.partyNotes ?? []).map((n) => n.label)} />}
            {doc.issuers.length > 0 && (
              <Field label="発行者(受け取る人)">
                <select aria-label="発行者" value={str(values.issuer)} onChange={(e) => set("issuer", e.target.value)} className={inputCls}>
                  {doc.issuers.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                </select>
              </Field>
            )}
            {issuer?.individual && (
              <fieldset id={ISSUE_TARGET.exempt} className="space-y-1 text-sm">
                <legend className="text-xs font-medium text-gray-600 dark:text-gray-400">印紙(個人の方が発行するとき・必ず選ぶ)</legend>
                <label className="flex items-center gap-2"><input type="radio" name="exempt" checked={values.exempt === "yes"} onChange={() => set("exempt", "yes")} />非課税(事業用でない物件の売買)</label>
                <label className="flex items-center gap-2"><input type="radio" name="exempt" checked={values.exempt === "no"} onChange={() => set("exempt", "no")} />課税(収入印紙を貼る)</label>
              </fieldset>
            )}
            <Field label="受領日(空なら日付の欄を空けて出す)">
              <input type="date" value={str(values.receivedOn)} onChange={(e) => set("receivedOn", e.target.value)} aria-label="受領日" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">個人の方が発行する領収書には自社の角印を付けず、署名・押印の欄を空けて出します。</p>
          </>
        )}
        {doc.form && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => doc.form && setValues(clearFormValues(doc.form, values))}>すべて空欄に戻す</Button>
              <p className="text-xs text-gray-500">
                {doc.form.blankStyle === "plain"
                  ? "選ばなかった項目は丸を付けずに(書き込み欄は下線のまま)出ます(手で書けます)。"
                  : "選ばなかった項目は □ を並べた空欄で出ます(手で書けます)。"}
                全部空欄のまま出すと、手書き用の書式になります。前に発行したことがあれば、そのときの入力が初めから入っています。
                {doc.rememberBy === "requestKind" && "依頼の内容を切り替えると、その依頼の内容で前に出したときの入力に入れ替わります(両手の取引の売却用・購入用)。"}
              </p>
            </div>
            <DocFormFields form={doc.form} values={values} onChange={set} />
          </>
        )}
        {doc.docType === "mediation" && guides.length > 0 && (
          <fieldset className="space-y-1 rounded-md border border-gray-200 px-3 py-2 text-sm dark:border-gray-800">
            <legend className="px-1 text-xs font-medium text-gray-600 dark:text-gray-400">媒介契約の前の説明書も一緒に発行しますか？</legend>
            {guides.map((g) => (
              <label key={g.docType} className="flex items-center gap-2">
                <input type="checkbox" checked={pickedGuides.includes(g.docType)} onChange={(e) => toggleGuide(g.docType, e.target.checked)} />
                {g.label}
              </label>
            ))}
            <p className="text-xs text-gray-500">依頼の内容が売却なら売却用、購入なら購入用、交換なら両方に初めからチェックが入ります。外すと媒介契約書だけを出します。</p>
          </fieldset>
        )}
        {doc.docType === "prep_checklist" && (
          <>
            <Field label="種類">
              <select id={ISSUE_TARGET.kind} aria-label="準備チェックリストの種類" value={str(values.kind)} onChange={(e) => set("kind", e.target.value || null)} className={inputCls}>
                <option value="">(選んでください)</option>
                {(choices.kind ?? []).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </Field>
            <p className="text-xs text-gray-500">項目は「取引の設定」の書類確認書・準備チェックリストの項目から入ります(「使う書類」で書類確認書だけにした項目は入りません)。済・担当の欄は空けて出します。</p>
          </>
        )}
        {doc.docType === "contract_guide" && (
          <>
            <Field label="宛先">
              <select aria-label="宛先" value={str(values.addressee)} onChange={(e) => set("addressee", e.target.value)} className={inputCls}>
                {(choices.addressee ?? []).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </Field>
            <Field label="お持ちいただくもの(1行に1つ)">
              <textarea value={str(values.belongings)} onChange={(e) => set("belongings", e.target.value || null)} maxLength={CHECKLIST_TEXT_MAX} rows={4} aria-label="お持ちいただくもの" className={inputCls} />
            </Field>
            <BelongingsAddNotice lines={addable} onAdd={() => set("belongings", appendLines(str(values.belongings), addable))} />
            <Field label="ご連絡事項(空なら載せない)">
              <textarea value={str(values.notes)} onChange={(e) => set("notes", e.target.value || null)} maxLength={500} rows={3} aria-label="ご連絡事項" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">前に発行したことがあれば、そのときの入力が初めから入っています。宛先を切り替えると、その宛先で前に出したときの入力に入れ替わります(両手の取引の売主様あて・買主様あて)。</p>
          </>
        )}
        {doc.docType === "completion_confirmation" && (
          <>
            <Field label="お引き渡し完了したもの(1行に1つ・チェック欄は空けて出す)">
              <textarea value={str(values.handover)} onChange={(e) => set("handover", e.target.value || null)} maxLength={CHECKLIST_TEXT_MAX} rows={6} aria-label="お引き渡し完了したもの" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">署名・押印の欄は空けて出します。前に発行したことがあれば、そのときの入力が初めから入っています。</p>
          </>
        )}
        {doc.docType === "settlement_guide" && (
          <>
            <Field label="登記費用(司法書士へのお支払い・初めは取引の費用・空なら「司法書士よりご案内」)">
              <div className="flex items-center gap-2">
                <input id={ISSUE_TARGET.fee} value={yenText(registrationFee)} onChange={(e) => set("registrationFee", e.target.value)} inputMode="numeric" aria-label="登記費用" className={`${inputCls} w-40`} />
                <span className="text-sm">円</span>
              </div>
            </Field>
            <p className="text-xs text-gray-500">登記費用は「決済時のお支払額」には入れず、別の表で出します。「当日ご用意いただく金額の合計」には、決済時のお支払額に登記費用と仲介手数料の当日分(当社が買主様から受け取る取引だけ)を足して出します。</p>
            {showBrokeragePayee && <BrokeragePayeeField value={brokeragePayee} onChange={(v) => set("brokeragePayee", v)} />}
            <Field label="お振込先">
              <textarea value={str(values.payee)} onChange={(e) => set("payee", e.target.value || null)} maxLength={300} rows={2} aria-label="お振込先" className={inputCls} />
            </Field>
            <Field label="お持ちいただくもの(1行に1つ)">
              <textarea id={ISSUE_TARGET.belongings} value={str(values.belongings)} onChange={(e) => set("belongings", e.target.value || null)} maxLength={500} rows={4} aria-label="お持ちいただくもの" className={inputCls} />
            </Field>
          </>
        )}
        {doc.docType === "settlement_guide_seller" && (
          <>
            <div id={ISSUE_TARGET.costs} className="space-y-1.5">
              <p className="text-xs font-medium text-gray-600 dark:text-gray-400">諸費用(お受取額から差し引くもの・初めは取引の費用)</p>
              {costRows.map((r, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input value={r.label} onChange={(e) => setCost(i, { label: e.target.value })} maxLength={50} placeholder="例: 抵当権などの抹消費用" aria-label={`諸費用の項目 ${i + 1}`} className={inputCls} />
                  <input value={r.amount} onChange={(e) => setCost(i, { amount: e.target.value })} inputMode="numeric" aria-label={`諸費用の金額 ${i + 1}`} className={`${inputCls} w-36`} />
                  <span className="text-sm">円</span>
                  <Button variant="secondary" size="sm" aria-label={`諸費用の${i + 1}行目を消す`} onClick={() => set("costs", costRows.filter((_, j) => j !== i))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {costRows.length < SELLER_COST_ROWS_MAX && (
                <Button variant="secondary" size="sm" onClick={() => set("costs", [...costRows, { label: "", amount: "" }])}>
                  <Plus className="h-4 w-4" />
                  諸費用の行を足す
                </Button>
              )}
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={cancellationNotice} onChange={(e) => set("cancellationNotice", e.target.checked)} className="mt-1" />
              <span>
                抵当権などの抹消のご案内を入れる
                <span className="block text-xs text-gray-500">謄本に抵当権などが残っているか、取引の費用に抹消費用があると、初めからチェックが入ります。金額は、諸費用に「抹消」を含む行があればその金額、無ければ「司法書士よりご案内」と出します。</span>
              </span>
            </label>
            {showBrokeragePayee && <BrokeragePayeeField value={brokeragePayee} onChange={(v) => set("brokeragePayee", v)} />}
            <Field label="お受け取りの口座(空なら「当日までにお知らせください」)">
              <textarea value={str(values.receiveTo)} onChange={(e) => set("receiveTo", e.target.value || null)} maxLength={300} rows={2} aria-label="お受け取りの口座" className={inputCls} />
            </Field>
            <Field label="お持ちいただくもの(1行に1つ)">
              <textarea id={ISSUE_TARGET.belongings} value={str(values.belongings)} onChange={(e) => set("belongings", e.target.value || null)} maxLength={500} rows={4} aria-label="お持ちいただくもの" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">残代金+精算金−諸費用=当日のお受取額を出します。</p>
          </>
        )}
        {tooMany.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200" role="alert">
            <p className="font-medium">このままでは1ページに入りません(残金決済のご案内は1ページで出します)。</p>
            <ul className="mt-1 list-disc pl-5">{tooMany.map((m) => <li key={m}>{m}</li>)}</ul>
          </div>
        )}
        {doc.docType === "settlement_guide_parties" && (
          <>
            <Field label="宛名(空なら「関係者各位」)">
              <input value={str(values.addressee)} onChange={(e) => set("addressee", e.target.value || null)} maxLength={200} placeholder="例: ○○司法書士事務所 御中" aria-label="宛名" className={inputCls} />
            </Field>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={values.showPrice === true} onChange={(e) => set("showPrice", e.target.checked)} className="mt-1" />
              <span>
                売買価格を載せる
                <span className="block text-xs text-gray-500">初めは載せません。手付金・残代金・精算の内訳・振込先の口座は、チェックにかかわらず載せません。</span>
              </span>
            </label>
            <Field label="一覧に足す関係者(金融機関など・1行に1つ)">
              <textarea value={str(values.others)} onChange={(e) => set("others", e.target.value || null)} maxLength={500} rows={2} placeholder="例: ○○銀行 ○○支店 ご担当 ○○様" aria-label="一覧に足す関係者" className={inputCls} />
            </Field>
            <Field label="当日の流れ(1行に1つ)">
              <textarea value={str(values.flow)} onChange={(e) => set("flow", e.target.value || null)} maxLength={1000} rows={6} aria-label="当日の流れ" className={inputCls} />
            </Field>
            <Field label="備考(空なら載せない)">
              <textarea value={str(values.notes)} onChange={(e) => set("notes", e.target.value || null)} maxLength={500} rows={2} aria-label="備考" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">司法書士・金融機関・相手方の仲介会社など、当事者以外の方へ渡す版です。売主様・買主様は名前だけを載せ、住所・連絡先は載せません。司法書士・相手方の仲介会社は、取引に入っている会社名・担当・電話を載せます。</p>
          </>
        )}
        {doc.docType === "power_of_attorney" && (
          <>
            <Field label="委任する人(委任者)">
              <select aria-label="委任者" value={str(values.principal)} onChange={(e) => set("principal", e.target.value)} className={inputCls}>
                {(choices.principal ?? []).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </Field>
            <Field label="委任を受ける人(代理人)">
              <select aria-label="代理人" value={str(values.agent)} onChange={(e) => set("agent", e.target.value)} className={inputCls}>
                {(choices.agent ?? []).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </Field>
            <fieldset id={ISSUE_TARGET.matters} className="space-y-1 text-sm">
              <legend className="text-xs font-medium text-gray-600 dark:text-gray-400">委任する事項(1つ以上)</legend>
              {(choices.matters ?? []).map((m) => (
                <label key={m.value} className="flex items-center gap-2">
                  <input type="checkbox" checked={matters.includes(m.value)}
                    onChange={(e) => set("matters", e.target.checked ? [...matters, m.value] : matters.filter((x) => x !== m.value))} />
                  {m.label}
                </label>
              ))}
            </fieldset>
            <Field label="そのほかに委任する事項(任意)">
              <input value={str(values.otherMatter)} onChange={(e) => set("otherMatter", e.target.value)} maxLength={200} aria-label="そのほかに委任する事項" className={inputCls} />
            </Field>
            <Field label="日付(空なら日付の欄を空けて出す)">
              <input type="date" value={str(values.signedOn)} onChange={(e) => set("signedOn", e.target.value)} aria-label="日付" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">委任者の署名・押印の欄は空けて出します。</p>
          </>
        )}
        {doc.docType === "key_receipt" && (
          <>
            <Field label="受け取る人(受領者)">
              <select aria-label="受領者" value={str(values.receiver)} onChange={(e) => set("receiver", e.target.value)} className={inputCls}>
                {(choices.receiver ?? []).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </Field>
            <div id={ISSUE_TARGET.keys} className="space-y-1.5">
              <p className="text-xs font-medium text-gray-600 dark:text-gray-400">鍵の番号・種類と本数</p>
              {keyRows.map((k, i) => (
                <div key={i} className="flex items-center gap-2">
                  <input value={k.label} onChange={(e) => setKey(i, { label: e.target.value })} maxLength={50} placeholder="例: 玄関 No.12" aria-label={`鍵の番号・種類 ${i + 1}`} className={inputCls} />
                  <input value={k.count} onChange={(e) => setKey(i, { count: e.target.value })} inputMode="numeric" aria-label={`本数 ${i + 1}`} className={`${inputCls} w-20`} />
                  <span className="text-sm">本</span>
                  <Button variant="secondary" size="sm" aria-label={`${i + 1}行目を消す`} onClick={() => set("keys", keyRows.filter((_, j) => j !== i))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {keyRows.length < 30 && (
                <Button variant="secondary" size="sm" onClick={() => set("keys", [...keyRows, { label: "", count: "" }])}>
                  <Plus className="h-4 w-4" />
                  行を足す
                </Button>
              )}
            </div>
            <Field label="受領日(空なら日付の欄を空けて出す)">
              <input type="date" value={str(values.receivedOn)} onChange={(e) => set("receivedOn", e.target.value)} aria-label="受領日" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">番号が分からないときは、番号の欄を空けて出せます。番号も本数も空のままなら、手で書く空の行を5つ入れて出します。</p>
            <p className="text-xs text-gray-500">受領者の署名・押印の欄は空けて出します(自社が受け取るときも角印は付けません)。</p>
            <p className="text-xs text-gray-500">鍵の行は、この取引の「物件」タブの「鍵」で記録した内容を初めから入れています(ここで直しても記録は変わりません)。</p>
            <p className="text-xs text-gray-500">集合ポストの解除番号・解除方法は、この取引の「物件」タブの「集合ポスト」の内容を載せます(「無」なら載せません)。宅配ボックスの解錠方法は、物件タブの「宅配ボックス」の内容を載せます(「無」なら載せません)。</p>
          </>
        )}
        {doc.docType === "landlord_change_notice" && (
          <>
            <Field label="変更日(初期値は決済日)">
              <input type="date" value={str(values.changeOn)} onChange={(e) => set("changeOn", e.target.value)} aria-label="変更日" className={inputCls} />
            </Field>
            <Field label="賃料のお振込先">
              <textarea value={str(values.payee)} onChange={(e) => set("payee", e.target.value || null)} maxLength={300} rows={2} aria-label="賃料のお振込先" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">賃借人のいる部屋ごとに1枚ずつ作ります。売主・買主の押印の欄は空けて出します。</p>
          </>
        )}
        {doc.docType === "manager_change_notice" && (
          <>
            <Field label="変更日(初期値は決済日)">
              <input type="date" value={str(values.changeOn)} onChange={(e) => set("changeOn", e.target.value)} aria-label="変更日" className={inputCls} />
            </Field>
            <Field label="賃料などのご送金先">
              <textarea value={str(values.payee)} onChange={(e) => set("payee", e.target.value || null)} maxLength={300} rows={2} aria-label="賃料などのご送金先" className={inputCls} />
            </Field>
            <p className="text-xs text-gray-500">管理会社ごとに1枚ずつ、売主・買主の連名で作ります(OC タブの「管理会社」が宛名です)。押印の欄と、管理会社に書いていただく欄は空けて出します。</p>
          </>
        )}
        {doc.docType === "rent_roll" && (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={values.showTenant === true} onChange={(e) => set("showTenant", e.target.checked)} />
              賃借人の名前を出す
            </label>
            <p className="text-xs text-gray-500">チェックが無ければ、名前の代わりに「入居中」と出します。渡す相手に名前を見せてよいか確かめてから付けてください。</p>
          </>
        )}
        {CHECKLISTS.has(doc.docType) && (
          <>
            {(choices.payItems ?? []).map((it) => {
              const total = (choices.payTotals ?? []).find((t) => t.value === it.value)?.label;
              return (
                <PayMethodsField
                  key={it.value} label={it.label} total={total ? Number(total) : null}
                  value={payEntriesOf(pay[it.value])} onChange={(v) => set("pay", { ...pay, [it.value]: v })}
                />
              );
            })}
            <p className="text-xs text-gray-500">チェック欄は空けて出します(紙に手で付けてください)。持参する金額は決済の計算と取引の値を使います。</p>
          </>
        )}
        {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
        {crosscheck.dialog}
      </div>
    </ModalShell>
  );
}
