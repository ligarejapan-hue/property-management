"use client";

import { HighlightText } from "@/components/ui/highlight-text";
import { nameSearchVariants, searchVariants } from "@/lib/notation";
import { Button } from "@/components/ui/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Search, UserPlus, X } from "lucide-react";
import {
  searchOwners,
  createAndLinkOwnerToProperty,
  linkOwnerToProperty,
} from "@/lib/api-client";
import {
  buildCreateAndLinkPayload,
  buildLinkOwnerPayload,
  canSubmitOwnerCreate,
  defaultIsPrimaryForLink,
  isSelectedOwnerSubmittable,
  isLatestSearch,
  isExistingLinkedOwner,
  type OwnerCreateFormValues,
} from "@/lib/owner-link-utils";
import { AddressLookupControls } from "@/components/address/address-lookup-controls";
import { formatPhoneJp } from "@/lib/phone-format-jp";
import { ContactCheck } from "@/components/ui/contact-check";

/** 検索 API（GET /api/owners/search）が返す 1 件。owner:read のマスク済み値が来る。 */
interface OwnerSearchHit {
  id: string;
  name: string;
  nameKana: string | null;
  phone: string | null;
  address: string | null;
  /** 現住所（マスク済み）。検索で当たった値を画面に出すために受け取る。 */
  currentAddress: string | null;
  externalLinkKey: string | null;
}

type Mode = "search" | "create";

const EMPTY_FORM: OwnerCreateFormValues = {
  name: "",
  nameKana: "",
  phone: "",
  zip: "",
  address: "",
  // 新規作成では既定で「分けない」（現住所は未設定＝登記上の住所を使う）。
  currentAddress: "",
  currentZip: "",
  email: "",
};

/**
 * 物件詳細「所有者を追加」モーダル（owner:write 前提・呼び出し側でゲート）。
 *  - 既存の所有者を紐付け（検索 → 選択 → linkOwnerToProperty）
 *  - 新規作成して紐付け（createAndLinkOwnerToProperty = サーバ側 1 transaction で atomic）
 * 重複作成を避けるため既定は検索モード。氏名のみ必須（他は任意）。
 */
