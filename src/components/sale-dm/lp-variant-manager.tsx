"use client";

import { useMemo, useState } from "react";
import { Loader2, Plus, Trash2, Pencil, FileText, Copy, Image as ImageIcon, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SaleDmCampaign, SaleDmLpVariant, SaleDmLpVariantOptions } from "@/lib/api-client";
import {
  createSaleDmLpVariant,
  updateSaleDmLpVariant,
  deleteSaleDmLpVariant,
  fetchSaleDmLpVariantPrompt,
  saveSaleDmLpVariantTemplate,
  campaignLpMediaApi,
  LP_PREVIEW_URL,
} from "@/lib/api-client";
import { TONE_OPTIONS, LENGTH_OPTIONS, APPEAL_OPTIONS, STRENGTH_OPTIONS } from "@/lib/sale-dm-letter/adjust-model";
import LpMediaPanel from "./lp-media-panel";
import LpPreviewPanel from "./lp-preview-panel";
import { AiTextSteps } from "@/components/sale-dm/ai-text-steps";
import ScenarioEditLink from "@/components/sale-dm/scenario-edit-link";
import { guideTargetIds } from "@/lib/sale-dm-letter/step-guide";
import { isScenarioCampaignView } from "@/lib/sale-dm-letter/scenario-campaign-ui";
import { lpVariantEditLockedReason } from "@/lib/sale-dm-letter/freeze";

const DEFAULT_OPTIONS: SaleDmLpVariantOptions = { tone: "formal", length: "medium", appeal: "price", strength: "low" };
type FormState = { label: string; options: SaleDmLpVariantOptions };

