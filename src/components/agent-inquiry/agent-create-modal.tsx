"use client";

import { useRef, useState } from "react";
import { safeUuidV4 } from "@/lib/random-id";
import { ModalShell } from "@/components/ui/modal-shell";
import { Button } from "@/components/ui/button";
import { createDeskAgent, type AgentHit } from "@/lib/api-client";
import { formatPhoneJp } from "@/lib/phone-format-jp";
import { ContactCheck, type ContactInputProps } from "@/components/ui/contact-check";
import { isAmbiguousSaveError, setFieldIfChanged, tokenForSubmit } from "@/lib/agent-inquiry/desk-form";
import { useDeskAccess } from "./desk-access";

const MLIT_SEARCH_URL = "https://etsuran2.mlit.go.jp/TAKKEN/";
const FIELDS = [
  ["companyName", "商号(必須)"],
  ["branchName", "支店名"],
  ["phone", "代表電話(必須)"],
  ["fax", "FAX"],
  ["email", "メール"],
  ["licenseNo", "免許番号"],
  ["address", "所在地"],
  ["note", "メモ"],
] as const;
type Key = (typeof FIELDS)[number][0];
const PHONE_KEYS = new Set<Key>(["phone", "fax"]);

/** 名簿にない業者をその場で登録する小窓(設計 §2.2-1・方針7)。会社の情報だけ。 */
export function AgentCreateModal({
  initialPhone,
  initialCompanyName = "",
  onClose,
  onCreated,
}: {
  initialPhone: string;
  /** 業者の欄に打った会社名(探した語をそのまま商号に入れる=一から打ち直さない・2026-11-25)。 */
  initialCompanyName?: string;
  onClose: () => void;
  onCreated: (hit: AgentHit) => void;
}) {
  const [v, setV] = useState<Record<Key, string>>({
    companyName: initialCompanyName,
    branchName: "",
    phone: initialPhone,
    fax: "",
    email: "",
    licenseNo: "",
    address: "",
    note: "",
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // 押し直しの鍵。中身(v)を変えずに押し直したら同じ鍵=二重に登録されない。
  const tokenRef = useRef<{ snapshot: typeof v; token: string } | null>(null);
  const { writeDenied } = useDeskAccess();
  // 同じ値なら同じ状態のまま=欄を離れたときの電話の整形で押し直しの鍵が変わらない(二重登録を防ぐ)。
  const set = (k: Key, val: string) => setV((p) => setFieldIfChanged(p, k, val));
  const submit = async () => {
    if (saving) return;
    if (!v.companyName.trim() || !v.phone.trim()) {
      setError("商号と代表電話を入れてください");
      return;
    }
    setSaving(true);
    setError(null);
    const t = tokenForSubmit(tokenRef.current, v, safeUuidV4);
    tokenRef.current = t;
    try {
      const phone = formatPhoneJp(v.phone).value;
      const blank = (s: string) => (s.trim() === "" ? null : s.trim());
      const { id } = await createDeskAgent({
        companyName: v.companyName.trim(),
        phone,
        branchName: blank(v.branchName),
        fax: blank(v.fax),
        email: blank(v.email),
        licenseNo: blank(v.licenseNo),
        address: blank(v.address),
        note: blank(v.note),
        clientToken: t.token,
      });
      onCreated({
        id,
        companyName: v.companyName.trim(),
        branchName: blank(v.branchName),
        phone,
        lastContact: null,
        matchedBy: "text",
      });
    } catch (e) {
      if (writeDenied(e)) return;
      // 通信が切れた・中継の時間切れは、登録が済んでいることがある=押し直すと同じ業者が二重にできる
      // (@codex #459 R16)。名簿で探して確かめてもらう。
      setError(
        isAmbiguousSaveError(e)
          ? "登録できたか分かりません(通信が切れました)。中身を変えずにそのまま「登録して戻る」を押してください(二重には登録されません)。"
          : e instanceof Error
            ? e.message
            : "登録できませんでした",
      );
      setSaving(false);
    }
  };
  return (
    <ModalShell
      size="md"
      title="新しい業者"
      // 登録中は閉じない(閉じても登録は止まらず、取り消したつもりの業者が登録・選択される)。
      onClose={saving ? undefined : onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            やめる
          </Button>
          <Button onClick={submit} disabled={saving}>
            {saving ? "登録中…" : "登録して戻る"}
          </Button>
        </>
      }
    >
      {/* 登録中は欄も打てない(登録は押した時の値で進むので、その後の直しは届かず黙って消える・@codex #459 R14)。 */}
      {/* 透かしは器(ModalShell)が描く(@codex #459 R21)。 */}
      <fieldset disabled={saving} className="m-0 min-w-0 space-y-2 border-0 p-0">
        {FIELDS.map(([k, label]) => (
          <label key={k} className="block text-sm">
            <span className="text-xs text-gray-500">{label}</span>
            {(() => {
              const field = (check?: ContactInputProps) => (
                <input
                  value={v[k]}
                  onChange={(e) => set(k, e.target.value)}
                  {...check}
                  inputMode={PHONE_KEYS.has(k) ? "tel" : undefined}
                  className={`mt-0.5 w-full rounded-md border border-gray-300 px-3 py-2 dark:border-gray-700 dark:bg-gray-900${check ? " pr-8" : ""}`}
                />
              );
              // M24: 電話・FAX は桁、メールは形を確かめる。合えばチェック・違えば離れたときだけ知らせる。
              //   電話は離れたときにハイフンを入れる(今までどおり・部品の onBlur に渡す)。
              //   メールはサーバーも形の違うものを保存しない(validators の optEmail)=saveChecks。
              if (PHONE_KEYS.has(k)) {
                return (
                  <ContactCheck kind="tel" value={v[k]} onBlur={() => set(k, formatPhoneJp(v[k]).value)}>
                    {field}
                  </ContactCheck>
                );
              }
              if (k === "email") {
                return (
                  <ContactCheck kind="email" value={v[k]} saveChecks>
                    {field}
                  </ContactCheck>
                );
              }
              return field();
            })()}
          </label>
        ))}
        <a
          href={MLIT_SEARCH_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="block text-sm text-teal-700 underline dark:text-teal-300"
        >
          国の宅建業者検索を開いて確かめる ↗
        </a>
        {error && <p className="text-sm text-rose-600">{error}</p>}
      </fieldset>
    </ModalShell>
  );
}
