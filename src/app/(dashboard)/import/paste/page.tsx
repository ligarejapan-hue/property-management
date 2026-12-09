"use client";

/**
 * 「貼り付けて物件化」画面（Task 9）。
 *
 * 反響メール・査定依頼フォームの内容をコピーして貼り付ける（または PDF を
 * アップロードする）と、そこから住所・所有者などを読み取って下書きを作る。
 * 人が確認・修正してから登録する（読み取り結果を無言で信用しない）。
 *
 * この画面自体は状態(state)を持つだけの薄い入れ物。表示は
 * `PasteImportReview`（表示専用部品）に委ねる。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import ImportSwitcher from "@/components/import/import-switcher";
import FileDropZone from "@/components/ui/file-drop-zone";
import { FileText } from "lucide-react";
import HandedFileSlot from "@/components/import/handed-file-slot";
import { clearHandoff, peekHandoffFile } from "@/lib/import-drop/handoff";
import {
  PasteImportReview,
  defaultPropertyValues,
  defaultOwnerValues,
  defaultOwnerMode,
  foldNoColumnFieldsIntoNote,
  stripFilledRawLines,
  hasMatchKindWeakened,
  type OwnerMatchKind,
  type PasteDuplicatesResult,
  type SimilarPropertySummary,
  type SameContentSummary,
  SAME_CONTENT_PROPERTY_FIELDS,
  type OwnerCandidateSummary,
  type OwnerMode,
  type PropertyFieldKey,
  type PropertyValues,
  type OwnerFieldKey,
  type OwnerValues,
} from "@/components/import/paste-import-review";
import type { PasteDraft } from "@/lib/paste-import/types";
import { composePasteOwnerNote } from "@/lib/paste-import/paste-owner-note";
import { AUTO_CHOICE, type BuildingChoice } from "@/lib/building-link/resolve";
import { stashBuildingLinkNotice } from "@/lib/building-link/notice";
import { areaChanged } from "@/lib/building-link/combobox-model";
// ⚠apply.ts は prisma を読むサーバー側のファイル。型だけを読む。
import type { BuildingLinkOutcome } from "@/lib/building-link/apply";
import { draftKey } from "@/lib/drafts/draft-store";
import { httpError, isDefiniteSubmitFailure } from "@/lib/drafts/submit-outcome";
import {
  compactPasteDraftForPending,
  isPasteDraftEmpty,
  parsePasteDraft,
  pdfReselectReason,
  type PasteScreenDraft,
} from "@/lib/drafts/screens/paste";
import { useClientReady, useDraftAutosave, useRestoredDraft } from "@/hooks/use-draft";
import {
  DraftPendingNotice,
  DraftReselectFileNotice,
  DraftRestoredNotice,
  DraftTooLargeNotice,
} from "@/components/drafts/draft-notices";

interface PasteApiResponse {
  draft: PasteDraft;
  duplicates: PasteDuplicatesResult;
  similar: SimilarPropertySummary[];
  /** 住所・建物名・部屋番号・所有者の名前がすべて同じ物件(査定ナンバーの無い依頼だけ)。 */
  sameContent?: SameContentSummary[];
  ownerCandidates: OwnerCandidateSummary[];
  /** 所有者候補が取得上限に達して確認しきれなかった（21巡目 ②）。 */
  ownerCandidatesTruncated: boolean;
  /**
   * PDF を投入したときだけ、そこから取り出した本文が入る（貼り付け経路では null）。
   * ⚠PDF の人は原文を手元に持っていないため、これが無いと確認画面の左側で
   *   何も突き合わせられない（以前は「（PDF: ファイル名）」しか出ていなかった）。
   */
  extractedText: string | null;
}

/** 見直しAPI(/api/import/paste/recheck)の応答。下書きAPIと同じ形の一部。 */
interface PasteRecheckResponse {
  duplicates: PasteDuplicatesResult;
  similar: SimilarPropertySummary[];
  sameContent?: SameContentSummary[];
  ownerCandidates: OwnerCandidateSummary[];
  ownerCandidatesTruncated: boolean;
}

interface CommitApiResponse {
  propertyId: string;
  ownerId: string | null;
  /** 棟へつないだ結果(物件詳細の上に1回だけ知らせる)。 */
  buildingLink?: BuildingLinkOutcome | null;
}

/** 非2xx応答からエラーの文と種類を取り出す（api-client.ts の toApiError と同じ姿勢）。 */
async function readApiError(res: Response): Promise<{ message: string; code: string | null }> {
  const body = await res.json().catch(() => null);
  return {
    message: body?.error?.message ?? `処理に失敗しました（${res.status}）`,
    code: typeof body?.error?.code === "string" ? body.error.code : null,
  };
}

async function readApiErrorMessage(res: Response): Promise<string> {
  const { message } = await readApiError(res);
  return message;
}

