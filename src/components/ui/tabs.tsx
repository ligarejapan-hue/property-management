/**
 * タブ行 (UI一貫性 第3弾 ⑪・発注者承認 2026-08-23)。
 *
 * 背景: border-b-2 のタブ行が複数画面で各自実装(active 色は同系だが
 * aria が無く、hover・dark の書き方が微妙に違う)。以後のタブはこれを使う。
 * 規約: active = border-indigo-600 text-indigo-700(dark:indigo-400) /
 * 非active = border-transparent text-gray-500 / role=tab + aria-selected。
 *
 * ⚠URL リンク型のタブ(遷移でページが変わる)は対象外。これは同一ページ内の
 *   表示切替(onChange で state を替える)用。
 */
"use client";

import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabItem<K extends string = string> {
  key: K;
  label: ReactNode;
}

export interface TabsProps<K extends string = string> {
  tabs: readonly TabItem<K>[];
  active: K;
  onChange: (key: K) => void;
  /**
   * タブとパネルを紐付ける id の元(@codex #406 R3 P2)。ボタンは
   * {idBase}-tab-{key} を名乗り、aria-controls は**全タブ共通**の
   * {idBase}-panel(切り替わる中身のコンテナ)を指す。中身側には
   * tabPanelProps(idBase, activeKey) を貼ること。
   */
  idBase: string;
  className?: string;
  /**
   * 折り返さずに横へ流す(はみ出したら横に送れる)。タブが多い画面用
   * (物件の詳細の11タブ・画面の動きの改善 P1b M16)。既定は折り返す。
   */
  scroll?: boolean;
}

/**
 * タブが制御する**パネル側**に貼る属性(role/id/aria-labelledby)。
 * 貼らないと支援技術は「どのタブがどの領域を切り替えるのか」を辿れない。
 * 使い方: <div {...tabPanelProps("owner-quality", tab)} className="...">
 */
export function tabPanelProps<K extends string>(idBase: string, activeKey: K) {
  return {
    role: "tabpanel" as const,
    // ⚠パネルの id はタブに依らず固定(@codex #406 R4 P2)。active でしか描画しない
    //   呼び出し側で id をタブごとに変えると、非 active タブの aria-controls が
    //   **存在しない id** を指す(宙ぶらりんの参照)。全タブが同じパネルを制御し、
    //   「今どのタブの中身か」は aria-labelledby 側で示す。
    id: `${idBase}-panel`,
    "aria-labelledby": `${idBase}-tab-${activeKey}`,
  };
}

export function Tabs<K extends string = string>({
  tabs,
  active,
  onChange,
  idBase,
  className,
  scroll = false,
}: TabsProps<K>) {
  const listRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLSpanElement>(null);
  // すべる下線(2026-10-19 UIの統一)。⚠setState しない=位置は DOM の style に直接書く。
  //   初回は位置を置いてから ready を立てる(読み込み直後に左端からすべって来ない)。
  //   ready になるまでは各タブの border-b-2 が下線を出す(SSR・JS 無効でも下線が見える)。
  //   折り返し(flex-wrap)で2段になっても、選択中タブの下に付く(offsetTop を使う)。
  useLayoutEffect(() => {
    const list = listRef.current;
    const bar = barRef.current;
    if (!list || !bar) return;
    const place = () => {
      const el = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      if (!el) {
        bar.style.opacity = "0";
        return;
      }
      bar.style.translate = `${el.offsetLeft}px ${el.offsetTop + el.offsetHeight - 2}px`;
      bar.style.width = `${el.offsetWidth}px`;
      bar.style.opacity = "1";
      if (list.dataset.slider !== "ready") {
        bar.getBoundingClientRect(); // 位置を確定させてから transition を効かせる
        list.dataset.slider = "ready";
      }
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(list);
    // タブ1つずつも見る(書体の読み込み後に、列の大きさは同じままタブの幅だけ変わる・@codex #531 P2)。
    list.querySelectorAll<HTMLElement>('[role="tab"]').forEach((t) => ro.observe(t));
    return () => ro.disconnect();
  }, [active, tabs]);
  // ⚠role="tab" を名乗る以上、ARIA の tab パターンどおりに動かす(@codex #406 R1 P2):
  //   roving tabIndex(Tab キーではタブ群を1つとして通過)+矢印キーで移動と選択。
  //   看板だけ掲げて矢印が効かないと、支援技術の利用者には「壊れたタブ」になる。
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.findIndex((t) => t.key === active);
    let next = -1;
    if (idx < 0) {
      // 選択中のタブがこの段に無い(1つのパネルを2段のタブで切り替える画面・@codex #790 P2)。
      //   -1 から数えると左で末尾の1つ前へ飛ぶので、右/Home=先頭・左/End=末尾にする。
      if (e.key === "ArrowRight" || e.key === "Home") next = 0;
      else if (e.key === "ArrowLeft" || e.key === "End") next = tabs.length - 1;
    } else if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return; // 認識しないキーはブラウザへ
    // ⚠認識したキーは**端でも** preventDefault(@codex #406 R8 P2)。先頭で Home /
    //   末尾で End を素通しすると、フォーカスはタブ列のままページがスクロールする。
    e.preventDefault();
    if (next === idx) return;
    onChange(tabs[next].key);
    const btns = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    btns?.[next]?.focus();
  };
  // Tab キーで入る1か所(roving tabIndex)。選択中のタブがこの段に無いときは先頭のタブにする
  //   (無いと段ごと tabIndex=-1 になり、キーボードだけでは入れない・@codex #790 P2)。
  const tabStop = tabs.some((t) => t.key === active) ? active : tabs[0]?.key;
  return (
    <div
      ref={listRef}
      role="tablist"
      onKeyDown={handleKeyDown}
      className={`group/tabs relative flex ${scroll ? "overflow-x-auto" : "flex-wrap"} border-b border-gray-200 dark:border-gray-800${className ? ` ${className}` : ""}`}
    >
      {tabs.map((t) => (
        <button
          key={t.key}
          id={`${idBase}-tab-${t.key}`}
          type="button"
          role="tab"
          aria-selected={active === t.key}
          aria-controls={`${idBase}-panel`}
          tabIndex={tabStop === t.key ? 0 : -1}
          onClick={() => onChange(t.key)}
          className={`${scroll ? "shrink-0 whitespace-nowrap " : ""}border-b-2 px-4 py-2 text-sm font-medium transition-colors group-data-[slider=ready]/tabs:border-transparent dark:group-data-[slider=ready]/tabs:border-transparent ${
            active === t.key
              ? "border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-400"
              : "border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          }`}
        >
          {t.label}
        </button>
      ))}
      <span
        ref={barRef}
        data-tab-indicator
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 h-0.5 bg-indigo-600 opacity-0 duration-(--pm-dur-tab) ease-out-soft group-data-[slider=ready]/tabs:transition-[translate,width] motion-reduce:transition-none dark:bg-indigo-400"
      />
    </div>
  );
}
