"use client";

/**
 * 画面の動きの改善 P2(M10・M12)。仕組みは src/lib/ui/saved-flash.ts。
 *
 * - useEditedFields: その場で直す画面(取引の詳細のタブ)。まとまり(`data-pm-save-scope`)ごとに、
 *   最初に触ったときの値を覚え、今の値と違う欄があれば「未保存」とする。保存できたら、直した欄の番目を
 *   覚えておき、読み直して作り直したあとに同じ番目を光らせる。
 * - useDisplayFlash: 窓で直して、表示だけの欄(`data-pm-watch`)に出す画面(物件の基本情報・所有者の詳細)。
 *   保存の直前の表示を覚え、読み直したあとに変わった欄だけを光らせる。
 *
 * ⚠画面を離れるのは止めない(M12 は印だけ・2026-10-13 の設計のまま)。欄の中身は比べるだけで書き出さない。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  changedIndexes,
  editedIndexes,
  fieldValue,
  flashFieldsAt,
  isWatchedField,
  scopeIsDirty,
  watchedFields,
} from "@/lib/ui/saved-flash";

export const SAVE_SCOPE_ATTR = "data-pm-save-scope";

function scopeElementOf(el: Element): HTMLElement | null {
  return el.closest<HTMLElement>(`[${SAVE_SCOPE_ATTR}]`);
}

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
  // 最初に触ったときの値(欄ごと)。作り直されて画面から外れた欄は数えない。
  const initial = useRef(new Map<HTMLElement, string>());
  // 覚えた欄が入っていたまとまり(外れたあとも分かるように)。
  const scopeOfField = useRef(new Map<HTMLElement, HTMLElement>());
  // 直したまま画面から外れた欄があるまとまり(払い方を変えて振込先の欄が隠れた など)。
  //   戻ってきた欄は別の要素なので比べられない=保存するまで「未保存」のままにする(@codex P2)。
  const editedThenHidden = useRef(new Set<HTMLElement>());
  // 初めて触ったときの欄の数(まとまりの包みごと)。減ったら=保存してある行を消した=未保存。
  const baseCount = useRef(new Map<HTMLElement, number>());
  // 保存が通ったまとまりの「直した欄の番目と、その時の欄の数」。読み直したら光らせる。
  const pending = useRef<{ scope: string; indexes: number[]; count: number }[]>([]);
  const [dirtyScopes, setDirtyScopes] = useState<readonly string[]>([]);

  const recompute = useCallback(() => {
    const edited = new Set<HTMLElement>();
    for (const [el, value] of initial.current) {
      if (!el.isConnected) {
        initial.current.delete(el);
        // 外れた欄は、外れた位置のまとまりが分からない=覚えたときのまとまりで見る。
        const owner = scopeOfField.current.get(el);
        scopeOfField.current.delete(el);
        if (owner?.isConnected && fieldValue(el) !== value) editedThenHidden.current.add(owner);
        continue;
      }
      if (fieldValue(el) === value) continue;
      const scopeEl = scopeElementOf(el);
      if (scopeEl) edited.add(scopeEl);
    }
    const dirty = new Set<string>();
    for (const scopeEl of editedThenHidden.current) {
      if (scopeEl.isConnected) edited.add(scopeEl);
      else editedThenHidden.current.delete(scopeEl);
    }
    const scopes = new Set<HTMLElement>([...edited, ...baseCount.current.keys()]);
    for (const scopeEl of scopes) {
      if (!scopeEl.isConnected) {
        baseCount.current.delete(scopeEl);
        continue;
      }
      const isDirty = scopeIsDirty({
        editedField: edited.has(scopeEl),
        baseCount: baseCount.current.get(scopeEl),
        nowCount: watchedFields(scopeEl).length,
      });
      const name = scopeEl.getAttribute(SAVE_SCOPE_ATTR);
      if (isDirty && name) dirty.add(name);
    }
    const next = [...dirty].sort();
    setDirtyScopes((prev) => (sameList(prev, next) ? prev : next));
  }, []);

  useEffect(() => {
    if (!root) return;
    // 触り始め(押す・欄に入る・キーを押す)の前の値を、そのまとまりの欄すべてについて覚える
    // (まだ覚えていない欄だけ)。ボタンで欄を書き換える操作(業者を選ぶなど)も拾える。
    const remember = (e: Event) => {
      if (!(e.target instanceof Element)) return;
      const scope = scopeElementOf(e.target);
      if (!scope) return;
      const fields = watchedFields(scope);
      if (!baseCount.current.has(scope)) baseCount.current.set(scope, fields.length);
      for (const el of fields) {
        if (initial.current.has(el)) continue;
        initial.current.set(el, fieldValue(el));
        scopeOfField.current.set(el, scope);
      }
    };
    const onEdit = (e: Event) => {
      if (isWatchedField(e.target)) recompute();
    };
    // ボタンで書き換えたときは、画面が描き直されてから比べる。
    const onClick = () => requestAnimationFrame(recompute);
    root.addEventListener("pointerdown", remember, true);
    root.addEventListener("focusin", remember, true);
    root.addEventListener("keydown", remember, true);
    root.addEventListener("input", onEdit);
    root.addEventListener("change", onEdit);
    root.addEventListener("click", onClick);
    return () => {
      root.removeEventListener("pointerdown", remember, true);
      root.removeEventListener("focusin", remember, true);
      root.removeEventListener("keydown", remember, true);
      root.removeEventListener("input", onEdit);
      root.removeEventListener("change", onEdit);
      root.removeEventListener("click", onClick);
    };
  }, [root, recompute]);

  const markSaved = useCallback(
    (scope: string) => {
      const scopeEl = rootEl.current?.querySelector<HTMLElement>(`[${SAVE_SCOPE_ATTR}="${scope}"]`);
      if (!scopeEl) return;
      const fields = watchedFields(scopeEl);
      const indexes = editedIndexes(fields, (el) => initial.current.get(el), fieldValue);
      // 保存できた=覚えた値・欄の数を捨てる(次に触ったときに覚え直す)。
      for (const el of fields) {
        initial.current.delete(el);
        scopeOfField.current.delete(el);
      }
      baseCount.current.delete(scopeEl);
      editedThenHidden.current.delete(scopeEl);
      pending.current.push({ scope, indexes, count: fields.length });
      recompute();
    },
    [recompute],
  );

  // 読み直して描き直したら、保存した欄を光らせる。作り直された欄は覚えた値から外す。
  useLayoutEffect(() => {
    const top = rootEl.current;
    const list = pending.current;
    pending.current = [];
    if (top) {
      for (const p of list) {
        const scopeEl = top.querySelector<HTMLElement>(`[${SAVE_SCOPE_ATTR}="${p.scope}"]`);
        if (scopeEl) flashFieldsAt(scopeEl, p.indexes, p.count);
      }
    }
    // ⚠effect の中で直接 state を変えない(描き直しの次の枠で比べ直す)。
    const frame = requestAnimationFrame(recompute);
    return () => cancelAnimationFrame(frame);
  }, [reloadKey, recompute]);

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