const sameContentKey = (list: readonly SameContentSummary[]) => list.map((x) => x.id).sort().join(",");

function PasteImportScreen({ draftEnabled }: { draftEnabled: boolean }) {
  const router = useRouter();
  // 作業中の控え。別のメニューへ移って戻っても続きから(設計書 2026-10-13 §2 S1)。
  const draftKeyValue = draftEnabled ? draftKey("paste") : null;
  const restored = useRestoredDraft(draftKeyValue, parsePasteDraft);

  // 「ファイルを入れる」から持ってきた反響の PDF(2026-10-28 第2段)。最初の描画で読み、描き終えたら消す。
  //   ⚠新しく持ってきた PDF は**最初から読む**(控えの確認の途中は使わない)。前の PDF の確認の途中に
  //   新しい PDF を差し込むと、前の PDF の入力で新しい PDF を登録できてしまう(@codex #607 P1)。
  //   登録中に離れた印(pendingSubmit)だけは控えから引き継ぐ(確かめるまで止める)。
  const [handed] = useState(() => peekHandoffFile("paste_pdf"));
  useEffect(() => {
    clearHandoff("paste_pdf");
  }, []);
  const r0 = handed !== null ? null : (restored?.data.review ?? null);

  // ---- 入力(貼り付け or PDF) ----
  // PDF を持ってきたときは貼り付けの文章を使わない(PDF と文章はどちらか一方)。
  const [rawText, setRawText] = useState(handed ? "" : (restored?.data.rawText ?? ""));
  const [pdfFile, setPdfFile] = useState<File | null>(handed);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);

  // ---- 読み取り結果(下書き) ----
  const [draft, setDraft] = useState<PasteDraft | null>(r0?.draft ?? null);
  const [duplicates, setDuplicates] = useState<PasteDuplicatesResult | null>(r0?.duplicates ?? null);
  const [similar, setSimilar] = useState<SimilarPropertySummary[]>(r0?.similar ?? []);
  const [ownerCandidates, setOwnerCandidates] = useState<OwnerCandidateSummary[]>(r0?.ownerCandidates ?? []);
  const [ownerCandidatesTruncated, setOwnerCandidatesTruncated] = useState(r0?.ownerCandidatesTruncated ?? false);
  /** 確認画面の左側に出す原文。PDF はサーバーが取り出した本文を使う。 */
  const [extractedText, setExtractedText] = useState<string | null>(r0?.extractedText ?? null);

  // ---- 人が直した最終値 ----
  const [propertyValues, setPropertyValues] = useState<PropertyValues | null>(r0?.propertyValues ?? null);
  const [ownerValues, setOwnerValues] = useState<OwnerValues | null>(r0?.ownerValues ?? null);
  const [note, setNote] = useState(r0?.note ?? "");
  /** 査定ナンバー等の外部キー。⚠人が確認・修正できる欄として持つ(設計書 §5.4)。 */
  const [externalLinkKey, setExternalLinkKey] = useState(r0?.externalLinkKey ?? "");
  const [recheckError, setRecheckError] = useState<string | null>(null);
  const [ownerMode, setOwnerMode] = useState<OwnerMode>(r0?.ownerMode ?? "none");
  /**
   * 同じ内容の物件(査定ナンバーの無い依頼で、住所・建物名・部屋番号・所有者の名前がすべて同じ)。
   * あれば「別の依頼として登録する」のチェックを入れるまで登録させない(2026-11-15 発注者決定)。
   * ⚠控えには残さない。戻した画面では、登録を押したときの見直しで出し直す。
   */
  const [sameContent, setSameContent] = useState<SameContentSummary[]>([]);
  /** 登録APIが「同じ内容の物件がある」と断った(この人には見えない物件が相手・同時に貼られた)。 */
  const [sameContentUnseen, setSameContentUnseen] = useState(false);
  const [sameContentConfirmed, setSameContentConfirmed] = useState(false);
  /** 確かめた相手が入れ替わったら、チェックは外す(見ていない相手を確かめたことにしない)。 */
  const applySameContent = useCallback((next: SameContentSummary[]) => {
    setSameContent((prev) => {
      if (sameContentKey(prev) !== sameContentKey(next)) setSameContentConfirmed(false);
      return next;
    });
  }, []);
  /** 判定に使う欄を直したら、確かめ直してもらう。 */
  const resetSameContentConfirm = useCallback(() => {
    setSameContentUnseen(false);
    setSameContentConfirmed(false);
  }, []);
  /**
   * 選んだ所有者と、**選んだ瞬間の一致の種類**。
   *
   * ⚠id だけでなく種類も**選択時に固定**する(@codex PR#414 15巡目 ②)。
   *   住所を編集した blur の再判定が走っている最中に候補をクリックすると、
   *   あとから届いた応答が候補リストを `name_only` に書き換える。
   *   比較の基準を候補リストに置いていると、その汚染された値どうしを比べて
   *   「弱化なし」と判断し、**確認なしで紐付く**。基準を選択時に固定すれば、
   *   応答がいつ届いても判定は変わらない。
   */
  const [linkedOwner, setLinkedOwner] = useState<
    { id: string; matchKindAtSelection: OwnerMatchKind } | null
  >(r0?.linkedOwner ?? null);
  const linkedOwnerId = linkedOwner?.id ?? null;

  // ---- 登録 ----
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  // 建物名から棟へつなぐ選び方(区分マンションのときだけ送る)。
  const [buildingChoice, setBuildingChoice] = useState<BuildingChoice>(r0?.buildingChoice ?? AUTO_CHOICE);

  /** 戻した確認画面が PDF から作ったもののとき、そのファイル名(選び直すまで登録できない)。 */
  const [reselectName, setReselectName] = useState<string | null>(r0 ? (restored?.data.pdfFileName ?? null) : null);
  // 前回、登録の返事が来る前に離れた=登録されたか分からない。確かめるまで見るだけにする(§5.1)。
  const [pendingBlocked, setPendingBlocked] = useState(restored?.pendingSubmit != null);
  const [restoredDismissed, setRestoredDismissed] = useState(false);

  const draftData = useMemo<PasteScreenDraft>(
    () => ({
      rev: 1,
      rawText,
      // ⚠選び直しで違う名前のPDFを選んでも、控えには読み取った元のPDFの名前を残す(読み直すまで)。
      //   選んだ名前を残すと、次に戻ったとき見直しの中身と違う書類を案内してしまう(@codex P1)。
      pdfFileName: draft ? (reselectName ?? pdfFile?.name ?? null) : null,
      review:
        draft && propertyValues && ownerValues
          ? {
              draft, duplicates, similar, ownerCandidates, ownerCandidatesTruncated, extractedText,
              propertyValues, ownerValues, note, externalLinkKey, ownerMode, linkedOwner, buildingChoice,
            }
          : null,
    }),
    [
      rawText, pdfFile, reselectName, draft, duplicates, similar, ownerCandidates, ownerCandidatesTruncated,
      extractedText, propertyValues, ownerValues, note, externalLinkKey, ownerMode, linkedOwner, buildingChoice,
    ],
  );
  const draftSaver = useDraftAutosave(draftKeyValue, draftData, isPasteDraftEmpty, restored, {
    compactForPending: compactPasteDraftForPending,
  });
  // 画面に出ているか。⚠登録の直前の見直しの間に画面を離れたら、その登録は送らない
  //   (戻った画面にも同じ内容があり、二重に登録できてしまう・@codex P1)。
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const reselectReason = pdfReselectReason({ hasReview: draft !== null, pdfFileName: reselectName, hasPdfFile: pdfFile !== null });

  const handleRead = useCallback(async () => {
    setReading(true);
    setReadError(null);
    try {
      let res: Response;
      if (pdfFile) {
        const form = new FormData();
        form.append("file", pdfFile);
        res = await fetch("/api/import/paste", { method: "POST", body: form });
      } else {
        if (rawText.trim() === "") {
          throw new Error("貼り付けた文章がありません");
        }
        res = await fetch("/api/import/paste", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: rawText }),
        });
      }
      if (!res.ok) throw new Error(await readApiErrorMessage(res));
      const data = (await res.json()) as PasteApiResponse;

      setDraft(data.draft);
      setDuplicates(data.duplicates);
      setSimilar(data.similar);
      setSameContent(data.sameContent ?? []);
      setSameContentUnseen(false);
      setSameContentConfirmed(false);
      setOwnerCandidates(data.ownerCandidates);
      setOwnerCandidatesTruncated(data.ownerCandidatesTruncated);
      setExtractedText(data.extractedText);
      setPropertyValues(defaultPropertyValues(data.draft));
      setOwnerValues(defaultOwnerValues(data.draft));
      setNote(data.draft.noteFromUnmapped);
      setExternalLinkKey(data.draft.externalLinkKey ?? "");
      setRecheckError(null);
      setOwnerMode(defaultOwnerMode(data.draft));
      setLinkedOwner(null);
      setRegisterError(null);
      setBuildingChoice(AUTO_CHOICE);
      setReselectName(null);
    } catch (e) {
      setReadError(e instanceof Error ? e.message : "読み取りに失敗しました");
    } finally {
      setReading(false);
    }
  }, [pdfFile, rawText]);

  const handlePropertyFieldChange = useCallback((key: PropertyFieldKey, value: string) => {
    setPropertyValues((prev) => (prev ? { ...prev, [key]: value } : prev));
    if (SAME_CONTENT_PROPERTY_FIELDS.has(key)) resetSameContentConfirm();
    // 棟の選び方は種別ごとの話なので、種別を変えたら自動に戻す(新規登録と同じ)。
    if (key === "propertyType") setBuildingChoice(AUTO_CHOICE);
    // ⚠住所の町丁目が変わったら、選んだ棟(前の丁目での判断)を外して auto に戻す(@codex R4)。
    //   番地だけの直しでは保つ。
    if (key === "address" && propertyValues && areaChanged(propertyValues.address, value)) {
      setBuildingChoice(AUTO_CHOICE);
    }
  }, [propertyValues, resetSameContentConfirm]);

  const handleOwnerFieldChange = useCallback((key: OwnerFieldKey, value: string) => {
    setOwnerValues((prev) => (prev ? { ...prev, [key]: value } : prev));
    if (key === "name") resetSameContentConfirm();
  }, [resetSameContentConfirm]);

  /**
   * 人が直したあとの値で、重複の見立てをやり直す。
   *
   * ⚠**住所の重複は登録APIが意図的にブロックしない**(人が判断すべきなので)＝
   *   画面の警告が唯一の防御線。読み取り直後の判定のままにすると、直した結果が
   *   既存と一致しても警告が出ない(@codex PR#414 6巡目 ②③)。
   * ⚠所有者も同じ。読み取りが崩れた氏名を正しい氏名に直した瞬間こそ候補が要る。
   */
  const recheckDuplicates = useCallback(async (override?: { address?: string }): Promise<PasteRecheckResponse | null> => {
    if (!propertyValues) return null;
    // 画面の値より新しい住所(ボタンで入れた直後など)があれば、それで見直す。
    const address = override?.address ?? propertyValues.address;
    try {
      const res = await fetch("/api/import/paste/recheck", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address,
          lotNumber: propertyValues.lotNumber,
          externalLinkKey,
          // ⚠**link(既存の所有者に紐付ける)のときも氏名で引く**
          //   (@codex PR#414 8巡目 ①)。空で送ると候補ゼロが返り、画面から
          //   選択肢が消えるのに linkedOwnerId だけ残る＝**画面に何も出ていない
          //   相手に紐付いたまま登録が通る**。候補を見つけたときと同じ値
          //   (人が直した氏名・現住所)で引き直し、選択が見えたままになるようにする。
          ownerName: ownerMode === "none" ? "" : (ownerValues?.name ?? ""),
          ownerCurrentAddress:
            ownerMode === "none" ? "" : (ownerValues?.currentAddress ?? ""),
          // 「同じ内容の物件」の確認に使う(査定ナンバーの無い依頼だけ)。
          buildingName: propertyValues.buildingName,
          roomNo: propertyValues.roomNo,
          // 種別に合わない建物名・部屋番号は保存されない=サーバーが落としてから比べる。
          propertyType: propertyValues.propertyType,
        }),
      });
      if (!res.ok) throw new Error(await readApiErrorMessage(res));
      const data = (await res.json()) as PasteRecheckResponse;
      setDuplicates(data.duplicates);
      setSimilar(data.similar);
      applySameContent(data.sameContent ?? []);
      setOwnerCandidates(data.ownerCandidates);
      setOwnerCandidatesTruncated(data.ownerCandidatesTruncated);

      // ⚠**見えない紐付けを残さない**。選んでいた相手が候補から消えたら、
      //   選択そのものを外して理由を出す(登録は下のガードで止まる)。
      if (
        linkedOwner !== null &&
        !data.ownerCandidates.some((c) => c.id === linkedOwner.id)
      ) {
        setLinkedOwner(null);
        setRecheckError(
          "選んでいた所有者が候補から外れました。所有者の扱いを選び直してください。",
        );
        return data;
      }

      // ⚠**登録時まで黙っていない**(15巡目 ②)。選んだ瞬間の証拠と最新の種類を
      //   比べ、弱くなっていたらその場で伝える(応答がいつ届いても基準は変わらない)。
      if (linkedOwner !== null) {
        const nowCandidate = data.ownerCandidates.find((c) => c.id === linkedOwner.id);
        if (
          nowCandidate &&
          hasMatchKindWeakened(linkedOwner.matchKindAtSelection, nowCandidate.matchKind)
        ) {
          setRecheckError(
            "選択した所有者との住所の一致が、入力の変更により無くなりました。ご確認ください。",
          );
          return data;
        }
      }

      setRecheckError(null);
      return data;
    } catch (e) {
      // ⚠黙って古い判定のままにしない。効いていないことを画面で伝える。
      setRecheckError(
        `重複の確認ができませんでした（${
          e instanceof Error ? e.message : "通信に失敗しました"
        }）。表示中の重複警告は直す前の内容にもとづくものです。`,
      );
      return null;
    }
  }, [propertyValues, ownerValues, ownerMode, applySameContent, externalLinkKey, linkedOwner]);

  /**
   * 伏せた「住所」を物件の住所に入れる(2026-12-09 発注者)。入れた住所で重複の見直しをやり直す
   * (査定ナンバーの無い依頼の「同じ内容の物件」の確認も)。⚠画面の値はまだ前の住所なので、入れた住所を直接渡す。
   */
  const applyWithheldAddress = useCallback((value: string) => {
    handlePropertyFieldChange("address", value);
    void recheckDuplicates({ address: value });
  }, [handlePropertyFieldChange, recheckDuplicates]);

  const handleRegister = useCallback(async () => {
    if (!draft || !propertyValues || !ownerValues) return;
    if (reselectReason || pendingBlocked) return;
    if (propertyValues.address.trim() === "") {
      setRegisterError("住所を入力してください");
      return;
    }
    // ⚠「新しい所有者として登録する」のまま氏名が空なら送らない。以前はここで
    //   無言に owner: null へ落ち、**所有者なしで登録が成功**していた
    //   (電話・メール・住所も一緒に捨てられる)。利用者の選択を読み替えない。
    if (ownerMode === "new" && ownerValues.name.trim() === "") {
      setRegisterError(
        "所有者の氏名を入力してください。所有者を作らない場合は「所有者なしで登録する」を選んでください。",
      );
      return;
    }
    // ⚠link のまま相手が選ばれていない状態では登録させない
    //   (見えない紐付けを作らない・@codex PR#414 8巡目 ①)。
    if (ownerMode === "link" && !linkedOwnerId) {
      setRegisterError(
        "紐付ける所有者が選ばれていません。候補から選ぶか、「新しい所有者として登録する」「所有者なしで登録する」を選んでください。",
      );
      return;
    }
    setRegistering(true);
    setRegisterError(null);
    try {
      // ⚠登録の直前にもう一度見直す(欄を直した直後にそのまま押される経路がある)。
      //   ⚠**結果を全部見る**(@codex PR#414 7巡目 ②)。blocked だけを見ていた頃は、
      //   直前の編集で似た物件や所有者候補が新しく見つかっても人に見せずに
      //   登録していた＝見直しを足した目的が半分死んでいた。
      const beforeSimilar = similar.map((x) => x.id).sort().join(",");
      // ⚠**id だけでなく一致の種類も比べる**(@codex PR#414 12巡目 ①)。
      //   id の集合だけだと、「住所も一致」で選んだ相手が住所の編集で
      //   `name_only` に落ちても「変化なし」になり、根拠が消えたことを
      //   知らせないまま登録が通る。
      const ownerKey = (c: OwnerCandidateSummary) => `${c.id}:${c.matchKind}`;
      const beforeOwners = ownerCandidates.map(ownerKey).sort().join(",");
      const beforeSame = sameContentKey(sameContent);
      const latest = await recheckDuplicates();
      if (!mountedRef.current) return;

      // ⚠**確認できなかったときに通してはいけない**(確認しないより悪い＝
      //   確認したつもりになる)。やり直せるようにして止める。
      if (latest === null) {
        setRegisterError(
          "重複の確認ができませんでした。通信の状態を確かめて、もう一度お試しください。",
        );
        return;
      }

      if (latest.duplicates.blocked) {
        setRegisterError("この案件は登録済みです");
        return;
      }

      // ⚠再判定の結果、選んでいた相手が候補から消えていたら**紐付けごと外す**。
      //   確認できない相手に紐付けたまま登録させない。
      if (
        ownerMode === "link" &&
        (linkedOwner === null ||
          !latest.ownerCandidates.some((c) => c.id === linkedOwner.id))
      ) {
        setLinkedOwner(null);
        setRegisterError(
          "選んでいた所有者が候補から外れました。所有者の扱いを選び直してください。",
        );
        return;
      }

      // ⚠選んでいた相手が候補には残っていても、**一致の根拠が弱くなった**なら止める。
      //   「住所も一致した相手」のつもりで選んだのに、氏名だけの一致に落ちている。
      // ⚠比較の基準は**選択した瞬間の証拠**。候補リストは、blur の再判定の応答が
      //   クリックの後に届くと書き換わっているため、基準に使えない(15巡目 ②)。
      const afterSelected =
        linkedOwner === null
          ? null
          : (latest.ownerCandidates.find((c) => c.id === linkedOwner.id) ?? null);
      if (
        ownerMode === "link" &&
        linkedOwner !== null &&
        afterSelected !== null &&
        hasMatchKindWeakened(linkedOwner.matchKindAtSelection, afterSelected.matchKind)
      ) {
        setRegisterError(
          "選択した所有者との住所の一致が、入力の変更により無くなりました。ご確認ください。",
        );
        return;
      }

      // 直前の編集で候補が変わったら、**人に見せてから**確定させる。
      // 画面は recheckDuplicates が既に更新済み。もう一度押せば登録できる。
      const afterSimilar = latest.similar.map((x) => x.id).sort().join(",");
      const afterOwners = latest.ownerCandidates.map(ownerKey).sort().join(",");
      const latestSame = latest.sameContent ?? [];
      if (sameContentKey(latestSame) !== beforeSame) {
        setRegisterError(
          "入力の変更により、同じ内容の物件の候補が変わりました。ご確認のうえ、もう一度「この内容で登録」を押してください。",
        );
        return;
      }
      if (afterSimilar !== beforeSimilar || afterOwners !== beforeOwners) {
        setRegisterError(
          "入力の変更により、似ている物件／所有者の候補が変わりました。ご確認のうえ、もう一度「この内容で登録」を押してください。",
        );
        return;
      }
      // 同じ内容の物件があるのに、確かめたチェックが無ければ送らない(ボタンも止めてあるが、ここでも見る)。
      const sameContentShown = latestSame.length > 0 || sameContentUnseen;
      if (sameContentShown && !sameContentConfirmed) {
        setRegisterError(
          "同じ内容の物件がすでにあります。確かめてから、「別の依頼として登録する」にチェックを入れてください。",
        );
        return;
      }
      // ⚠築年は値を無言で捨てず備考へ行として足す(既存の備考は消さない)。
      //   面積(専有・建物・土地)は登録APIへそのまま送り、登録APIが「お客様の記載」として
      //   備考へ回す(2026-10-26)。詳細は paste-import-review.tsx の FIELD_NO_COLUMN_HINT。
      // ⚠人が専用欄に値を入れた項目は、備考から生値の行を**取り除いてから**
      //   畳み込む(@codex PR#414 11巡目 ②)。追記だけだと
      //   `土地面積: 20坪（66.1㎡）` と `土地面積: 66.1` が並ぶ。
      const noteWithoutFilledRaw = stripFilledRawLines(
        note,
        draft.unreadable,
        propertyValues,
      );
      const finalNote = foldNoColumnFieldsIntoNote(noteWithoutFilledRaw, {
        builtYear: propertyValues.builtYear,
      });
      const body = {
        property: {
          address: propertyValues.address,
          lotNumber: propertyValues.lotNumber || null,
          propertyType: propertyValues.propertyType || "unknown",
          buildingName: propertyValues.buildingName || null,
          roomNo: propertyValues.roomNo || null,
          exclusiveArea: propertyValues.exclusiveArea || null,
          landArea: propertyValues.landArea || null,
          layoutType: propertyValues.layoutType || null,
          occupancyStatus: propertyValues.occupancyStatus || null,
          note: finalNote || null,
          // 問い合わせ者(申込者の氏名)。ご所有者様名が別にあると所有者はそちらになるので、
          // 申込者の氏名は物件の「問い合わせ者」に残す(2026-10-24)。
          inquirerName: draft.applicantName?.trim() || null,
        },
        owner:
          ownerMode === "new" && ownerValues.name.trim() !== ""
            ? {
                name: ownerValues.name,
                nameKana: ownerValues.nameKana || null,
                phone: ownerValues.phone || null,
                email: ownerValues.email || null,
                currentAddress: ownerValues.currentAddress || null,
                // コメント・ご要望などの自由記述は所有者の備考へ(2026-10-24 従業員の指摘)。
                // 物件の備考には入れない(見られる人が広い)。書けない人のときはサーバーが残さない。
                importNote: composePasteOwnerNote(draft),
              }
            : null,
        // ⚠人が直した値をそのまま使う。空にしたら外部キー無しとして登録する
        //   (＝住所での重複判定に委ねられる)。
        externalLinkKey: externalLinkKey.trim() || null,
        linkExistingOwnerId: ownerMode === "link" ? linkedOwnerId : null,
        // 確認を出して、チェックを入れてもらったときだけ送る。
        confirmSameContent: sameContentShown && sameContentConfirmed ? true : undefined,
        buildingChoice: propertyValues.propertyType === "apartment_unit" ? buildingChoice : undefined,
        // 読み取った書式(HOME4U・タカウル・イエイなら導入ルートが「一括査定」になる)。
        leadSource: draft.sourceProfile,
      };

      // 返事が来る前に離れたら、戻ったとき「登録されたか確かめて」と出す(二重登録を防ぐ・§5.1)。
      draftSaver.markSubmitting();
      let res: Response;
      if (pdfFile) {
        // 取込元の PDF をそのまま物件の添付として残す。
        const form = new FormData();
        form.append("data", JSON.stringify(body));
        form.append("file", pdfFile);
        res = await fetch("/api/import/paste/commit", { method: "POST", body: form });
      } else {
        res = await fetch("/api/import/paste/commit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      }
      if (!res.ok) {
        const err = await readApiError(res);
        // 登録APIが絞らずに確かめて見つけた(この人には見えない物件・同時に貼られた依頼)。
        // 画面に確認のチェックを出して、確かめてから押し直してもらう。
        if (err.code === "SAME_CONTENT") {
          setSameContentUnseen(true);
          setSameContentConfirmed(false);
        }
        throw httpError(err.message, res.status);
      }
      // ⚠成功なのに物件の番号が無い返事は、登録されたか分からない(印を消さずに止める)。
      //   status を付けない Error=4xx ではない扱いで、下の catch が確認待ちにする。
      const result = (await res.json()) as CommitApiResponse;
      if (typeof result?.propertyId !== "string" || result.propertyId === "") {
        throw new Error("登録の返事を読み取れませんでした。物件一覧で登録されたか確かめてください。");
      }
      stashBuildingLinkNotice(result.propertyId, result.buildingLink);
      draftSaver.close();
      router.push(`/properties/${result.propertyId}`);
    } catch (e) {
      // ⚠markSubmitting の前(見直しの段階)で止まったときは印が無いので何も起きない。
      if (isDefiniteSubmitFailure(e)) draftSaver.unmarkSubmitting();
      else setPendingBlocked(true);
      setRegisterError(e instanceof Error ? e.message : "登録に失敗しました");
    } finally {
      setRegistering(false);
    }
  }, [
    draft, propertyValues, ownerValues, note, ownerMode, linkedOwnerId, pdfFile, router,
    externalLinkKey, recheckDuplicates, similar, ownerCandidates, linkedOwner, buildingChoice,
    reselectReason, pendingBlocked, draftSaver, sameContent, sameContentUnseen, sameContentConfirmed,
  ]);

  const handleDiscardDraft = () => {
    draftSaver.discard();
    setRawText("");
    setPdfFile(null);
    setReselectName(null);
    setDraft(null);
    setDuplicates(null);
    setSimilar([]);
    setOwnerCandidates([]);
    setOwnerCandidatesTruncated(false);
    setExtractedText(null);
    setPropertyValues(null);
    setOwnerValues(null);
    setNote("");
    setExternalLinkKey("");
    setOwnerMode("none");
    setLinkedOwner(null);
    setRecheckError(null);
    setRegisterError(null);
    setBuildingChoice(AUTO_CHOICE);
    setRestoredDismissed(true);
  };

  return (
    // ⚠**画面の最上位**に PII 保護の印を付ける(@codex PR#414 3巡目)。
    //   ScreenProtectionGuard はこの印が付いた要素の**内側でしか**コピー・
    //   右クリック・印刷を抑止・監査しない。この画面は貼った原文(資料まるごと)と
    //   所有者の氏名・住所・電話・メールが同じ画面に並ぶ＝この機能でいちばん
    //   個人情報が濃い画面なので、貼り付け欄・原文の表示・確認画面のフォームが
    //   **すべて内側に入る**この位置に付ける(一部だけ内側だと外は無防備)。
    //   兄弟の取込画面3つ(import / import/registry-dm / import/jobs/[jobId])と同じ形。
    <div data-pii-protected data-pii-surface="import" className="space-y-6">
      <ImportSwitcher />
      <PageHeader
        title="貼り付けて物件化"
        description="反響メール・査定依頼フォームの内容をコピーして貼り付ける（または PDF をアップロードする）と、住所や所有者を読み取って下書きを作ります。内容を確認してから登録してください。"
      />
      {pendingBlocked ? (
        <DraftPendingNotice
          onConfirm={() => {
            draftSaver.unmarkSubmitting();
            setPendingBlocked(false);
          }}
        />
      ) : (
        // ⚠登録中は出さない(「最初からやり直す」で送信中の印を消させない)。読み取り中も出さない(届いた結果が控えを作り直す)。
        // 新しい PDF を持ってきたときは控えを使っていないので「前回の続き」は出さない。
        restored && !handed && !restoredDismissed && !registering && !reading && <DraftRestoredNotice savedAt={restored.savedAt} onDiscard={handleDiscardDraft} />
      )}
      {draftSaver.tooLarge && <DraftTooLargeNotice kind="input" />}

      {!draft && (
        <p className="text-sm">
          <Link href="/import/paste/excel" className="text-indigo-600 hover:underline dark:text-indigo-400">
            査定サイトの顧客管理表（Excel）からまとめて取り込む →
          </Link>
        </p>
      )}

      {!draft && (
        <section className="space-y-4 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-700 dark:bg-gray-800">
          <div>
            <label htmlFor="paste-raw-text" className="mb-1 block text-sm font-medium text-gray-800 dark:text-gray-200">
              貼り付け
            </label>
            <textarea
              id="paste-raw-text"
              rows={12}
              className="w-full rounded-md border border-gray-300 bg-white p-3 text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-gray-100"
              placeholder="反響メールや査定依頼フォームの内容をここに貼り付けてください"
              value={rawText}
              onChange={(e) => {
                setRawText(e.target.value);
                if (e.target.value) setPdfFile(null);
              }}
              disabled={reading}
            />
          </div>

          <div className="flex items-center gap-3 text-sm text-gray-500 dark:text-gray-400">
            <span className="h-px flex-1 bg-gray-200 dark:bg-gray-700" />
            または
            <span className="h-px flex-1 bg-gray-200 dark:bg-gray-700" />
          </div>

          <div>
            <h2 className="mb-1 block text-sm font-medium text-gray-800 dark:text-gray-200">
              PDFから読み取る
            </h2>
            {/* ファイルを入れる枠は「ファイルを入れる」1つにまとめた(2026-10-28 発注者決定)。 */}
            <HandedFileSlot
              fileLabel={pdfFile?.name ?? null}
              disabled={reading}
              onClear={() => setPdfFile(null)}
            />
          </div>

          {readError && (
            <div role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
              {readError}
            </div>
          )}

          <div>
            <Button onClick={handleRead} disabled={reading || (!rawText.trim() && !pdfFile)}>
              {reading ? "読み取っています…" : "読み取る"}
            </Button>
          </div>
        </section>
      )}

      {draft && propertyValues && ownerValues && (
        <>
          <div>
            <Button
              variant="secondary"
              size="sm"
              // 登録処理中は貼り直しもさせない(進行中の登録の足元を崩さない)。
              disabled={registering}
              onClick={() => {
                setDraft(null);
                setDuplicates(null);
                setSimilar([]);
                setOwnerCandidates([]);
                setOwnerCandidatesTruncated(false);
                setExtractedText(null);
                setExternalLinkKey("");
                setLinkedOwner(null);
                setRecheckError(null);
                setPropertyValues(null);
                setOwnerValues(null);
                setRegisterError(null);
                setBuildingChoice(AUTO_CHOICE);
                setReselectName(null);
              }}
            >
              ← 貼り直す
            </Button>
          </div>

          {reselectName && (
            <div className="space-y-2">
              <DraftReselectFileNotice expectedName={reselectName} chosenName={pdfFile?.name ?? null} />
              <FileDropZone
                accept="application/pdf,.pdf"
                disabled={registering}
                icon={FileText}
                title="PDFファイルをここにドラッグ＆ドロップ"
                fileName={pdfFile?.name ?? null}
                // ⚠読み取りはし直さない(結果はそのまま・設計書 §4.3)。
                onFiles={(files) => setPdfFile(files[0])}
                onNoneAccepted={() => setPdfFile(null)}
              />
            </div>
          )}

          <PasteImportReview
            draft={draft}
            rawText={extractedText ?? rawText}
            propertyValues={propertyValues}
            onPropertyFieldChange={handlePropertyFieldChange}
            ownerValues={ownerValues}
            onOwnerFieldChange={handleOwnerFieldChange}
            note={note}
            onNoteChange={setNote}
            externalLinkKey={externalLinkKey}
            onExternalLinkKeyChange={(v) => {
              setExternalLinkKey(v);
              resetSameContentConfirm();
            }}
            onDuplicateInputBlur={() => { void recheckDuplicates(); }}
            onUseWithheldAsAddress={applyWithheldAddress}
            recheckError={recheckError}
            duplicates={duplicates ?? undefined}
            similar={similar}
            sameContent={sameContent}
            sameContentUnseen={sameContentUnseen}
            sameContentConfirmed={sameContentConfirmed}
            onSameContentConfirmedChange={setSameContentConfirmed}
            ownerCandidates={ownerCandidates}
            ownerCandidatesTruncated={ownerCandidatesTruncated}
            ownerMode={ownerMode}
            onOwnerModeChange={(m) => {
              setOwnerMode(m);
              resetSameContentConfirm();
            }}
            linkedOwnerId={linkedOwnerId}
            onLinkedOwnerChange={(id, matchKindAtSelection) => {
              setLinkedOwner({ id, matchKindAtSelection });
              resetSameContentConfirm();
            }}
            onRegister={handleRegister}
            registering={registering}
            registerError={registerError}
            registerBlockedReason={pendingBlocked ? "前回の登録が済んだか確かめてください" : reselectReason}
            readOnly={pendingBlocked}
            buildingChoice={buildingChoice}
            onBuildingChoiceChange={setBuildingChoice}
          />
        </>
      )}
    </div>
  );
}

/**
 * 控えはブラウザで描き直した後だけ読む(F5 でサーバー描画と食い違わないように)。
 * クライアント遷移では最初から "client" なので作り直しは起きない。
 */
export default function PasteImportPage() {
  const clientReady = useClientReady();
  return <PasteImportScreen key={clientReady ? "client" : "server"} draftEnabled={clientReady} />;
}
