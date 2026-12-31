"use client";

/**
 * 「謄本から所有者を反映」ボタン。
 *
 * 添付済みの所有者事項・全部事項を読み、登録される所有者を **必ず確認画面で見せてから** 登録する。
 * 全部事項は、下線(抹消)を除いた今の名義人(サーバーが判定)。
 * 部品を置くのは「所有者事項か全部事項の謄本がある」物件(判断は呼び出し側)。ボタンそのものは
 * 所有者が0件のときだけ出す(hasOwners)。⚠登録の直後に所有者が出てもこの部品は残し、
 * ボタンだけを隠す=成功の窓を所有者の表示と同時に消さない(2026-12-24 実機確認)。
 *
 * ⚠読み取れなかったときは黙って登録しない。理由を出して手入力へ誘導する。
 */
import { useCallback, useRef, useState } from "react";
import { FileUser } from "lucide-react";

import { ModalShell } from "@/components/ui/modal-shell";
import { Button } from "@/components/ui/button";
import RegistryOwnerPreviewList from "@/components/properties/registry-owner-preview-list";
import {
  fetchRegistryOwnerPreview,
  applyRegistryOwners,
  type RegistryOwnerPreview,
} from "@/lib/api-client";
import {
  needsFullRefreshOnClose,
  shouldShowApplyTrigger,
  type QuietRefreshResult,
} from "@/components/properties/registry-owner-apply-state";

export interface RegistryOwnerApplyButtonProps {
  propertyId: string;
  /**
   * 所有者の住所を書く権限(owner_address の full/edit)。
   * server は**住所のある所有者にだけ**この権限を求める。ボタンで一律に閉じると、
   * 住所の無い謄本(氏名の権限だけで反映できる)まで隠してしまうので、
   * 下見の結果に住所があるときだけ確認画面で止める。
   */
  canWriteOwnerAddress: boolean;
  /** この物件にもう所有者がいるか。いればボタンを出さない(登録直後に親が読み直すと true になる)。 */
  hasOwners: boolean;
  /**
   * 登録に成功した**直後**に呼ぶ、画面を「読み込み中」にしない読み直し。取り直せたら true。
   * ⚠成功の窓をどう閉じても(閉じるを押さずに消えても)一覧が新しくなるように、閉じるのを待たない。
   */
  onAppliedQuietly: () => Promise<boolean>;
  /** 静かな読み直しが済んでいないときに、成功の窓を閉じてから行う読み直し(ページの fetchProperty)。 */
  onApplied: () => Promise<void> | void;
}

type Phase = "idle" | "loading" | "confirm" | "applying" | "done";

