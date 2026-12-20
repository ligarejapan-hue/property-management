"use client";

/**
 * 画面の動きの改善 P2(M10・M12)。仕組みは src/lib/ui/saved-flash.ts。
 *
 * - useEditedFields: その場で直す画面(取引の詳細のタブ)。
 *   - M12「未保存」: 各タブが自分の「保存していない変更があるか」を外枠の `data-pm-dirty` で出し、それを読むだけ
 *     (画面の欄を外から比べると、行を消す・欄を隠す・やめる などで食い違う=@codex P2 3巡)。
 *   - M10 色付け: まとまり(`data-pm-save-scope`)の欄を初めて触ったときの値を覚え、保存が通ったら直した欄の番目を
 *     覚えておき、読み直して作り直したあと、欄の数が同じときだけ同じ番目を光らせる(違う欄は光らせない)。
 * - useDisplayFlash: 窓で直して、表示だけの欄(`data-pm-watch`)に出す画面(物件の基本情報・所有者の詳細)。
 *   保存の直前の表示を覚え、読み直したあとに変わった欄だけを光らせる。
 *
 * ⚠画面を離れるのは止めない(M12 は印だけ・2026-10-13 の設計のまま)。欄の中身は比べるだけで書き出さない。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { changedIndexes, dirtyScopeNames, editedIndexes, fieldValue, flashFieldsAt, watchedFields } from "@/lib/ui/saved-flash";

export const SAVE_SCOPE_ATTR = "data-pm-save-scope";
export const DIRTY_ATTR = "data-pm-dirty";

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export interface EditedFields {
  /** 画面のいちばん外の包みの ref に渡す(まとまりはこの中から探す)。読み込みのあとに出る包みでもよい。 */
  rootRef: (el: HTMLDivElement | null) => void;
  /** 保存していない変更があるまとまり(名前の並び)。 */
  dirtyScopes: readonly string[];
  /** そのまとまりの保存が通ったとき、読み直しの前に呼ぶ。 */
  markSaved: (scope: string) => void;
}

/**
 * @param reloadKey 読み直した内容(変わったら、保存した欄を光らせる)。
 */
export function useEditedFields(reloadKey: unknown): EditedFields {
  const rootEl = useRef<HTMLDivElement | null>(null);
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const rootRef = useCallback((el: HTMLDivElement | null) => {
    rootEl.current = el;
    setRoot(el);
  }, []);
  // 最初に触ったときの値(欄ごと・色付けだけに使う)。作り直されて画面から外れた欄は捨てる。
  const initial = useRef(new Map<HTMLElement, string>());
  // 保存が通ったまとまりの「直した欄の番目と、その時の欄の数」。読み直したら光らせる。
  const pending = useRef<{ scope: string; indexes: number[]; count: number }[]>([]);
  const [dirtyScopes, setDirtyScopes] = useState<readonly string[]>([]);

  useEffect(() => {
    if (!root) return;
    // 触り始め(押す・欄に入る・キーを押す)の前の値を、そのまとまりの欄すべてについて覚える
    // (まだ覚えていない欄だけ)。ボタンで欄を書き換える操作(業者を選ぶなど)も拾える。
    const remember = (e: Event) => {
      if (!(e.target instanceof Element)) return;
      const scope = e.target.closest<HTMLElement>(`[${SAVE_SCOPE_ATTR}]`);
      if (!scope) return;
      for (const [el] of initial.current) if (!el.isConnected) initial.current.delete(el);
      for (const el of watchedFields(scope)) {
        if (!initial.current.has(el)) initial.current.set(el, fieldValue(el));
      }
    };
    // 「未保存」は各タブの印(data-pm-dirty)を読む。印が付いた・外れた・タブが作り直されたら読み直す。
    const readDirty = () => {
      const marked = Array.from(root.querySelectorAll(`[${DIRTY_ATTR}]`)).map(
        (el) => el.closest(`[${SAVE_SCOPE_ATTR}]`)?.getAttribute(SAVE_SCOPE_ATTR) ?? null,
      );
      const next = dirtyScopeNames(marked);
      setDirtyScopes((prev) => (sameList(prev, next) ? prev : next));
    };
    const observer = new MutationObserver(readDirty);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: [DIRTY_ATTR] });
    const frame = requestAnimationFrame(readDirty);
    root.addEventListener("pointerdown", remember, true);
    root.addEventListener("focusin", remember, true);
    root.addEventListener("keydown", remember, true);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      root.removeEventListener("pointerdown", remember, true);
      root.removeEventListener("focusin", remember, true);
      root.removeEventListener("keydown", remember, true);
    };
  }, [root]);

  const markSaved = useCallback((scope: string) => {
    const scopeEl = rootEl.current?.querySelector<HTMLElement>(`[${SAVE_SCOPE_ATTR}="${scope}"]`);
    if (!scopeEl) return;
    const fields = watchedFields(scopeEl);
    const indexes = editedIndexes(fields, (el) => initial.current.get(el), fieldValue);
    // 保存できた=覚えた値を捨てる(次に触ったときに覚え直す)。
    for (const el of fields) initial.current.delete(el);
    pending.current.push({ scope, indexes, count: fields.length });
  }, []);

  // 読み直して描き直したら、保存した欄を光らせる。
  useLayoutEffect(() => {
    const top = rootEl.current;
    const list = pending.current;
    pending.current = [];
    if (!top) return;
    for (const p of list) {
      const scopeEl = top.querySelector<HTMLElement>(`[${SAVE_SCOPE_ATTR}="${p.scope}"]`);
      if (scopeEl) flashFieldsAt(scopeEl, p.indexes, p.count);
    }
  }, [reloadKey]);

  return { rootRef, dirtyScopes, markSaved };
}

export interface DisplayFlash {
  /** 表示の欄を包む要素に付ける。 */
  ref: RefObject<HTMLDivElement | null>;
  /** 保存が通ったとき、読み直しの前に呼ぶ(今の表示を覚える)。 */
  expect: () => void;
}

/**
 * @param readyKey 読み直しが終わって描いた内容。読み込み中は null を渡す(そのあいだは比べない)。
 */
export function useDisplayFlash(readyKey: unknown): DisplayFlash {
  const ref = useRef<HTMLDivElement>(null);
  const pending = useRef<string[] | null>(null);
  const expect = useCallback(() => {
    const el = ref.current;
    pending.current = el ? watchedFields(el).map(fieldValue) : null;
  }, []);
  useLayoutEffect(() => {
    if (readyKey === null || readyKey === undefined) return;
    const before = pending.current;
    pending.current = null;
    const el = ref.current;
    if (!before || !el) return;
    const after = watchedFields(el).map(fieldValue);
    flashFieldsAt(el, changedIndexes(before, after), before.length);
  }, [readyKey]);
  return { ref, expect };
}
