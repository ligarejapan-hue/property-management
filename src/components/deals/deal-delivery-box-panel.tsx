"use client";

import { useState } from "react";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Field, inputCls } from "./form-parts";
import { dealsApi, DealApiError, errorText } from "@/lib/deals/client";
import { DEFAULT_DELIVERY_BOX, DELIVERY_BOX_LIMITS, type DeliveryBox } from "@/lib/deals/delivery-box";
import type { DealView } from "@/lib/deals/view";

const conflictText = (e: unknown) =>
  e instanceof DealApiError && e.code === "VERSION_CONFLICT"
    ? "ほかの人が先に更新しました。画面を読み込み直してから、もう一度入力してください。"
    : errorText(e);

type DeliveryBoxForm = { present: boolean; method: string };
const formOf = (b: DeliveryBox): DeliveryBoxForm => ({ present: b.present, method: b.method ?? "" });
// 「無」で保存したら解錠方法は残さない(隠れたまま古い番号を持ち続けない)。
const valueOf = (f: DeliveryBoxForm): DeliveryBox =>
  f.present ? { present: true, method: f.method.trim() || null } : { present: false, method: null };

/**
 * 宅配ボックスの欄(取引の物件タブ・鍵の欄の下・2026-12-15 発注者)。「有」なら解錠方法を鍵受領書に載せる。
 * 「無」の取引は鍵受領書に欄を出さない。
 */
export default function DealDeliveryBoxPanel({ deal, onSaved }: { deal: DealView; onSaved: () => Promise<void> }) {
  const saved = deal.deliveryBox ?? DEFAULT_DELIVERY_BOX;
  const [form, setForm] = useState<DeliveryBoxForm>(() => formOf(saved));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(valueOf(form)) !== JSON.stringify(saved);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await dealsApi.update(deal.id, { version: deal.version, deliveryBox: valueOf(form) });
      await onSaved();
    } catch (e) {
      setError(conflictText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3 rounded-md border border-gray-200 p-4 dark:border-gray-800" aria-labelledby="deal-delivery-box-title" data-pm-dirty={dirty ? "" : undefined}>
      <h3 id="deal-delivery-box-title" className="text-sm font-semibold text-gray-800 dark:text-gray-200">宅配ボックス</h3>
      <Switch checked={form.present} onChange={(present) => setForm((f) => ({ ...f, present }))} label="宅配ボックスの有無" />
      {form.present && (
        <Field label="解錠方法">
          <textarea
            value={form.method}
            onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}
            maxLength={DELIVERY_BOX_LIMITS.method}
            rows={3}
            placeholder="例: 暗証番号 0000。扉の右下のボタンを押してから番号を入れる"
            aria-label="宅配ボックスの解錠方法"
            className={inputCls}
            autoComplete="off"
          />
          <span className="mt-0.5 block text-right text-xs text-gray-500">{`${form.method.length} / ${DELIVERY_BOX_LIMITS.method}`}</span>
        </Field>
      )}
      <p className="text-xs text-gray-500">
        「有」にすると、解錠方法を鍵受領書に載せます(空なら手で書く空欄で出します。「無」なら載せません)。
      </p>
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      <Button size="sm" onClick={() => void save()} disabled={busy || !dirty} loading={busy} loadingLabel="保存中">
        <Save className="h-4 w-4" />
        宅配ボックスを保存
      </Button>
    </section>
  );
}
