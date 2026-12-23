"use client";
/**
 * 画面の動きの改善 P7(M37): 長い文章の欄を、打っている途中で自動で控える(決まりは src/lib/drafts/screens/long-text.ts)。
 *
 * - 鍵(key)か最初の文(base)が変わったら、その鍵の控えを読み直す(依頼文のひな形・宛先を変えたときなど)。
 *   鍵が null の間は控えを使わない(サーバー描画の最中・読み込み前)。
 * - 書くのは今の控えの書き手(約1秒間引き・離れるときは即時)。最初の文のまま・空白だけなら控えを消す。
 * - 送る前に beforeSend(控えを捨てる=返事の前に画面を離れても、戻ったとき同じ文をもう一度送らせない)。
 *   送れなかったら afterFailed(欄の文を控え直す)。送れたら欄を空にする(控えも消える)か afterSent。
 */
import { useCallback, useMemo, useState } from "react";
import { readDraft } from "@/lib/drafts/draft-store";
import { parseLongTextDraft, restorableText, type LongTextDraft } from "@/lib/drafts/screens/long-text";
import { useDraftAutosave } from "./use-draft";

interface State {
  key: string | null;
  base: string;
  text: string;
  /** 控えから戻した時刻(戻していなければ null)。 */
  restoredAt: number | null;
}

function initState(key: string | null, base: string): State {
  const stored = key ? readDraft(key, parseLongTextDraft) : null;
  const text = restorableText(stored?.data, base);
  return { key, base, text: text ?? base, restoredAt: text !== null && stored ? stored.savedAt : null };
}

export function useLongTextDraft(key: string | null, base: string) {
  const [state, setState] = useState(() => initState(key, base));
  let current = state;
  if (state.key !== key || state.base !== base) {
    current = initState(key, base);
    setState(current);
  }

  const isEmpty = useCallback((d: LongTextDraft) => d.text === current.base || d.text.trim() === "", [current.base]);
  const data = useMemo<LongTextDraft>(() => ({ rev: 1, text: current.text }), [current.text]);
  const draft = useDraftAutosave(key, data, isEmpty, null);

  const setText = useCallback((text: string) => setState((s) => ({ ...s, text })), []);

  return {
    text: current.text,
    setText,
    restoredAt: current.restoredAt,
    tooLarge: draft.tooLarge,
    /** 「最初からやり直す」: 控えを捨てて最初の文に戻す。 */
    discardRestored: () => {
      draft.discard();
      setState((s) => ({ ...s, text: s.base, restoredAt: null }));
    },
    /** 戻したお知らせだけを閉じる(送れたあとなど)。 */
    hideRestored: () => setState((s) => ({ ...s, restoredAt: null })),
    beforeSend: () => draft.discard(),
    /** 送れなかった: 欄に残っている文をすぐ控え直す(打ち直さずに離れても消えないように)。 */
    afterFailed: () => draft.writeNow(data),
    /** 送れた: 以後この書き手は書かない(閉じる・作り直す画面で、送った文を控えに書き戻さない)。 */
    afterSent: () => draft.close(),
  };
}