export function OwnerLinkModal({
  propertyId,
  existingOwnerIds,
  onClose,
  onLinked,
}: {
  propertyId: string;
  /** この物件に既に紐付いている owner の id 一覧。検索結果で選択不可にし @@unique 違反(500)を防ぐ。 */
  existingOwnerIds: string[];
  onClose: () => void;
  onLinked: () => void | Promise<void>;
}) {
  const [mode, setMode] = useState<Mode>("search");

  // 紐付け共通: 続柄 / 主所有者（最初の 1 人は主所有者を既定 true）
  const [relationship, setRelationship] = useState("");
  const [isPrimary, setIsPrimary] = useState(() =>
    defaultIsPrimaryForLink(existingOwnerIds.length),
  );

  // 既存検索
  const [searchQ, setSearchQ] = useState("");
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchHits, setSearchHits] = useState<OwnerSearchHit[]>([]);
  // 検索結果は打った語が変わるたびに消える(下の effect)ので、出ている結果は今の語のもの。サーバーと同じ書き方の候補で当てる。
  const hitQuery = searchQ.trim();
  const hitTerms = hitQuery ? [...new Set([...nameSearchVariants(hitQuery), ...searchVariants(hitQuery)])] : [];
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selected, setSelected] = useState<OwnerSearchHit | null>(null);
  // 検索リクエストのシーケンス番号（stale レスポンス破棄用・Codex）
  const searchSeqRef = useRef(0);

  // 新規作成フォーム
  const [form, setForm] = useState<OwnerCreateFormValues>(EMPTY_FORM);
  // 住所補完の user-edit signal（Codex P2-G）。住所 input をユーザーが直接編集した時だけ
  // true。候補 apply（onAddressChange）では立てない＝開いた/反映されただけでは検索しない。
  const [addressEdited, setAddressEdited] = useState(false);
  /**
   * 現住所を「登記上住所」と分けて入力しているか。
   * 新規作成なので既定は false（現住所は未設定＝登記上の住所を使う）。
   */
  const [addressSplit, setAddressSplit] = useState(false);

  // 紐付け実行
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // stale な検索を全無効化する（seq 前進 + 表示状態リセット）。古い in-flight 検索の結果だけでなく
  // searchLoading / searchError も残らないようにし、「検索中...」のまま固まる/古い error が残るのを防ぐ
  //（Codex）。setState setter と ref は安定なので deps は []。
  const invalidateSearch = useCallback(() => {
    searchSeqRef.current += 1;
    setSearchHits([]);
    setSelected(null);
    setSearchLoading(false);
    setSearchError(null);
  }, []);

  // 閉じる/アンマウント時に in-flight 検索を無効化する（閉じた後に古い結果を適用しない・Codex）。
  useEffect(() => {
    return () => {
      searchSeqRef.current += 1;
    };
  }, []);

  // 検索 debounce（searchOwners 経由・300ms）
  useEffect(() => {
    // query / mode が変わったら、まず stale な検索結果・選択・loading・error を即時クリアする。
    // 非空→非空の変更でも、新しい検索結果が返るまで古い hits を表示・クリック・submit させない（Codex）。
    invalidateSearch();
    if (mode !== "search") return;
    const q = searchQ.trim();
    if (q.length < 1) return;
    // 非空クエリは debounce 中から「検索中...」を出す（古い hits も「該当なし」も出さない）。
    setSearchLoading(true);
    const timer = setTimeout(async () => {
      // この検索リクエストの seq。解決時に最新でなければ結果を破棄する
      //（後から解決した古い検索が新しいクエリの結果/状態を上書きしない・Codex）。
      searchSeqRef.current += 1;
      const seq = searchSeqRef.current;
      try {
        const res = await searchOwners(q);
        if (!isLatestSearch(seq, searchSeqRef.current)) return;
        setSearchHits((res?.data ?? []) as OwnerSearchHit[]);
      } catch (e) {
        if (!isLatestSearch(seq, searchSeqRef.current)) return;
        setSearchError(e instanceof Error ? e.message : "検索に失敗しました");
        setSearchHits([]);
      } finally {
        if (isLatestSearch(seq, searchSeqRef.current)) setSearchLoading(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQ, mode, invalidateSearch]);

  // 注: query 変更時の selected クリアは上の effect 先頭の invalidateSearch() が担う
  // （searchQ / mode 変更のたびに hits/selected/loading/error を即時リセット）。

  const createReady = canSubmitOwnerCreate(form);

  const handleLinkExisting = async () => {
    if (!selected) return;
    // P2(Codex): 現在の検索結果に含まれない古い選択では紐付けない（submit 時にも再確認）。
    if (!isSelectedOwnerSubmittable(selected, searchHits, existingOwnerIds))
      return;
    setSubmitting(true);
    setError(null);
    try {
      await linkOwnerToProperty(
        propertyId,
        buildLinkOwnerPayload(selected.id, relationship, isPrimary),
      );
      await onLinked();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "紐付けに失敗しました");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateAndLink = async () => {
    if (!createReady) return;
    setSubmitting(true);
    setError(null);
    try {
      // P1(Codex): owner 作成 + 紐付けをサーバ側 1 transaction で atomic に実行（orphan 防止）。
      await createAndLinkOwnerToProperty(
        propertyId,
        buildCreateAndLinkPayload(form, relationship, isPrimary),
      );
      await onLinked();
      onClose();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "所有者の作成・紐付けに失敗しました",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass =
    "w-full rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2 py-1.5 text-sm text-gray-900 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="max-h-[90vh] w-full max-w-[90vw] sm:max-w-xl overflow-y-auto rounded-lg bg-white dark:bg-gray-900 p-4 shadow-xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-900 dark:text-gray-100">
            <UserPlus className="h-4 w-4" />
            所有者を追加
          </h3>
          {/* data-ui=raw: アイコンだけの閉じる× */}
          <button
            data-ui="raw"
            type="button"
            onClick={onClose}
            aria-label="閉じる"
            className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-300"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* モード切替 */}
        <div className="mb-3 flex gap-1 rounded-md border border-gray-200 dark:border-gray-800 p-1 text-xs">
          <button
            type="button"
            onClick={() => setMode("search")}
            aria-pressed={mode === "search"}
            className={`flex-1 rounded px-2 py-1 font-medium ${
              mode === "search"
                ? "bg-indigo-600 text-white"
                : "text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
            }`}
          >
            既存の所有者を紐付け
          </button>
          <button
            type="button"
            onClick={() => setMode("create")}
            aria-pressed={mode === "create"}
            className={`flex-1 rounded px-2 py-1 font-medium ${
              mode === "create"
                ? "bg-indigo-600 text-white"
                : "text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
            }`}
          >
            新規作成して紐付け
          </button>
        </div>

        {mode === "search" ? (
          <div className="space-y-2">
            <label className="block text-xs text-gray-600 dark:text-gray-300">所有者を検索</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400 dark:text-gray-500" />
              <input
                type="text"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="氏名 / 電話 / 住所 で検索"
                className={`${inputClass} pl-7`}
              />
            </div>
            {searchLoading && (
              <p className="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
                <Loader2 className="h-3 w-3 animate-spin" />
                検索中...
              </p>
            )}
            {searchError && <p className="text-xs text-red-600 dark:text-red-400">{searchError}</p>}
            {!searchLoading && searchHits.length > 0 && (
              <ul
                role="listbox"
                className="max-h-48 overflow-y-auto rounded border border-gray-200 dark:border-gray-800"
              >
                {searchHits.map((h) => {
                  // 画面の動きの改善 P3-4(M55): 検索した言葉を、出している(伏せ済みの)文字の中だけで色付けする。
                  //   伏せた部分・出していない欄で当たったことは見せない(src/lib/ui/highlight.ts)。
                  // 既にこの物件へ紐付け済みの owner は選択不可（@@unique 違反 500 を UI で防ぐ・Codex）。
                  const linked = isExistingLinkedOwner(h.id, existingOwnerIds);
                  return (
                    <li
                      key={h.id}
                      role="option"
                      aria-selected={selected?.id === h.id}
                      onClick={linked ? undefined : () => setSelected(h)}
                      aria-disabled={linked || undefined}
                      className={`border-b border-gray-100 dark:border-gray-800 px-2 py-1.5 text-xs last:border-b-0 ${
                        linked
                          ? "cursor-not-allowed bg-gray-50 dark:bg-gray-800 text-gray-400 dark:text-gray-500"
                          : `cursor-pointer hover:bg-indigo-50 dark:hover:bg-gray-800 ${
                              selected?.id === h.id ? "bg-indigo-100 dark:bg-indigo-500/25" : ""
                            }`
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div
                          className={`font-medium ${
                            linked ? "text-gray-400 dark:text-gray-500" : "text-gray-900 dark:text-gray-100"
                          }`}
                        >
                          <HighlightText text={h.name} terms={hitTerms} />
                        </div>
                        {linked && (
                          <span className="shrink-0 rounded bg-gray-200 dark:bg-gray-700 px-1.5 py-0.5 text-[10px] font-medium text-gray-500 dark:text-gray-400">
                            既に紐付け済み
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-gray-500 dark:text-gray-400">
                        <HighlightText terms={hitTerms} text={[
                          h.nameKana,
                          // ⚠現住所があれば現住所を出す（実際に届く住所）。
                          h.currentAddress
                            ? `現住所: ${h.currentAddress}`
                            : null,
                          h.address
                            ? h.currentAddress
                              ? `登記上: ${h.address}`
                              : h.address
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" ")} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {!searchLoading &&
              searchQ.trim() !== "" &&
              searchHits.length === 0 &&
              !searchError && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  該当する所有者が見つかりません。「新規作成して紐付け」もご利用ください。
                </p>
              )}
            {selected && (
              <div className="rounded bg-blue-50 px-2 py-1 text-xs text-blue-800 dark:bg-blue-950/40 dark:text-blue-300">
                選択中: {selected.name}
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            <div className="space-y-1 md:col-span-2">
              <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
                氏名 <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className={inputClass}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-700 dark:text-gray-200">氏名カナ</label>
              <input
                type="text"
                value={form.nameKana}
                onChange={(e) =>
                  setForm((f) => ({ ...f, nameKana: e.target.value }))
                }
                className={inputClass}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-700 dark:text-gray-200">電話番号</label>
              {/* 発注者決定(2026-09-26): ハイフンありで統一。欄を離れたときに自動で入れる(正しくない番号は入力どおり)。
                  M24: 桁の知らせは欄を離れたときだけ・合えばチェック(このままでも保存できる)。 */}
              <ContactCheck
                kind="tel"
                value={form.phone}
                onBlur={() => setForm((f) => ({ ...f, phone: formatPhoneJp(f.phone).value }))}
              >
                {(check) => (
                  <input
                    type="tel"
                    value={form.phone}
                    onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
                    {...check}
                    placeholder="例: 09012345678"
                    className={`${inputClass} pr-8 font-mono`}
                  />
                )}
              </ContactCheck>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
                {addressSplit ? "郵便番号（現住所）" : "郵便番号"}
              </label>
              {/* M24: 7けたでなければ離れたときに知らせる(海外の番号もあるので保存は止めない)。 */}
              <ContactCheck
                key={addressSplit ? "current-zip" : "zip"}
                kind="zip"
                value={addressSplit ? form.currentZip : form.zip}
              >
                {(check) => (
                  <input
                    type="text"
                    value={addressSplit ? form.currentZip : form.zip}
                    onChange={(e) =>
                      setForm((f) =>
                        addressSplit
                          ? { ...f, currentZip: e.target.value }
                          : { ...f, zip: e.target.value },
                      )
                    }
                    {...check}
                    className={`${inputClass} pr-8 font-mono`}
                  />
                )}
              </ContactCheck>
              {/* 発注者指定(2026-09-26): 「郵便番号から住所を自動入力」は郵便番号の欄のすぐ下に置く。
                    ⚠部品は1つのまま(郵便番号→住所と住所→郵便番号候補で、取消と「自動入力は再検索しない」の見張りを共有するため・@codex #447 R1)。
                  ⚠分けているときは**現住所側にだけ**効かせる(登記の記載を書き換えない)。 */}
              <AddressLookupControls
                zip={addressSplit ? form.currentZip : form.zip}
                address={addressSplit ? form.currentAddress : form.address}
                onZipChange={(z) =>
                  setForm((f) =>
                    addressSplit ? { ...f, currentZip: z } : { ...f, zip: z },
                  )
                }
                onAddressChange={(a) =>
                  setForm((f) =>
                    addressSplit ? { ...f, currentAddress: a } : { ...f, address: a },
                  )
                }
                addressEdited={addressEdited}
                disabled={submitting}
                mode="both"
              />
              {addressSplit && (
                <div className="space-y-1">
                  <label className="text-xs text-gray-500 dark:text-gray-400">
                    郵便番号（登記上）
                  </label>
                  <ContactCheck kind="zip" value={form.zip}>
                    {(check) => (
                      <input
                        type="text"
                        value={form.zip}
                        onChange={(e) => setForm((f) => ({ ...f, zip: e.target.value }))}
                        {...check}
                        className={`${inputClass} pr-8 font-mono`}
                      />
                    )}
                  </ContactCheck>
                </div>
              )}
            </div>
            <div className="space-y-1 md:col-span-2">
              <div className="flex items-center gap-2">
                <label className="text-xs font-medium text-gray-700 dark:text-gray-200">現住所</label>
                {!addressSplit && (
                  <Button
                    variant="secondary"
                    size="sm"
                    // ⚠ホバーで理由を出す（発注者指定の文言）。
                    title="登記上の住所と現在の所在が違う場合はクリックしてください"
                    onClick={() => {
                      // ⚠住所と郵便番号を**ペアで**コピーして開始する。
                      setForm((f) => ({
                        ...f,
                        currentAddress: f.address,
                        currentZip: f.zip,
                      }));
                      setAddressSplit(true);
                    }}
                  >
                    ⇅ 現住所を分ける
                  </Button>
                )}
              </div>
              <input
                type="text"
                value={addressSplit ? form.currentAddress : form.address}
                onChange={(e) => {
                  // ユーザーの直接編集＝user-edit signal を立てる（住所検索のトリガー）。
                  setAddressEdited(true);
                  setForm((f) =>
                    addressSplit
                      ? {
                          ...f,
                          currentAddress: e.target.value,
                          // ⚠住所を編集した時点で現住所の郵便番号を空にする。
                          currentZip: "",
                        }
                      : { ...f, address: e.target.value },
                  );
                }}
                className={inputClass}
              />
              {addressSplit && (
                <div className="space-y-1">
                  <label className="text-xs text-gray-500 dark:text-gray-400">登記上住所</label>
                  <input
                    type="text"
                    value={form.address}
                    onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
                    className={inputClass}
                  />
                </div>
              )}
              
            </div>
            <div className="space-y-1 md:col-span-2">
              <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
                メールアドレス
              </label>
              {/* M24: サーバーも同じ決まりで保存しない(createOwnerSchema の email)=saveChecks。 */}
              <ContactCheck kind="email" value={form.email} saveChecks>
                {(check) => (
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                    {...check}
                    className={`${inputClass} pr-8`}
                  />
                )}
              </ContactCheck>
            </div>
          </div>
        )}

        {/* 共通: 続柄 / 主所有者 */}
        <div className="mt-3 grid grid-cols-1 gap-2 border-t border-gray-100 dark:border-gray-800 pt-3 md:grid-cols-2">
          <div className="space-y-1">
            <label className="text-xs font-medium text-gray-700 dark:text-gray-200">
              続柄・関係（任意）
            </label>
            <input
              type="text"
              value={relationship}
              onChange={(e) => setRelationship(e.target.value)}
              placeholder="例: 本人 / 相続人 / 配偶者"
              className={inputClass}
            />
          </div>
          <label className="flex items-center gap-1.5 self-end pb-1.5 text-xs text-gray-700 dark:text-gray-200">
            <input
              type="checkbox"
              checked={isPrimary}
              onChange={(e) => setIsPrimary(e.target.checked)}
            />
            主所有者にする
          </label>
        </div>

        {error && <p className="mt-2 text-xs text-red-600 dark:text-red-400">{error}</p>}

        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={submitting}>
            キャンセル
          </Button>
          {mode === "search" ? (
            <Button
              variant="primary"
              size="sm"
              onClick={handleLinkExisting}
              disabled={
                submitting ||
                !isSelectedOwnerSubmittable(selected, searchHits, existingOwnerIds)
              }
            >
              {submitting ? "紐付け中..." : "この所有者を紐付け"}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              onClick={handleCreateAndLink}
              disabled={submitting || !createReady}
            >
              {submitting ? "作成中..." : "作成して紐付け"}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
