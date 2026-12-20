"use client";

import { useRef, useState } from "react";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSaveAction } from "@/hooks/use-save-action";
import { Field, SelectBox, inputCls, optionsOf } from "./form-parts";
import { ContactCheck } from "@/components/ui/contact-check";
import { DealBrokerSearch } from "./deal-broker-search";
import { DealPlaceField, DealPlaceSaveNotice, revealPlaceBlock } from "./deal-place-field";
import { dealsApi, DealApiError, errorText, type UserOption } from "@/lib/deals/client";
import { applyBrokerPick, basicFormFromDeal, basicPatch, rebaseBasicForm, type BasicForm } from "@/lib/deals/forms";
import { placeBlocks } from "@/lib/deals/place";
import type { DealView } from "@/lib/deals/view";
import {
  DEAL_BUSINESS_TYPE_LABELS, DEAL_STATUS_LABELS, DEAL_TRADE_SIDE_LABELS, type PropertyKindDef,
} from "@/lib/deals/constants";

export default function DealBasicPanel({
  deal, canChangeStatus, canChangeAssignee, canMoveCaseStatus, users, kinds, onSaved, onCaseStatusNotChanged,
}: {
  deal: DealView; canChangeStatus: boolean; canChangeAssignee: boolean; canMoveCaseStatus: boolean;
  users: UserOption[]; kinds: PropertyKindDef[]; onSaved: () => Promise<void>;
  /** 保存のたびに呼ぶ。状態を変えるとこのパネルは作り直されるので、知らせは親が持つ。 */
  onCaseStatusNotChanged: (notChanged: boolean) => void;
}) {
  const fresh = basicFormFromDeal(deal);
  const freshKey = JSON.stringify(fresh);
  const [form, setForm] = useState<BasicForm>(fresh);
  // 取引が読み直されたら(保存・「決済・引渡し」の完了で状態が変わったなど)、触っていない欄だけ新しい値にする。
  // 作り直すと保存前の入力が消えるため、作り直さずに合わせる(@codex #766 P2)。描画中に前の値と比べて1回だけ直す。
  const [base, setBase] = useState<{ key: string; form: BasicForm }>({ key: freshKey, form: fresh });
  if (base.key !== freshKey) {
    setForm((f) => rebaseBasicForm(f, base.form, fresh));
    setBase({ key: freshKey, form: fresh });
  }
  // 画面の動きの改善 P1a(M01): 押した瞬間に「保存中」・終わったら「保存しました」。走っている間の2回目は何もしない。
  const saveAction = useSaveAction();
  const saving = saveAction.state === "saving";
  const [message, setMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const set = <K extends keyof BasicForm>(k: K, v: BasicForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const userOptions = users.map((u) => ({ value: u.id, label: u.name }));
  const patch = basicPatch(form, deal);
  const dirty = Object.keys(patch).length > 0;
  // 足りない欄があるときも保存ボタンは押せるままにする。押したら理由をボタンの横に出し、その欄へ動かす
  // (押せないボタンは「押しても反応が無い」に見える・2026-12-10 実機確認)。
  const blocks = placeBlocks([
    { label: "契約場所", value: form.contractPlace },
    { label: "決済場所", value: form.settlementPlace },
  ]);
  const rootRef = useRef<HTMLDivElement>(null);

  const save = () => {
    if (saving) return;
    if (blocks.length > 0) {
      revealPlaceBlock(rootRef.current, blocks[0]);
      return;
    }
    if (!dirty) return;
    void saveAction.run(async () => {
      setMessage(null);
      try {
        const res = await dealsApi.update(deal.id, { version: deal.version, ...patch });
        onCaseStatusNotChanged(res.caseStatusNotChanged === true);
        await onSaved();
        return true;
      } catch (e) {
        const text = e instanceof DealApiError && e.code === "VERSION_CONFLICT"
          ? "ほかの人が先に更新しました。画面を読み込み直してから、もう一度入力してください。"
          : errorText(e);
        setMessage({ kind: "err", text });
        return false;
      }
    });
  };

  const staff = (k: "assigneeId" | "licensedAgentId" | "salesStaffId" | "opsStaffId", label: string) => (
    <Field label={label} hint={k === "assigneeId" && !canChangeAssignee ? "管理者と担当者だけが変えられます" : undefined}>
      <SelectBox label={label} value={form[k]} onChange={(v) => set(k, v)} options={userOptions} allowEmpty disabled={k === "assigneeId" && !canChangeAssignee} sheet />
    </Field>
  );

  return (
    <div className="space-y-5" ref={rootRef} data-pm-dirty={dirty ? "" : undefined}>
      {message && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{message.text}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="状態" hint={!canChangeStatus ? "管理者と担当者だけが変えられます" : !deal.propertyId ? undefined : canMoveCaseStatus ? "物件の案件ステータスと連動します" : "物件の編集権限がないため、案件ステータスは変わりません"}>
          <SelectBox label="状態" value={form.status} onChange={(v) => set("status", v)} options={optionsOf(DEAL_STATUS_LABELS)} disabled={!canChangeStatus} sheet />
        </Field>
        <Field label="事業区分">
          <SelectBox label="事業区分" value={form.businessType} onChange={(v) => set("businessType", v)} options={optionsOf(DEAL_BUSINESS_TYPE_LABELS)} />
        </Field>
        {form.businessType === "brokerage" ? (
          <Field label="取引態様">
            <SelectBox label="取引態様" value={form.tradeSide} onChange={(v) => set("tradeSide", v)} options={optionsOf(DEAL_TRADE_SIDE_LABELS)} allowEmpty />
          </Field>
        ) : (
          <p className="self-end pb-2 text-xs text-gray-500">買取再販では、自社が買主にも売主にもなります。</p>
        )}
        <Field label="物件種別">
          <SelectBox label="物件種別" value={form.propertyKind} onChange={(v) => set("propertyKind", v)} options={kinds.map((k) => ({ value: k.key, label: k.label }))} allowEmpty />
        </Field>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <input type="checkbox" checked={form.hasOc} onChange={(e) => set("hasOc", e.target.checked)} />
          オーナーチェンジ(賃貸中のまま売買)
        </label>
      </div>

      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">担当</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        {staff("assigneeId", "担当者")}
        {staff("licensedAgentId", "宅建士")}
        {staff("salesStaffId", "営業担当")}
        {staff("opsStaffId", "業務担当")}
      </div>

      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">契約・決済</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="契約日時">
          <input type="datetime-local" value={form.contractAt} onChange={(e) => set("contractAt", e.target.value)} aria-label="契約日時" className={inputCls} />
        </Field>
        <DealPlaceField label="契約場所" allowBank={false} value={form.contractPlace} onChange={(v) => set("contractPlace", v)} />
        <Field label="決済日時">
          <input type="datetime-local" value={form.settlementAt} onChange={(e) => set("settlementAt", e.target.value)} aria-label="決済日時" className={inputCls} />
        </Field>
        <DealPlaceField label="決済場所" allowBank value={form.settlementPlace} onChange={(v) => set("settlementPlace", v)} />
      </div>

      <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">相手方の仲介会社</h3>
      <DealBrokerSearch onPick={(hit) => setForm((f) => applyBrokerPick(f, hit))} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="会社名">
          <input value={form.brokerCompany} onChange={(e) => set("brokerCompany", e.target.value)} maxLength={200} aria-label="相手方の仲介会社" className={inputCls} />
        </Field>
        <Field label="担当">
          <input value={form.brokerStaff} onChange={(e) => set("brokerStaff", e.target.value)} maxLength={100} aria-label="相手方の担当" className={inputCls} />
        </Field>
        <Field label="電話">
          {/* M24: 桁が違えば離れたときだけ知らせる(保存は止めない)。 */}
          <ContactCheck kind="tel" value={form.brokerTel}>
            {(check) => (
              <input value={form.brokerTel} onChange={(e) => set("brokerTel", e.target.value)} {...check} maxLength={50} aria-label="相手方の電話" className={`${inputCls} pr-8`} />
            )}
          </ContactCheck>
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={save}
          // 「保存しました」の間は押せる見た目のまま(変えていないので押しても何もしない)。
          disabled={saving || (!dirty && blocks.length === 0 && saveAction.state !== "done")}
          loading={saving}
          loadingLabel="保存中"
          done={saveAction.state === "done"}
          doneLabel="保存しました"
        >
          <Save className="h-4 w-4" />
          保存
        </Button>
        <DealPlaceSaveNotice blocks={blocks} />
      </div>
    </div>
  );
}
