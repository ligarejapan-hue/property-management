"use client";

import { useState } from "react";
import { Building2, Plus, Save, Trash2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, SelectBox, inputCls, optionsOf } from "./form-parts";
import { ContactCheck } from "@/components/ui/contact-check";
import { DealSellerCandidates } from "./deal-seller-candidates";
import { dealsApi, DealApiError, errorText, type DealOptions } from "@/lib/deals/client";
import { EMPTY_PARTY_FORM, partyBodyFromForm, partyFormFromView, type PartyForm } from "@/lib/deals/forms";
import type { DealPartyView, DealView } from "@/lib/deals/view";
import { DEAL_PARTY_ROLE_LABELS, DEAL_PARTY_TYPE_LABELS } from "@/lib/deals/constants";
import { customerBadgeOf } from "@/lib/deals/brokerage-paid";

const conflictText = (e: unknown) =>
  e instanceof DealApiError && e.code === "VERSION_CONFLICT"
    ? "ほかの人が先に更新しました。画面を読み込み直してから、もう一度入力してください。"
    : errorText(e);

/** 当事者(売主・買主・代理人・賃借人)。1件ずつ開いて直す。 */
export default function DealPartiesPanel({
  deal, selfParty, canOpenProperty, sellerMismatch = false, onSaved, onOtherChange,
}: {
  deal: DealView; selfParty: DealOptions["selfParty"] | null; canOpenProperty: boolean; sellerMismatch?: boolean;
  /** 開いた欄を保存した・当事者を消した(開いた欄は閉じる)。 */
  onSaved: () => Promise<void>;
  /**
   * 開いた欄とは別の変更(売主の候補を加えた)。開いた欄は保存していないので、画面の「未保存」の印を消さない
   * (画面の動きの改善 P2 M12・@codex P2)。無ければ onSaved。
   */
  onOtherChange?: () => Promise<void>;
}) {
  /** null=閉じている / "new"=新しく足す / それ以外=直している当事者の id */
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<PartyForm>(EMPTY_PARTY_FORM);
  // 開いたときの中身(画面の動きの改善 P2 M12: 開いた欄を直したかを比べる。閉じれば変更なし)。
  const [openedForm, setOpenedForm] = useState<PartyForm>(EMPTY_PARTY_FORM);
  const dirty = editing !== null && JSON.stringify(form) !== JSON.stringify(openedForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<DealPartyView | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const set =<K extends keyof PartyForm>(k: K, v: PartyForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const open = (p: DealPartyView | null) => {
    setError(null);
    setEditing(p ? p.id : "new");
    const next = p ? partyFormFromView(p) : EMPTY_PARTY_FORM;
    setForm(next);
    setOpenedForm(next);
  };
  const fillSelf = () => {
    if (!selfParty) return;
    setForm((f) => ({
      ...f, partyType: "corporation", name: selfParty.name, representative: selfParty.representative ?? "",
      address: selfParty.address ?? "", phone: selfParty.phone ?? "", isSelf: true,
    }));
  };
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      setEditing(null);
      await onSaved();
    } catch (e) {
      setError(conflictText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const body = partyBodyFromForm(form);
    const current = deal.parties.find((p) => p.id === editing);
    return run(() => (current
      ? dealsApi.updateParty(deal.id, current.id, { version: current.version, ...body })
      : dealsApi.addParty(deal.id, body)));
  };
  const sellers = deal.parties.filter((p) => p.role === "seller");
  const hasSellers = sellers.length > 0;
  const addSellers = () => run(async () => {
    const { added } = await dealsApi.addSellersFromOwners(deal.id);
    setNotice(added > 0 ? `物件の所有者 ${added}人を売主に入れました。違う場合は「直す」で直してください。` : "新しく入れる所有者はいません(すでに売主に入っているか、物件に所有者がいません)。");
  });

  return (
    <div className="space-y-4" data-pm-dirty={dirty ? "" : undefined}>
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      {notice && <p className="text-sm text-gray-700 dark:text-gray-300" role="status">{notice}</p>}
      {deal.parties.length === 0 && editing === null && (
        <p className="text-sm text-gray-500 dark:text-gray-400">当事者はまだいません。「当事者を足す」から入れられます。</p>
      )}
      {deal.parties.length > 0 && (
        <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-gray-800 dark:border-gray-800">
          {deal.parties.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <span className="w-16 text-xs text-gray-500">{DEAL_PARTY_ROLE_LABELS[p.role as keyof typeof DEAL_PARTY_ROLE_LABELS] ?? p.role}</span>
              <span className="flex-1">
                {p.name}{p.shareNum && p.shareDen ? `(持分 ${p.shareNum}/${p.shareDen})` : ""}
                <CustomerBadge kind={customerBadgeOf(deal, p.role)} />
                {p.isSelf && <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-700 dark:bg-gray-800 dark:text-gray-300">自社</span>}
              </span>
              <Button variant="ghost" size="sm" onClick={() => open(p)}>直す</Button>
              <Button variant="ghost" size="sm" onClick={() => setDeleting(p)}>
                <Trash2 className="h-4 w-4" />
                消す
              </Button>
            </li>
          ))}
        </ul>
      )}

      {hasSellers && canOpenProperty && deal.propertyId && (
        <DealSellerCandidates
          dealId={deal.id} revision={sellers.map((p) => `${p.id}:${p.version}`).join(",")} mismatch={sellerMismatch}
          onAdded={async (added) => {
            setNotice(`物件の所有者 ${added}人を売主に加えました。違う場合は「直す」で直してください。`);
            await (onOtherChange ?? onSaved)();
          }}
        />
      )}

      {editing === null ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => open(null)}>
            <Plus className="h-4 w-4" />
            当事者を足す
          </Button>
          {/* 売主がいない取引で、物件を開ける人だけ(API も同じ範囲)。売主がいれば上の候補から選ぶ。 */}
          {!hasSellers && canOpenProperty && deal.propertyId && (
            <Button variant="secondary" onClick={() => void addSellers()} disabled={busy}>
              <UserPlus className="h-4 w-4" />
              物件の所有者を売主に入れる
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-4 rounded-lg border border-gray-200 p-4 dark:border-gray-800">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="役割">
              <SelectBox label="役割" value={form.role} onChange={(v) => set("role", v)} options={optionsOf(DEAL_PARTY_ROLE_LABELS)} />
            </Field>
            <Field label="個人・法人">
              <SelectBox label="個人・法人" value={form.partyType} onChange={(v) => set("partyType", v)} options={optionsOf(DEAL_PARTY_TYPE_LABELS)} />
            </Field>
            <Field label="氏名(法人名)">
              <input value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={200} aria-label="氏名(法人名)" className={inputCls} />
            </Field>
            <Field label="代表者">
              <input value={form.representative} onChange={(e) => set("representative", e.target.value)} maxLength={100} aria-label="代表者" className={inputCls} />
            </Field>
            <Field label="住所">
              <input value={form.address} onChange={(e) => set("address", e.target.value)} maxLength={300} aria-label="住所" className={inputCls} />
            </Field>
            <Field label="連絡先">
              {/* M24: 桁が違えば離れたときだけ知らせる(保存は止めない)。 */}
              <ContactCheck kind="tel" value={form.phone}>
                {(check) => (
                  <input value={form.phone} onChange={(e) => set("phone", e.target.value)} {...check} maxLength={50} aria-label="連絡先" className={`${inputCls} pr-8`} />
                )}
              </ContactCheck>
            </Field>
            <Field label="共有持分(分子)">
              <input inputMode="numeric" value={form.shareNum} onChange={(e) => set("shareNum", e.target.value)} aria-label="共有持分(分子)" className={inputCls} />
            </Field>
            <Field label="共有持分(分母)">
              <input inputMode="numeric" value={form.shareDen} onChange={(e) => set("shareDen", e.target.value)} aria-label="共有持分(分母)" className={inputCls} />
            </Field>
          </div>
          {/* 「自社を入れる」で付いた自社の印は、名前を書き換えても残る=ここで外せるようにする(外し忘れると
              お金の受け渡しが「当社 → 当社」のままになる・2027-01-02 実機確認)。 */}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={form.isSelf} onChange={(e) => set("isSelf", e.target.checked)} aria-label="自社(当社が当事者)" className="mt-0.5 h-4 w-4" />
            <span>
              自社(当社がこの当事者)
              <span className="block text-xs text-gray-500">お客様に直したときは外してください。付いたままだと、お金の受け渡しや書類で「当社」として扱います。</span>
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void save()} disabled={busy || !form.name.trim()} loading={busy} loadingLabel="保存中">
              <Save className="h-4 w-4" />
              保存
            </Button>
            {selfParty && (
              <Button variant="secondary" onClick={fillSelf} disabled={busy}>
                <Building2 className="h-4 w-4" />
                自社を入れる
              </Button>
            )}
            <Button variant="ghost" onClick={() => setEditing(null)} disabled={busy}>やめる</Button>
          </div>
        </div>
      )}

      {deleting && (
        <ConfirmDialog
          title="この当事者を消しますか？"
          message={`${deleting.name} を当事者から外します。`}
          confirmLabel="消す"
          onConfirm={() => {
            const p = deleting;
            setDeleting(null);
            void run(() => dealsApi.deleteParty(deal.id, p.id, p.version));
          }}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

/**
 * 当社の顧客/他社の顧客の札(2026-12-15 発注者・案X)。取引態様から出す表示だけ(押せない・入れる所は取引態様の1か所)。
 * 仲介の取引で取引態様が入っている売主・買主にだけ出す。
 */
function CustomerBadge({ kind }: { kind: "ours" | "theirs" | null }) {
  if (!kind) return null;
  return kind === "ours"
    ? <span className="ml-2 rounded-full bg-indigo-50 px-2 py-0.5 text-xs text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">当社の顧客</span>
    : <span className="ml-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-400">他社の顧客</span>;
}