export default function RegistryOwnerApplyButton({
  propertyId,
  canWriteOwnerAddress,
  hasOwners,
  onAppliedQuietly,
  onApplied,
}: RegistryOwnerApplyButtonProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [preview, setPreview] = useState<RegistryOwnerPreview | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  /** 実際に物件へ紐づいた人数(POST の応答)。⚠読み取った行数ではない。 */
  const [appliedCount, setAppliedCount] = useState(0);
  /** 登録直後の静かな読み直しの結果。null=まだ・true=取り直せた・false=取り直せなかった。 */
  const [quietRefresh, setQuietRefresh] = useState<QuietRefreshResult>(null);
  // finish は窓の「閉じる」から呼ばれる。読み直しの結果は ref でも持ち、古い値で判断しない。
  const quietRefreshRef = useRef<QuietRefreshResult>(null);

  const close = useCallback(() => {
    setPhase("idle");
    setPreview(null);
    setErrorMsg(null);
    setAppliedCount(0);
    setQuietRefresh(null);
  }, []);

  /** 成功の表示を閉じる。登録直後の読み直しが済んでいなければ、ここで読み直す。 */
  const finish = useCallback(async () => {
    const result = quietRefreshRef.current;
    quietRefreshRef.current = null;
    close();
    if (needsFullRefreshOnClose(result)) await onApplied();
  }, [close, onApplied]);

  const openPreview = useCallback(async () => {
    setPhase("loading");
    setErrorMsg(null);
    try {
      const data = await fetchRegistryOwnerPreview(propertyId);
      setPreview(data);
      setPhase("confirm");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "謄本を読み取れませんでした");
      setPhase("idle");
    }
  }, [propertyId]);

  const apply = useCallback(async () => {
    const attachmentId = preview?.attachment.id;
    if (!attachmentId) return;
    setPhase("applying");
    setErrorMsg(null);
    try {
      // ⚠下見で見せた添付を明示して送る。開いている間に別の謄本が
      //   添付されていたらサーバーが拒否する(見ていない所有者を入れない)。
      const result = await applyRegistryOwners(propertyId, attachmentId);
      // ⚠同じ人が謄本に2回載っていると1人にまとまる。行数ではなく紐づいた数を出す。
      setAppliedCount(result.ownersLinked);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "登録できませんでした");
      setPhase("confirm");
      return;
    }
    // ⚠ここで**先に成功を見せてから**画面を読み直す。
    //   画面を「読み込み中」にする読み直し(onApplied = ページの fetchProperty)は失敗しても
    //   内部で受け止めて正常に返るため、ここで失敗を捕まえられない。先に閉じてしまうと、
    //   読み直しに失敗したとき画面がエラー表示に切り替わり、利用者は**登録が成功したことを
    //   知るすべが無くなる**。
    quietRefreshRef.current = null;
    setQuietRefresh(null);
    setPhase("done");
    // ⚠読み直しは「閉じる」を待たない(2026-12-24 実機確認=閉じるを押さずに窓が消えると、
    //   一覧が空・ボタンが残るままになった)。画面を「読み込み中」にしない読み直しなので、
    //   成功の窓は出たまま。取り直せなかったときは、閉じたときにもう一度読み直す。
    let ok = false;
    try {
      ok = await onAppliedQuietly();
    } catch {
      ok = false;
    }
    quietRefreshRef.current = ok;
    setQuietRefresh(ok);
  }, [propertyId, preview, onAppliedQuietly]);

  const owners = preview?.owners ?? [];
  // 住所のある所有者がいて、住所を書く権限が無い → server が 403 にするので、ここで止める
  const needsAddressPerm = owners.some((o) => o.address) && !canWriteOwnerAddress;
  const canApply =
    owners.length > 0 && !preview?.alreadyHasOwners && !needsAddressPerm;

  return (
    <>
      {shouldShowApplyTrigger(hasOwners) ? (
      <Button
        variant="secondary"
        size="sm"
        onClick={openPreview}
        disabled={phase === "loading"}
        loading={phase === "loading"}
        loadingLabel="謄本から所有者を反映"
        aria-label="添付済みの謄本から所有者を反映する"
        title="添付されている謄本（所有者事項・全部事項）を読み取って所有者を登録します"
      >
        <FileUser className="h-3.5 w-3.5" />
        謄本から所有者を反映
      </Button>
      ) : null}

      {errorMsg && phase === "idle" && shouldShowApplyTrigger(hasOwners) ? (
        <p role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">
          {errorMsg}
        </p>
      ) : null}

      {phase === "done" ? (
        <ModalShell
          title="謄本から所有者を反映"
          size="md"
          onClose={finish}
          footer={<Button onClick={finish}>閉じる</Button>}
        >
          <p className="text-sm text-gray-800 dark:text-gray-100">
            {appliedCount}名の所有者を登録しました。
          </p>
          {appliedCount < owners.length ? (
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
              謄本には{owners.length}行ありましたが、同じ人はまとめて1人として登録しています。
            </p>
          ) : null}
          {quietRefresh === false ? (
            <p role="alert" className="mt-2 text-xs text-amber-700 dark:text-amber-400">
              表示を読み直せませんでした。閉じると、もう一度読み直します。
            </p>
          ) : null}
        </ModalShell>
      ) : null}

      {phase === "confirm" || phase === "applying" ? (
        <ModalShell
          title="謄本から所有者を反映"
          size="md"
          onClose={phase === "applying" ? undefined : close}
          footer={
            <>
              <Button
                variant="secondary"
                onClick={close}
                disabled={phase === "applying"}
              >
                やめる
              </Button>
              <Button
                onClick={apply}
                disabled={!canApply || phase === "applying"}
              >
                {phase === "applying" ? "登録中…" : "この内容で登録"}
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            {preview?.certificateType === "all" ? (
              <p
                data-testid="apply-full-certificate-note"
                className="rounded border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-900 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-100"
              >
                {preview.pageLimit
                  ? "30ページを超える謄本のため、下線（抹消事項）の判定はしていません。謄本を見て、手入力で登録してください。"
                  : "全部事項の謄本です。下線（抹消）のある事項を除いた、今の名義人を出しています。謄本と見比べて確かめてください。"}
              </p>
            ) : null}
            <RegistryOwnerPreviewList
              owners={owners}
              fileName={preview?.attachment.label ?? ""}
            />
            {preview?.alreadyHasOwners ? (
              <p role="alert" className="text-xs text-amber-700 dark:text-amber-400">
                この物件にはすでに所有者が登録されています。二重に登録しないため、ここからは反映できません。
              </p>
            ) : null}
            {needsAddressPerm ? (
              <p role="alert" className="text-xs text-amber-700 dark:text-amber-400">
                この謄本には住所が載っていますが、所有者の住所を書き込む権限がありません。管理者に権限の設定を確認してください。
              </p>
            ) : null}
            {errorMsg ? (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                {errorMsg}
              </p>
            ) : null}
          </div>
        </ModalShell>
      ) : null}
    </>
  );
}
