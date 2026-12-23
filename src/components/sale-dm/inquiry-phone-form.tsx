"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { createPhoneInquiry } from "@/lib/api-client";
import { AD_CHANNELS, AD_CHANNEL_LABELS, type AdChannel } from "@/lib/sale-dm-letter/inquiry-ad-channel";
import { INQUIRY_LIMITS } from "@/lib/sale-dm-letter/inquiry-input";

/** 今の日時を datetime-local の値(端末の時刻・分まで)にする。 */
function nowLocal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

const inputClass =
  "w-full rounded-md border border-gray-300 px-2 py-1 text-sm dark:border-gray-600 dark:bg-gray-800";

/**
 * 電話で受けた申込を「査定の申込」に手で登録する(2026-12-24 発注者承認)。
 * - 入力の決まりはサーバー(phone route・公開ページと同じ parseInquiryForm)が確かめる=エラーはここに出す。
 * - 通知メール・受付メール・追客メールは送らない(画面にもそう書く)。
 */
export function InquiryPhoneForm({ onCreated }: { onCreated: () => void | Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: "", phone: "", email: "", propertyAddress: "", contactTime: "", message: "",
    adChannel: "unknown" as AdChannel, receivedAt: "",
  });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const start = () => {
    setForm((f) => ({ ...f, receivedAt: nowLocal() }));
    setError(null);
    setOpen(true);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const at = form.receivedAt ? new Date(form.receivedAt) : null;
      await createPhoneInquiry({
        name: form.name,
        phone: form.phone,
        email: form.email.trim() || null,
        contactTime: form.contactTime.trim() || null,
        message: form.message.trim() || null,
        propertyAddress: form.propertyAddress.trim() || null,
        adChannel: form.adChannel,
        receivedAt: at && Number.isFinite(at.getTime()) ? at.toISOString() : null,
      });
      setForm({ name: "", phone: "", email: "", propertyAddress: "", contactTime: "", message: "", adChannel: "unknown", receivedAt: "" });
      setOpen(false);
      await onCreated();
    } catch (e) {
      setError(e instanceof Error ? e.message : "登録できませんでした");
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button type="button" variant="secondary" size="sm" onClick={start}>
        電話で受けた申込を登録
      </Button>
    );
  }
  return (
    <form
      className="mb-3 w-full space-y-2 rounded-lg border border-teal-200 bg-teal-50/40 p-3 text-xs dark:border-teal-900 dark:bg-teal-950/20"
      data-inquiry-phone-form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="font-semibold text-gray-700 dark:text-gray-200">電話で受けた申込を登録</p>
      <p className="text-gray-500">通知メール・受付メール・追客メールは送りません。</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-0.5">
          <span>お名前（必須）</span>
          <input className={inputClass} value={form.name} onChange={set("name")} maxLength={INQUIRY_LIMITS.name} required autoComplete="off" />
        </label>
        <label className="space-y-0.5">
          <span>電話番号（必須）</span>
          <input className={inputClass} value={form.phone} onChange={set("phone")} maxLength={INQUIRY_LIMITS.phone} inputMode="tel" required autoComplete="off" />
        </label>
        <label className="space-y-0.5">
          <span>メール（任意）</span>
          <input className={inputClass} value={form.email} onChange={set("email")} maxLength={INQUIRY_LIMITS.email} type="email" autoComplete="off" />
        </label>
        <label className="space-y-0.5">
          <span>連絡のつきやすい時間帯（任意）</span>
          <input className={inputClass} value={form.contactTime} onChange={set("contactTime")} maxLength={INQUIRY_LIMITS.contactTime} autoComplete="off" />
        </label>
        <label className="space-y-0.5 sm:col-span-2">
          <span>物件の所在地（任意）</span>
          <input className={inputClass} value={form.propertyAddress} onChange={set("propertyAddress")} maxLength={INQUIRY_LIMITS.propertyAddress} autoComplete="off" />
        </label>
        <label className="space-y-0.5 sm:col-span-2">
          <span>内容（任意）</span>
          <textarea className={inputClass} rows={3} value={form.message} onChange={set("message")} maxLength={INQUIRY_LIMITS.message} />
        </label>
        <label className="space-y-0.5">
          <span>どの広告から</span>
          <select className={inputClass} value={form.adChannel} onChange={set("adChannel")}>
            {AD_CHANNELS.map((c) => (
              <option key={c} value={c}>
                {AD_CHANNEL_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-0.5">
          <span>受けた日時</span>
          <input className={inputClass} type="datetime-local" value={form.receivedAt} onChange={set("receivedAt")} />
        </label>
      </div>
      {error ? <p className="text-red-600" role="alert">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          登録する
        </Button>
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setOpen(false)}>
          やめる
        </Button>
      </div>
    </form>
  );
}
