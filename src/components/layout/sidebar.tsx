"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronRight, Menu, X, FileText, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { CollapsePanel } from "@/components/ui/collapse-panel";
import { useRememberedOpen } from "@/hooks/use-remembered-open";
import { applySidebarMini, readSidebarMini, subscribeSidebarMini } from "@/lib/ui/sidebar-mini";
import { visibleSidebar, isNavItemActive, type NavGroup, type NavLeaf } from "./sidebar-model";
import { useNavHash } from "./use-nav-hash";
import { NavCountBadge } from "./nav-count-badge";
import { API_TOKEN_SETTINGS_HREF, DISPLAY_SETTINGS_HREF } from "./user-menu";

interface SidebarProps {
  userRole: string;
  currentPath: string;
  /** URL の ? 以降(タブへ飛ぶ項目の現在地に使う・@codex #784 P2)。 */
  currentSearch?: string;
}

const noMini = () => false;

/**
 * 画面の動きの改善 P1b(M51): 左のメニューを細くたたんだか(広い画面だけ)。
 * 見た目は globals.css の sidebar-mini(html の data-sidebar)が受け持つ=読み込み直後からたたんだ形で出る。
 * ここで読む値は、マウスを乗せたときの名前・ボタンの名前・開閉の決まりに使う。
 */
function useSidebarMini(): boolean {
  return useSyncExternalStore(subscribeSidebarMini, readSidebarMini, noMini);
}

/** たたんだときは文字を読み上げにだけ残す(アイコンの名前になる)。 */
const LABEL = "sidebar-mini:sr-only";

interface GroupProps {
  g: NavGroup;
  mini: boolean;
  isActive: (href: string) => boolean;
  renderLeaf: (item: NavLeaf) => React.ReactNode;
}

/**
 * 開け閉めできるグループ(柱・折りたたみ)。
 * 開閉: この端末に覚えた値(M18)が無ければ、現在地がグループ内なら開く。dashboard layout は永続で
 * Sidebar が再マウントされないため、遷移のたび導出することで現在地に追従する(effect 不要)。
 * 覚える鍵は "sidebar:<グループの鍵>"(決まった名前だけ・個人の情報は入れない)。
 * たたんだメニューでは中を出さない。押すとメニューを広げて、そのグループを開く。
 */