// LP型(設計 2026-09-08 §2.1/§2.2)の管理パネル。DM型と独立の A/B 軸。
// 割当はDM型のパネルの「均等に割り当て」が両軸をまとめて行う(assign route)。
export default function SaleDmLpVariantManager({ campaign, onChanged }: { campaign: SaleDmCampaign; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [form, setForm] = useState<FormState>({ label: "", options: { ...DEFAULT_OPTIONS } });

  const [letterFor, setLetterFor] = useState<SaleDmLpVariant | null>(null);
  const [letter, setLetter] = useState<{ prompt: string; digest: string; frozen: boolean; frozenReason?: "settled" | "marked" | null; rawTemplate: string | null; bodyDigest: string } | null>(null);
  const [pasteBody, setPasteBody] = useState("");
  const [letterNotice, setLetterNotice] = useState<string | null>(null);
  const [mediaFor, setMediaFor] = useState<SaleDmLpVariant | null>(null);
  const [previewFor, setPreviewFor] = useState<SaleDmLpVariant | null>(null);
  // 「写真と図」の呼び先(共用部品へ注入)。⚠useMemo で固定する(部品は api が変わるたびに読み直す)。
  const mediaForId = mediaFor?.id ?? null;
  const mediaApi = useMemo(() => (mediaForId ? campaignLpMediaApi(campaign.id, mediaForId) : null), [campaign.id, mediaForId]);

  const run = async (fn: () => Promise<unknown>, keepPanel = false) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      if (!keepPanel) setEditing(null);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "処理に失敗しました");
    } finally {
      setBusy(false);
    }
  };

  const countByLp = (lid: string) => campaign.recipients.filter((r) => r.lpVariantId === lid).length;
  const sentByLp = (lid: string) => campaign.recipients.filter((r) => r.lpVariantId === lid && r.status === "sent").length;

  const startNew = () => { setForm({ label: "", options: { ...DEFAULT_OPTIONS } }); setEditing("new"); };
  const startEdit = (v: SaleDmLpVariant) => { setForm({ label: v.label, options: { tone: v.tone, length: v.length, appeal: v.appeal, strength: v.strength } }); setEditing(v.id); };
  const copyFromDm = (variantId: string) => {
    const v = campaign.variants.find((x) => x.id === variantId);
    if (!v) return;
    setForm((f) => ({ ...f, options: { tone: v.tone, length: v.length, appeal: v.appeal, strength: v.strength } }));
  };
  const setOpt = (k: keyof SaleDmLpVariantOptions, value: string) => setForm((f) => ({ ...f, options: { ...f.options, [k]: value } }));

  const submit = () => {
    if (editing === "new") return run(() => createSaleDmLpVariant(campaign.id, { label: form.label, options: form.options }));
    if (!editing) return;
    const prev = campaign.lpVariants.find((v) => v.id === editing);
    const optionChanged = !!prev && (["tone", "length", "appeal", "strength"] as const).some((k) => prev[k] !== form.options[k]);
    // 続けてもサーバーが止める変更は、確認文より先に理由を出す(2026-12-12 実機確認)。
    // 送付済みの宛先があればラベルだけでも止める・確定済みだけなら文体の設定を変えるときだけ止める(サーバーと同じ順)。
    const lockedReason = prev
      ? lpVariantEditLockedReason({
          templateFrozenAt: prev.templateFrozenAt,
          recipientStatuses: campaign.recipients.filter((r) => r.lpVariantId === prev.id).map((r) => r.status),
          optionChanged,
        })
      : null;
    if (lockedReason) {
      setError(lockedReason);
      return;
    }
    if (optionChanged && !window.confirm("文体の設定を変えると、このLP型に保存済みの文章と写真・図の枠は消えます(貼り直しが必要です)。続けますか？")) return;
    return run(() => updateSaleDmLpVariant(campaign.id, editing, { label: form.label, options: form.options }));
  };
  const remove = (v: SaleDmLpVariant) => {
    if (!window.confirm(`LP型「${v.label}」を削除します。割り当て中の未送付宛先は割当なしに戻ります。よろしいですか？(一度でも確定したLP型は削除できません)`)) return;
    run(() => deleteSaleDmLpVariant(campaign.id, v.id));
  };

  const openLetter = (v: SaleDmLpVariant) =>
    run(async () => {
      setMediaFor(null);
      setPreviewFor(null);
      const res = await fetchSaleDmLpVariantPrompt(campaign.id, v.id);
      setLetterFor(v);
      setLetter(res);
      setPasteBody(res.rawTemplate ?? "");
      setLetterNotice(null);
    }, true);
  const openMedia = (v: SaleDmLpVariant) => {
    setLetterFor(null);
    setLetter(null);
    setPreviewFor(null);
    setMediaFor(v);
  };
  const openPreview = (v: SaleDmLpVariant) => {
    setLetterFor(null);
    setLetter(null);
    setMediaFor(null);
    setPreviewFor(v);
  };
  const copyPrompt = () =>
    run(async () => {
      if (!letter) return;
      await navigator.clipboard.writeText(letter.prompt);
      setLetterNotice("プロンプトをコピーしました。お手元のAIに貼り付けてください");
    }, true);
  const saveTemplate = () =>
    run(async () => {
      if (!letterFor || !letter) return;
      const r = await saveSaleDmLpVariantTemplate(campaign.id, letterFor.id, { body: pasteBody, promptDigest: letter.digest, baseBodyDigest: letter.bodyDigest });
      // 保存の応答が返した指紋へ更新する(取り直さない。DM型と同じ理由)。
      setLetter({ ...letter, rawTemplate: pasteBody, bodyDigest: r.bodyDigest });
      const mediaDropped = r.parts?.mediaDropped ?? 0;
      setLetterNotice(
        r.changed && r.parts
          ? `保存しました。見出し「${r.parts.headline}」・本文 ${r.parts.bodyLength} 字・よくある質問 ${r.parts.faqCount} 組${r.parts.lead ? "・リード文あり" : "・リード文なし"}${mediaDropped > 0 ? `・小見出しが変わったため写真や図を外した節 ${mediaDropped}` : ""}`
          : "同じ文章が保存済みです(変更はありません)",
      );
    }, true);

  // 手順の案内が光らせる書類のアイコン: 文章の無いLP型を割り当てた宛先がいればそのLP型(@codex #449 R1)。
  const lpGuideId = guideTargetIds(campaign).lpVariantId;
  // 種類つきの発送(DMの種類 PR-S2): LPは種類から写したもの。追加・編集・削除は出さない(サーバーも 409)。
  // 文章の貼り直し・写真と図・プレビューは出す。種類なしの発送の画面は変えない。
  const scenario = isScenarioCampaignView(campaign);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-gray-700">{scenario ? "ご案内ページ(DMの種類ごと)" : "LP型(ご案内ページの A/B)"}</h3>
        {!scenario && (
        <Button type="button" variant="secondary" size="sm" onClick={startNew} disabled={busy} data-guide="add_lp">
          <Plus className="h-3.5 w-3.5" /> LP型を追加
        </Button>
        )}
      </div>
      {scenario && campaign.lpVariants.length === 0 && (
        <p className="text-xs text-gray-500">この発送の種類には、ご案内ページが登録されていません(お手紙のQRは会社のホームページへ転送されます)。</p>
      )}
      {!scenario && campaign.lpVariants.length === 0 && (
        <p className="text-xs text-gray-500">LP型がまだありません。「LP型を追加」でラベルを入れて保存し、できた行の書類のアイコンから文章を貼り付けます。文章のあるLP型を割り当てた宛先は、お手紙のQRからこのご案内ページが開きます。</p>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}

      <ul className="space-y-1">
        {campaign.lpVariants.map((v) => (
          <li key={v.id} className="flex items-center justify-between rounded border border-gray-200 px-2 py-1.5 text-xs">
            <div>
              <span className="font-medium text-gray-700">{scenario ? `DMの種類: ${v.label}` : v.label}</span>
              <span className="ml-2 text-gray-400">割当 {countByLp(v.id)} 件(送付済 {sentByLp(v.id)})</span>
              {v.headline ? <span className="ml-2 text-gray-500">「{v.headline}」</span> : <span className="ml-2 text-amber-700">文章なし</span>}
            </div>
            <div className="flex gap-1">
              <Button type="button" variant="ghost" size="sm" onClick={() => openLetter(v)} disabled={busy} data-guide={v.id === lpGuideId ? "lp_text" : undefined} aria-label={`LP型「${v.label}」の文章`} title="プロンプトを表示して、手元のAIで作った文章を貼り付けます" className="text-indigo-600"><FileText className="h-3.5 w-3.5" /></Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => openMedia(v)} disabled={busy || !v.headline} aria-label={`LP型「${v.label}」の写真と図`} title={v.headline ? "写真と図" : "先に文章を保存してください"} className="text-emerald-700"><ImageIcon className="h-3.5 w-3.5" /></Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => openPreview(v)} disabled={busy || !v.headline} aria-label={`LP型「${v.label}」のプレビュー`} title={v.headline ? "プレビュー" : "先に文章を保存してください"} className="text-sky-700"><Eye className="h-3.5 w-3.5" /></Button>
              {!scenario && (
              <Button type="button" variant="ghost" size="sm" onClick={() => startEdit(v)} disabled={busy} aria-label={`LP型「${v.label}」を編集`} className="text-gray-600"><Pencil className="h-3.5 w-3.5" /></Button>
              )}
              {!scenario && (
              <Button type="button" variant="ghost" size="sm" onClick={() => remove(v)} disabled={busy} aria-label={`LP型「${v.label}」を削除`} className="text-red-600"><Trash2 className="h-3.5 w-3.5" /></Button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {!scenario && editing && (
        <div className="space-y-2 rounded-md border border-gray-200 bg-gray-50 p-3 text-xs">
          <label className="block">
            <span className="text-gray-600">ラベル</span>
            <input value={form.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} maxLength={40} placeholder="例: 相続向けA" className="mt-0.5 w-full rounded-md border border-gray-300 px-2 py-1 text-sm" />
          </label>
          {/* ⚠ラベルが空だと保存が押せない。理由が無いと「押しても何も起きない」に見える(2026-09-26 実機テスト)。 */}
          {form.label.trim().length === 0 && <p className="text-amber-700">ラベルを入れると保存できます</p>}
          {campaign.variants.length > 0 && (
            <label className="block">
              <span className="text-gray-600">DM型の設定を写す</span>
              <select defaultValue="" onChange={(e) => copyFromDm(e.target.value)} className="mt-0.5 w-full rounded-md border border-gray-300 px-2 py-1 text-sm">
                <option value="">(選ぶと文体4項目を写します)</option>
                {campaign.variants.map((v) => <option key={v.id} value={v.id}>型 {v.label}</option>)}
              </select>
            </label>
          )}
          {([["tone", "トーン", TONE_OPTIONS], ["length", "長さ", LENGTH_OPTIONS], ["appeal", "訴求の軸", APPEAL_OPTIONS], ["strength", "押しの強さ", STRENGTH_OPTIONS]] as const).map(([k, name, opts]) => (
            <label key={k} className="block">
              <span className="text-gray-600">{name}</span>
              <select value={form.options[k]} onChange={(e) => setOpt(k, e.target.value)} className="mt-0.5 w-full rounded-md border border-gray-300 px-2 py-1 text-sm">
                {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          ))}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(null)} disabled={busy}>キャンセル</Button>
            <Button type="button" size="sm" onClick={submit} disabled={busy || form.label.trim().length === 0} data-guide={editing === "new" ? "add_lp_save" : undefined}>
              {busy && <Loader2 className="h-3 w-3 animate-spin" />} 保存
            </Button>
          </div>
        </div>
      )}

      {letterFor && letter && (
        <div className="mt-3 rounded-md border border-indigo-200 bg-indigo-50/40 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-medium text-gray-700">「{letterFor.label}」の文章</span>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setLetterFor(null); setLetter(null); setLetterNotice(null); }} className="text-gray-500">閉じる</Button>
          </div>
          {letter.frozen && letter.rawTemplate ? (
            <p className="mt-2 rounded bg-amber-50 px-2 py-1.5 text-amber-800">{scenario ? <>{letter.frozenReason === "marked" ? "この種類のご案内ページは一度確定したため" : "この種類のご案内ページには確定・送付済みの宛先があるため"}、文章は変更できません。文章を変えるときは「DMの種類」の画面で直し、新しい発送を作ってください。<ScenarioEditLink scenarioId={letterFor.scenarioId} /></> : letter.frozenReason === "marked" ? "一度確定したLP型のため、文章は変更できません。文章を変えるときは新しいLP型を追加してください。" : "このLP型には確定・送付済みの宛先があるため、文章は変更できません。文章を変えるときは新しいLP型を追加してください。"}</p>
          ) : (
            <>
              {letter.frozen && <p className="mt-2 rounded bg-amber-50 px-2 py-1.5 text-amber-800">{letter.frozenReason === "marked" ? "このLP型は一度確定していますが" : "このLP型には確定・送付済みの宛先がありますが"}、文章がまだ保存されていません。最初の1回だけ登録できます。</p>}
              <AiTextSteps saveLabel="文章を保存" />
              <p className="mt-1 text-gray-500">返ってきた文章は【見出し】〜【よくある質問】までをそのまま貼ります。</p>
              <div className="mt-1.5 flex items-start gap-2">
                <pre className="max-h-40 flex-1 overflow-auto whitespace-pre-wrap rounded border border-gray-200 bg-white p-2 text-[11px] leading-relaxed text-gray-700">{letter.prompt}</pre>
                <Button type="button" variant="secondary" size="sm" onClick={copyPrompt} disabled={busy}><Copy className="h-3.5 w-3.5" />コピー</Button>
              </div>
              <textarea value={pasteBody} onChange={(e) => setPasteBody(e.target.value)} placeholder="ここに、お手元のAIで作った文章を貼り付けてください(【見出し】から始まります)" rows={10} className="mt-2 w-full rounded-md border border-gray-300 px-2 py-1 text-sm" />
              <div className="mt-1.5 flex justify-end gap-2">
                <Button type="button" size="sm" onClick={saveTemplate} disabled={busy} data-guide={letterFor?.id === lpGuideId ? "lp_text_save" : undefined}>文章を保存</Button>
              </div>
            </>
          )}
          {letterNotice && <p className="mt-2 rounded bg-white px-2 py-1.5 text-gray-700">{letterNotice}</p>}
        </div>
      )}

      {mediaFor && mediaApi && <LpMediaPanel key={mediaFor.id} api={mediaApi} label={mediaFor.label} onClose={() => setMediaFor(null)} />}
      {previewFor && <LpPreviewPanel key={previewFor.id} previewUrl={(d) => LP_PREVIEW_URL(campaign.id, previewFor.id, d)} label={previewFor.label} onClose={() => setPreviewFor(null)} />}
    </div>
  );
}
