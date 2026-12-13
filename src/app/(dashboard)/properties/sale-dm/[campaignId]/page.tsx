"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { Loader2, CheckCircle2, Printer, Download, Send } from "lucide-react";
import {
  fetchSaleDmCampaign,
  fetchSaleDmAggregate,
  confirmSaleDmDrafts,
  unconfirmSaleDmDrafts,
  markSaleDmDraftSent,
  apiErrorCode,
  saleDmPrintUrl,
  saleDmExportUrl,
  type SaleDmCampaign,
  type SaleDmDraft,
} from "@/lib/api-client";
import { renderLetterHtml } from "@/lib/sale-dm-letter/templates";
import { DEFAULT_TAGLINE } from "@/lib/sale-dm-letter/scenario-tagline";
import { composeAddresseeHonorific } from "@/lib/sale-dm-letter/addressee";
import SaleDmAdjustPanel from "@/components/sale-dm/adjust-panel";
import SaleDmVariantManager from "@/components/sale-dm/variant-manager";
import SaleDmLpVariantManager from "@/components/sale-dm/lp-variant-manager";
import SaleDmRecipientList from "@/components/sale-dm/recipient-list";
import SaleDmAggregateView from "@/components/sale-dm/aggregate-view";
import SaleDmInquiryList from "@/components/sale-dm/inquiry-list";
import { SaleDmStepGuide } from "@/components/sale-dm/step-guide";
import { CreationExclusionBanner } from "@/components/sale-dm/creation-exclusion-banner";
import { computeSaleDmGuideStep } from "@/lib/sale-dm-letter/step-guide";
import { isScenarioCampaignView, scenarioCampaignNotices } from "@/lib/sale-dm-letter/scenario-campaign-ui";
import { useEditScreenToken } from "@/hooks/use-edit-screen-token";
import { unconfirmConfirmText } from "@/lib/sale-dm-letter/unconfirm-text";
import { BackLink } from "@/components/ui/back-link";
import { Button } from "@/components/ui/button";