function CollapsibleGroup({ g, mini, isActive, renderLeaf }: GroupProps) {
  const here = g.items.some((i) => isActive(i.href));
  const [remembered, setRemembered] = useRememberedOpen(`sidebar:${g.key}`, here);
  const open = remembered && !mini;
  const panelId = `sidebar-group-${g.key}`;
  const toggle = () => {
    if (mini) {
      applySidebarMini(false);
      setRemembered(true);
      return;
    }
    setRemembered(!open);
  };
  const Chevron = open ? ChevronDown : ChevronRight;

  if (g.pillar) {
    // 左メニューの柱(発注者決定 2026-10-15)。普段は見出しだけを並べ、押すと中が開く。
    return (
      <div>
        {/* data-ui=raw: メニューの開閉見出し(幅いっぱいの行・ボタンの形ではない) */}
        <button
          data-ui="raw"
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={panelId}
          title={mini ? (g.label ?? undefined) : undefined}
          className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors sidebar-mini:justify-center sidebar-mini:gap-0 sidebar-mini:px-0 ${
            // 閉じていても、いまいる画面がこの中にあることは色で分かるようにする。
            here && !open
              ? "text-side-active-text"
              : "text-side-text hover:bg-side-hover-bg hover:text-side-hover-text"
          }`}
        >
          {g.icon}
          <span className={`flex-1 whitespace-nowrap text-left ${LABEL}`}>{g.label}</span>
          <Chevron className="h-4 w-4 text-side-icon sidebar-mini:hidden" />
        </button>
        <CollapsePanel open={open} id={panelId} className="mb-1 ml-4 border-l border-side-line pl-2">
          {/* 一言説明は開いたときだけ出す(閉じた並びは見出しだけにして短く保つ)。 */}
          {g.description && (
            <p className="px-3 pt-1 pb-0.5 text-[11px] leading-snug text-side-faint">
              {g.description}
            </p>
          )}
          {g.items.map((i) => renderLeaf(i))}
        </CollapsePanel>
      </div>
    );
  }

  return (
    <div>
      <div className="mt-4 mb-1 sidebar-mini:mt-2">
        {/* data-ui=raw: メニューの開閉見出し(文字だけの行・ボタンの形ではない) */}
        <button
          data-ui="raw"
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={panelId}
          title={mini ? (g.label ?? undefined) : undefined}
          className="flex w-full items-center gap-2 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-side-muted hover:text-side-muted-hover sidebar-mini:justify-center sidebar-mini:px-0"
        >
          <Chevron className="h-3 w-3" />
          <span className={`whitespace-nowrap ${LABEL}`}>{g.label}</span>
        </button>
        {/* メニュー再編(2026-08-24): 名前だけでは中身が分かりにくい
            グループにだけ一言説明を出す。開閉ボタンの外に置く
            (押す的を小さくしない・読み上げでボタン名が長くならない)。 */}
        {g.description && (
          <p className="px-3 pl-8 text-[11px] leading-snug text-side-faint sidebar-mini:hidden">
            {g.description}
          </p>
        )}
      </div>
      <CollapsePanel open={open} id={panelId}>
        {g.items.map((i) => renderLeaf(i))}
      </CollapsePanel>
    </div>
  );
}

export default function Sidebar({ userRole, currentPath, currentSearch = "" }: SidebarProps) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const groups = visibleSidebar(userRole);
  const mini = useSidebarMini();

  // いま見ている位置(#)。上部ナビと共通の use-nav-hash(@codex #411 R2/R4 の注意もそちら)。
  const { hash, setFromHref } = useNavHash(currentPath);

  // 押した項目そのものから位置を確定する。
  const handleNavClick = (href: string) => {
    setMobileOpen(false);
    setFromHref(href);
  };

  const isActive = (href: string) => isNavItemActive(href, currentPath, hash, currentSearch);

  const linkClasses = (href: string) =>
    `flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors sidebar-mini:justify-center sidebar-mini:gap-0 sidebar-mini:px-0 ${
      isActive(href)
        ? "bg-side-active-bg text-side-active-text"
        : "text-side-text hover:bg-side-hover-bg hover:text-side-hover-text"
    }`;

  // 中身が1つだけの柱は、見出しそのものをその画面へのリンクにする(開いても1行増えるだけのため)。
  // 文字と絵は柱のものを使う。たたんだときはマウスを乗せると名前が出る(title)。
  const renderLeaf = (item: NavLeaf, as?: { label: string; icon?: React.ReactNode }) => {
    const icon = as?.icon ?? item.icon;
    const label = as?.label ?? item.label;
    const text = <span className={`whitespace-nowrap ${LABEL}`}>{label}</span>;
    return item.external ? (
      <a
        key={item.href}
        href={item.href}
        target={item.windowName ?? "_blank"}
        // 名前付きの窓(受付の窓)に noopener を付けると、ブラウザが同じ名前の窓を探せず毎回新しい窓になる。
        // 同じサイトの画面なので付けなくてよい。資料(_blank)は従来どおり付ける。
        rel={item.windowName ? undefined : "noopener noreferrer"}
        title={mini ? label : undefined}
        className={linkClasses(item.href)}
        onClick={() => setMobileOpen(false)}
      >
        {icon}
        {text}
      </a>
    ) : (
      <Link
        key={item.href}
        href={item.href}
        title={mini ? label : undefined}
        className={`${linkClasses(item.href)} relative`}
        onClick={() => handleNavClick(item.href)}
      >
        {icon}
        {text}
        {/* 件数の丸(取引・謄本の名義の確認だけ・M06)。0 なら出さない。 */}
        <NavCountBadge href={item.href} mini={mini} />
      </Link>
    );
  };

  const renderGroup = (g: NavGroup) => {
    if (!g.label) return <div key={g.key}>{g.items.map((i) => renderLeaf(i))}</div>;
    if (g.pillar && g.items.length === 1) {
      return <div key={g.key}>{renderLeaf(g.items[0], { label: g.label, icon: g.icon })}</div>;
    }
    if (g.pillar || g.collapsible) {
      return <CollapsibleGroup key={g.key} g={g} mini={mini} isActive={isActive} renderLeaf={renderLeaf} />;
    }
    return (
      <div key={g.key}>
        <div className="mt-4 mb-1 sidebar-mini:hidden">
          <p className="px-3 py-1 text-xs font-semibold uppercase tracking-wider text-side-muted">
            {g.label}
          </p>
          {g.description && (
            <p className="px-3 text-[11px] leading-snug text-side-faint">
              {g.description}
            </p>
          )}
        </div>
        {g.items.map((i) => renderLeaf(i))}
      </div>
    );
  };

  // 柱の並びと「今まで通り」のグループ(物件データ編集・システム管理・資料)の間に区切り線を引く。
  const navContent = (
    <nav className="flex flex-col gap-1 p-4 sidebar-mini:px-2">
      {groups.map((g, i) =>
        i > 0 && groups[i - 1].pillar && !g.pillar && g.label ? (
          <div key={`${g.key}-sep`}>
            <hr className="my-3 border-side-line" />
            {renderGroup(g)}
          </div>
        ) : (
          renderGroup(g)
        ),
      )}
    </nav>
  );

  const MiniIcon = mini ? PanelLeftOpen : PanelLeftClose;
  const miniLabel = mini ? "左のメニューを広げる" : "左のメニューを細くたたむ";

  return (
    <>
      {/* Mobile toggle button */}
      {/* data-ui=raw: スマホのメニュー開閉(アイコンだけの浮いたボタン) */}
      <button
        data-ui="raw"
        onClick={() => setMobileOpen(!mobileOpen)}
        className="fixed top-3 left-3 z-50 rounded-md bg-side-bg p-2 shadow-md lg:hidden"
        aria-label="メニューを開く"
      >
        {mobileOpen ? (
          <X className="h-5 w-5 text-side-text" />
        ) : (
          <Menu className="h-5 w-5 text-side-text" />
        )}
      </button>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setMobileOpen(false)} />
      )}

      {/* Sidebar(data-shell: 上部ナビを選んだ人には広い画面で出さない=globals.css。スマホのメニューはどちらでも同じこれ)
          画面の動きの改善 P1b(M51): 広い画面では細くたためる(幅は --pm-dur-sidebar で動かす・視差効果を減らす人には動かさない) */}
      <aside
        data-shell="sidebar"
        className={`fixed inset-y-0 left-0 z-40 flex w-60 transform flex-col border-r border-side-line bg-side-bg transition-[translate,transform,width] duration-(--pm-dur-sidebar) ease-out-soft motion-reduce:transition-none lg:static lg:translate-x-0 sidebar-mini:w-14 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        {/* pl-14: モバイルの固定「×」ボタン(left-3 + 36px)がタイトルに重ならない位置から始める */}
        <div className="flex h-14 shrink-0 items-center border-b border-side-line pl-14 pr-4 lg:pl-4 sidebar-mini:justify-center sidebar-mini:px-0">
          <FileText className="mr-2 h-5 w-5 shrink-0 text-logo-bg sidebar-mini:hidden" />
          <span className={`whitespace-nowrap text-sm font-bold text-side-strong ${LABEL}`}>物件管理</span>
          {/* data-ui=raw: 左のメニューをたたむ・広げる(アイコンだけの小さな切り替え・広い画面だけ) */}
          <button
            data-ui="raw"
            type="button"
            onClick={() => applySidebarMini(!mini)}
            aria-pressed={mini}
            aria-label={miniLabel}
            title={miniLabel}
            className="ml-auto hidden rounded-md p-1.5 text-side-icon hover:bg-side-hover-bg hover:text-side-hover-text lg:inline-flex sidebar-mini:ml-0"
          >
            <MiniIcon className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">{navContent}</div>
        {/* モバイルではヘッダーからテーマ切替をここへ移動。pb の env(safe-area-inset-bottom)で
            iPhone のホームインジケータに最下部操作が隠れないよう余白を確保(非対応環境では 0)。 */}
        <div className="shrink-0 border-t border-side-line p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] lg:hidden">
          <div className="mb-2 text-xs font-medium text-side-muted">表示(色・文字サイズ)</div>
          <ThemeToggle withDensity />
          {/* 段階4: 見本付きで選べる 設定 > 表示 へ(配置もここで選ぶ) */}
          <Link
            href={DISPLAY_SETTINGS_HREF}
            onClick={() => setMobileOpen(false)}
            className="mt-2 inline-flex min-h-[36px] items-center text-sm text-side-text underline-offset-2 hover:underline"
          >
            表示の設定を開く
          </Link>
          <Link
            href={API_TOKEN_SETTINGS_HREF}
            onClick={() => setMobileOpen(false)}
            className="mt-1 flex min-h-[36px] items-center text-sm text-side-text underline-offset-2 hover:underline"
          >
            API トークン(iPhone のショートカット)
          </Link>
        </div>
      </aside>
    </>
  );
}