export default function SaleDmWorkspacePage() {
  const params = useParams<{ campaignId: string }>();
  const campaignId = params.campaignId;

  const [campaign, setCampaign] = useState<SaleDmCampaign | null>(null);
  // LP型ごと/組み合わせの表を出してよいか(公開LPのロールアウトスイッチ)。画面は env を読めないので
  // 集計API の応答から受け取る(@codex R10 P1)。取得前・取得失敗時は false=出さない側に倒す。
  const [lpMetricsEnabled, setLpMetricsEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  // キャンペーンを取り直すたびに増える。査定申込パネルの再読込の合図。
  const [reloadKey, setReloadKey] = useState(0);
  // 「種類を変える」は物件を書く=鍵のヘッダ(合言葉)を送る。合言葉の一生はこの画面が持つ
  // (use-edit-screen-token の決まり)。複製タブ確認が済む(tokenReady)までは変える操作を出さない。
  const { tokenReady } = useEditScreenToken();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { campaign } = await fetchSaleDmCampaign(campaignId);
      setCampaign(campaign);
      setReloadKey((k) => k + 1);
      setSelectedId((prev) => prev ?? campaign.recipients[0]?.id ?? null);
      // 表示の可否だけを取りに行く軽い問い合わせ。失敗しても作業画面は止めない(表を出さないだけ)。
      try {
        const agg = await fetchSaleDmAggregate(campaignId);
        setLpMetricsEnabled(agg.lpMetricsEnabled === true);
      } catch {
        setLpMetricsEnabled(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "キャンペーンの取得に失敗しました");
    } finally {
      setLoading(false);
    }
  }, [campaignId]);

  useEffect(() => {
    load();
  }, [load]);

  const selected: SaleDmDraft | null = useMemo(
    () => campaign?.recipients.find((r) => r.id === selectedId) ?? null,
    [campaign, selectedId],
  );
  const selectedVariant = useMemo(
    () => campaign?.variants.find((v) => v.id === selected?.variantId) ?? campaign?.variants[0] ?? null,
    [campaign, selected],
  );

  // プレビュー: 確定済み本文 + 宛名を Plan 2 レンダラ(全動的値を escape)で組む。
  // 差出人/追跡QR は印刷時に env/トークンから補完するため、プレビューでは空にする。
  const previewHtml = useMemo(() => {
    if (!selected || !selectedVariant) return "";
    return renderLetterHtml({
      designTemplate: selectedVariant.designTemplate,
      body: selected.body,
      addresseeName: selected.recipientName,
      // 印刷/CSV と同じ合成: 複数共有者なら「他共有者様」を付す。承認プレビューと郵送物の宛名を一致させ、
      // 代表者のみ宛ての見た目で承認 → 実際は「他共有者様」で郵送、という食い違いを防ぐ。
      honorific: composeAddresseeHonorific(selected.honorific, selected.coOwnerCount),
      recipientZip: selected.recipientZip,
      recipientAddress: selected.recipientAddress,
      senderName: "",
      senderContact: "",
      // 添え書きは種類ごと(印刷と同じ字)。古い応答で無いときは種類なしの字。
      tagline: selectedVariant.tagline ?? DEFAULT_TAGLINE,
      trackingToken: selected.id,
      // 手紙のイラスト(設計 2026-10-05)。印刷と同じ位置に出す。
      illustration: selectedVariant.illustration ?? null,
    });
  }, [selected, selectedVariant]);

  // 送付フローの対象件数: draft=確定対象 / confirmed=送付済みにする対象。
  // 本文が空(生成失敗 or 型変更で要再生成)の下書きは confirm route が確定対象から除外するため、
  // 「確定(N)」の件数も本文ありに限定し、ボタン件数と実際に確定される件数を一致させる。
  const draftIds = useMemo(
    // ⚠拒否・宛先不明の宛先は入れない。確定は1件でも含むとまとめて断られ、送れる宛先まで確定できない
    //   (@codex #449 R5)。印刷・送付からも外れる宛先。
    () =>
      (campaign?.recipients ?? [])
        .filter((r) => r.status === "draft" && r.body !== "" && !r.terminalExcluded)
        .map((r) => r.id),
    [campaign],
  );
  const confirmedIds = useMemo(
    // 拒否・宛先不明の宛先は送付済みにできない(サーバーが断る)=ボタンの対象と件数から外す(@codex #449 R7)。
    // 取得後に記録された分は、これまでどおりサーバーが断り、画面が件数で知らせる。
    () =>
      (campaign?.recipients ?? [])
        .filter((r) => r.status === "confirmed" && !r.terminalExcluded)
        .map((r) => r.id),
    [campaign],
  );

  // 手順の案内: 「印刷」はデータに残らない。別タブの印刷が本当にできたかも画面からは分からない
  // (設定不足の503・ポップアップの遮断など)。そこで印刷を押しただけでは進めず、帯の「印刷できた」を
  // 押したときの確定済みの顔ぶれを覚える(@codex #449 R1 P1: 失敗した印刷のまま送付済みへ進ませない)。
  // 顔ぶれが変わった(新たに確定した)ら、もう一度印刷の段に戻す。
  // 顔ぶれは「印刷に出る」確定済み(拒否・宛先不明を除く)で作る。印刷に出なかった宛先が後から出るように
  // なったら、もう一度印刷の段に戻す(@codex #449 R6)。
  const confirmedSig = useMemo(
    () =>
      (campaign?.recipients ?? [])
        .filter((r) => r.status === "confirmed" && !r.terminalExcluded)
        .map((r) => r.id)
        .join(","),
    [campaign],
  );
  const [printedFor, setPrintedFor] = useState<string | null>(null);
  const [printClickedFor, setPrintClickedFor] = useState<string | null>(null);
  // 「LP型を使わずに進む」(このキャンペーンについて・この端末に覚える)。LP型が1つも無いときだけ効く。
  const skipLpKey = `pm-sale-dm-guide-skip-lp:${campaignId}`;
  const [skipLp, setSkipLp] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(skipLpKey) === "1";
    } catch {
      return false;
    }
  });
  // 種類つきの発送(DMの種類 PR-S2)。手紙とLPは作成時に種類から組で付く=LPの追加・割り当ての段は出さない。
  const scenario = campaign ? isScenarioCampaignView(campaign) : false;
  // 画面上部の注意(開くたびに取り直した発送=DB から数える)。種類つきの発送だけ。
  const scenarioNotices = useMemo(
    () => (campaign && scenario ? scenarioCampaignNotices(campaign) : null),
    [campaign, scenario],
  );
  const guideState = useMemo(
    () =>
      campaign
        ? computeSaleDmGuideStep({
            recipients: campaign.recipients,
            variants: campaign.variants,
            lpVariants: campaign.lpVariants,
            printed: printedFor !== null && printedFor === confirmedSig,
            skipLp,
            scenarioCampaign: scenario,
          })
        : "no_recipients",
    [campaign, printedFor, confirmedSig, skipLp, scenario],
  );

  // 「確定分を未確定に戻す」の対象=確定済みの宛先すべて(拒否・宛先不明の宛先も戻せる・送付済みは入らない)。
  const unconfirmIds = useMemo(
    () => (campaign?.recipients ?? []).filter((r) => r.status === "confirmed").map((r) => r.id),
    [campaign],
  );
  // 操作を実行 → 再取得(状態を最新化)。失敗はエラー表示。
  const runAction = useCallback(
    async (fn: () => Promise<unknown>) => {
      setActionBusy(true);
      setError(null);
      try {
        await fn();
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : "操作に失敗しました");
      } finally {
        setActionBusy(false);
      }
    },
    [load],
  );

  // 「確定分を送付済みに」の一括実行(@codex #384 R4 P2)。Promise.all だと、印刷から
  // 除外された terminal(拒否/宛先不明)の1件が 409 で全体を reject し、**先に成功した
  // 遷移が画面に反映されない**(runAction が reload を飛ばす)。allSettled で全件を
  // 走らせ、terminal はエラーでなく「スキップ N 件」として通知し、他の失敗だけを
  // エラーにする(いずれの場合も runAction 側で reload される)。
  const markConfirmedSentBulk = useCallback(async (ids: string[]) => {
    const results = await Promise.allSettled(ids.map((id) => markSaleDmDraftSent(id)));
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    const terminalSkipped = rejected.filter((r) => apiErrorCode(r.reason) === "TERMINAL_RECIPIENT");
    const otherFailed = rejected.filter((r) => apiErrorCode(r.reason) !== "TERMINAL_RECIPIENT");
    if (terminalSkipped.length > 0) {
      window.alert(
        `${terminalSkipped.length} 件は拒否・宛先不明が記録されているか、所有者が業者と同じ名前か、所有者の名前か住所に読めない字(外字)があるため、送付済みにしませんでした(印刷からも除外されています)。`,
      );
    }
    if (otherFailed.length > 0) {
      // 成功分の reload を殺さないよう、まず載せ替えを終えてから最初の実エラーを投げる…
      // のではなく、ここで throw すると runAction が reload を飛ばす。エラー表示は
      // runAction の catch に任せつつ reload も走るよう、先に load 相当を挟まず
      // 「成功あり+失敗あり」でも必ず reload されるように throw は**しない**で
      // メッセージ表示だけ行う(次の操作/手動更新で残りは再試行できる)。
      const first = otherFailed[0].reason;
      window.alert(first instanceof Error ? first.message : "一部の宛先を送付済みにできませんでした");
    }
  }, []);

  // 全画面スピナーは初回ロード(まだ campaign が無い)時だけ。再取得(onChanged→load)では workspace を
  // アンマウントせず据え置き、操作中パネルのエラー握り潰し/入力中フォーム消失を防ぐ(更新はツールバーの
  // スピナー、一時エラーは下の非破壊バナーで示す)。
  if (loading && !campaign) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
        <span className="ml-2 text-sm text-gray-500">読み込み中...</span>
      </div>
    );
  }

  // campaign が無い(初回ロード失敗等)ときだけ全画面エラー。読み込み済みなら再取得/操作の一時エラーで
  // workspace を消さず、下の非破壊バナー(role=alert)で表示する。
  if (!campaign) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
        {error ?? "キャンペーンが見つかりません"}
        <Button variant="ghost" size="sm" onClick={load} className="ml-2 underline hover:no-underline text-red-700 dark:text-red-300">再試行</Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 発送一覧へ戻る(画面すっきり化 第1回・2026-10-15)。 */}
      <BackLink href="/properties/sale-dm" to="売却DMの発送一覧" />
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-bold text-gray-800">{campaign.name}</h2>
        <span className="text-sm text-gray-500">{campaign.recipients.length} 通</span>
      </div>

      {/* 再取得/操作の一時エラーは workspace を消さず非破壊的に表示(初回ロード失敗は上の全画面分岐)。
          パネルが据え置かれるので、操作中パネル自身のエラーはパネル内に出る。ここはページ全体(load/送付フロー)用。 */}
      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      {/* 作ったときに自動で外した宛先・「送付不可」にした物件(作成の知らせと同じ文。0件なら出さない・2026-12-09)。 */}
      <CreationExclusionBanner exclusions={campaign?.creationExclusions} />

      {/* 種類つきの発送の注意(0件なら出さない)。 */}
      {scenarioNotices && (scenarioNotices.blankDrafts > 0 || scenarioNotices.lpMissingNames.length > 0) && (
        <div className="space-y-0.5 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
          {scenarioNotices.blankDrafts > 0 && (
            <p>
              本文が空の下書き {scenarioNotices.blankDrafts}件(物件の住所・種別を補ってから『差し込み』で入れ直してください)
            </p>
          )}
          {scenarioNotices.lpMissingNames.length > 0 && (
            <p>
              LPが未登録の種類: {scenarioNotices.lpMissingNames.join("、")}(QRは会社のホームページへ転送されます)
            </p>
          )}
        </div>
      )}

      {/* 手順の案内(次に押すボタンを光らせる・発注者決定 2026-09-27)。 */}
      <SaleDmStepGuide
        state={guideState}
        scenarioCampaign={scenario}
        onSkipLp={
          (campaign?.lpVariants.length ?? 0) === 0
            ? () => {
                setSkipLp(true);
                try {
                  window.localStorage.setItem(skipLpKey, "1");
                } catch {
                  // 保存できない端末では、この画面を開いているあいだだけ効く。
                }
              }
            : undefined
        }
        onPrintConfirmed={
          printClickedFor !== null && printClickedFor === confirmedSig ? () => setPrintedFor(confirmedSig) : undefined
        }
      />

      {/* 送付フロー: 確定(draft→confirmed)→ 印刷/CSV → 送付済み(confirmed→sent・反響入力解禁) */}
      <div className="flex flex-wrap items-center gap-2">
        {draftIds.length > 0 && (
          <Button
            variant="primary"
            onClick={() => runAction(() => confirmSaleDmDrafts(draftIds))}
            disabled={actionBusy}
            data-guide="confirm"
            title="下書きを確定する(印刷対象は確定済みのみ)"
          >
            <CheckCircle2 className="h-4 w-4" />
            確定({draftIds.length})
          </Button>
        )}
        <Button
          variant="secondary"
          onClick={() => {
            if (confirmedSig !== "") setPrintClickedFor(confirmedSig);
            window.open(saleDmPrintUrl(campaignId), "_blank", "noopener");
          }}
          disabled={actionBusy}
          data-guide="print"
          title="確定済みの手紙を別タブで開いて印刷"
        >
          <Printer className="h-4 w-4" />
          印刷
        </Button>
        <Button
          variant="secondary"
          onClick={() => window.open(saleDmExportUrl(campaignId), "_blank", "noopener")}
          disabled={actionBusy}
          title="差込用 CSV をダウンロード"
        >
          <Download className="h-4 w-4" />
          CSV出力
        </Button>
        {confirmedIds.length > 0 && (
          <Button
            variant="success"
            onClick={() => runAction(() => markConfirmedSentBulk(confirmedIds))}
            disabled={actionBusy}
            data-guide="sent"
            title="確定済みを送付済みにする(配達結果・反響の入力が解禁)"
          >
            <Send className="h-4 w-4" />
            確定分を送付済みに({confirmedIds.length})
          </Button>
        )}
        {unconfirmIds.length > 0 && (
          <Button
            variant="secondary"
            onClick={() => {
              if (!window.confirm(unconfirmConfirmText(unconfirmIds.length))) return;
              void runAction(() => unconfirmSaleDmDrafts(unconfirmIds));
            }}
            disabled={actionBusy}
            title="間違えて確定したときに、確定済みの宛先を未確定に戻します(本文は残ります・送付済みは戻せません)"
          >
            確定分を未確定に戻す({unconfirmIds.length})
          </Button>
        )}
        {(actionBusy || loading) && <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />}
      </div>

      <SaleDmAggregateView campaign={campaign} lpMetricsEnabled={lpMetricsEnabled} />

      <SaleDmInquiryList campaign={campaign} reloadKey={reloadKey} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr_320px]">
        {/* 左: 調整パネル + A/B型管理 */}
        <div className="space-y-4">
          <div className="rounded-lg border border-gray-200 bg-white p-4">
            <SaleDmAdjustPanel campaign={campaign} selected={selected} onChanged={load} scenarioChangeReady={tokenReady} />
          </div>
          <div className="rounded-lg border border-gray-200 bg-white p-4">
            <SaleDmVariantManager campaign={campaign} onChanged={load} />
          </div>
          <div className="rounded-lg border border-gray-200 bg-white p-4">
            <SaleDmLpVariantManager campaign={campaign} onChanged={load} />
          </div>
        </div>

        {/* 中央: 手紙プレビュー */}
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          {selected ? (
            <div
              data-pii-protected
              data-pii-surface="owner"
              className="sale-dm-preview mx-auto max-w-[640px]"
              dangerouslySetInnerHTML={{ __html: previewHtml }}
            />
          ) : (
            <p className="py-12 text-center text-sm text-gray-500">宛先を選択してください</p>
          )}
        </div>

        {/* 右: 宛先リスト */}
        <div className="rounded-lg border border-gray-200 bg-white p-4">
          <SaleDmRecipientList
            campaign={campaign}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onChanged={load}
          />
        </div>
      </div>
    </div>
  );
}
