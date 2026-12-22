"use client";

import { Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { MAIN_WINDOW_NAME, windowNameFor } from "@/lib/agent-inquiry/main-view";
import { useSession } from "next-auth/react";
import { signOutWithNotificationCleanup } from "@/lib/notifications/logout";
import Sidebar from "./sidebar";
import Header from "./header";
import TopNav from "./top-nav";
import QuickJump from "./quick-jump";
import { USE_MOCK } from "@/lib/api-client";
import ScreenProtectionProvider from "@/components/screen-protection/screen-protection-provider";
import RouteProgress from "./route-progress";
import BackToTop from "./back-to-top";
import NetworkNotice from "./network-notice";
import { EASE_OUT_SOFT, MOTION_MS, prefersReducedMotion } from "@/lib/ui/motion";
import { locationKey } from "@/lib/ui/route-progress";

/**
 * URL の ? 以降を外枠へ知らせるだけの部品(何も描かない)。画面の中でタブを切り替えたとき
 * (router.replace で ? だけ変わる)にも追いつく。
 */
function SearchReporter({ onChange }: { onChange: (search: string) => void }) {
  const qs = useSearchParams()?.toString() ?? "";
  useEffect(() => {
    onChange(qs ? `?${qs}` : "");
  }, [qs, onChange]);
  return null;
}

/**
 * 画面の動きの改善 P1a(M47): 画面(パス)が変わったら、中身をふわっと入れ替える(0.16秒)。
 * - 作り直さない(key を変えない)=入力中の欄・控えの書き出しに影響しない。動かすのは見た目の濃さだけ。
 * - ⚠transform(下から上がる動き)は使わない。動いている間、中の position:fixed の小窓
 *   (物件の編集の窓など)がこの枠を基準に描かれてずれるため。
 * - ? 以降だけの変化(タブの切り替え)では動かさない。視差効果を減らす人には動かさない。
 * - 塗る前に動きを始める(useLayoutEffect)=新しい中身が一瞬そのまま見えてから消えるちらつきを出さない。
 */
function PageSwap({ pathname, children }: { pathname: string | null; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const lastPath = useRef(pathname);
  useLayoutEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    const el = ref.current;
    if (!el || typeof el.animate !== "function" || prefersReducedMotion()) return;
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_MS.page, easing: EASE_OUT_SOFT });
  }, [pathname]);
  return (
    <div ref={ref} className="mx-auto h-full w-full max-w-[1536px]">
      {children}
    </div>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { data: session, status } = useSession();
  // URL の ? 以降(タブへ飛ぶメニュー項目の現在地・@codex #784 P2)。読むのは下の SearchReporter
  // (useSearchParams は Suspense の中で使う=外枠ごと読み込み待ちにしない)。読むまでは空=前と同じ光り方。
  const [search, setSearch] = useState("");
  // 縦に動く枠(画面の動きの改善 P1b M42: 下へ動かしたら「上へ戻る」を出す)。
  const mainRef = useRef<HTMLElement>(null);

  // 受付の窓の「メイン画面で物件を開く」(target="pm-main")が、この窓に開くようにする。
  // 名前が空の窓だけ名乗る(受付の窓として開いた窓をメイン画面と呼ばない)。
  useEffect(() => {
    const name = windowNameFor(window.name, MAIN_WINDOW_NAME);
    if (name) window.name = name;
  }, []);

  // セッション取得が終わるまで/失敗して未認証になった時に、役割を "VIEWER" と誤決定しない。
  // 誤決定すると管理者が一瞬「閲覧者」に降格して管理メニューが消え、無限スピナーのようにも見える(A3 UI総点検)。
  if (!USE_MOCK && status === "loading") {
    return (
      <div className="flex h-screen items-center justify-center bg-gray-50 dark:bg-gray-950">
        <div className="flex flex-col items-center gap-3 text-gray-500 dark:text-gray-400">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-gray-300 border-t-indigo-500 dark:border-gray-700 dark:border-t-indigo-400" />
          <p className="text-sm">読み込み中…</p>
        </div>
      </div>
    );
  }
  if (!USE_MOCK && status === "unauthenticated") {
    // ログイン必須画面での未認証=セッション切れ or 取得失敗。黙って閲覧者に降格せず、再ログインへ明確に誘導する。
    return (
      <div className="flex h-screen items-center justify-center bg-gray-50 p-6 dark:bg-gray-950">
        <div className="w-full max-w-sm rounded-lg border border-gray-200 bg-white p-6 text-center shadow-sm dark:border-gray-800 dark:bg-gray-900">
          <p className="mb-1 text-base font-semibold text-gray-900 dark:text-gray-100">セッションが切れました</p>
          <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">通信状況で一時的に起きることもあります。ログインし直してください。</p>
          <a
            href={`/login?callbackUrl=${encodeURIComponent(pathname ?? "/")}`}
            className="inline-block rounded-md bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
          >
            ログイン画面へ
          </a>
        </div>
      </div>
    );
  }

  const userName = USE_MOCK ? "モック管理者" : (session?.user?.name ?? "ユーザー");
  const userRole = USE_MOCK ? "admin" : ((session?.user as { role?: string } | undefined)?.role ?? "VIEWER");

  const handleLogout = () => {
    if (USE_MOCK) return;
    // 通知 段階1: 共用 PC で前の人の通知が残らないよう、片付けてからログアウトする。
    void signOutWithNotificationCleanup("/login");
  };

  return (
    <ScreenProtectionProvider>
      <div className="flex h-screen overflow-hidden bg-page">
        {/* 画面の動きの改善 P1a(M14): 画面を移るときの上の細い線 */}
        <RouteProgress locationKey={locationKey(pathname, search)} />
        <Suspense fallback={null}>
          <SearchReporter onChange={setSearch} />
        </Suspense>
        <Sidebar userRole={userRole} currentPath={pathname} currentSearch={search} />
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* 画面の動きの改善 P7(M64): 通信が切れたら知らせる帯(ヘッダーの上・知らせるだけ) */}
          <NetworkNotice />
          <Header userName={userName} userRole={userRole} currentPath={pathname} onLogout={handleLogout} />
          {/* 見た目の設定 段階3: 上部ナビ(選んだ人だけ・広い画面だけ。中身のページは同じ) */}
          <TopNav userRole={userRole} currentPath={pathname} currentSearch={search} />
          {/*
           * v2: 超ワイド画面での行の間延びを防ぐ(1536px 上限・中央寄せ)。
           * h-full は子の % 高さ(例: field-survey/map の h-full エラー表示)を
           * 従来どおり解決させるために必要。縦に長いページは main の
           * overflow-y-auto がスクロールを担う(挙動不変)。
           */}
          {/* pb-24(モバイルのみ): iOS Safari の下部ツールバーに最下部の
              コンテンツが隠れないよう、スクロール末尾に余白を確保する */}
          <main ref={mainRef} className="flex-1 overflow-y-auto p-4 pb-24 lg:p-6 lg:pb-6 focus:outline-none">
            <PageSwap pathname={pathname}>{children}</PageSwap>
          </main>
        </div>
        {/* 画面の右下に浮かぶ「困ったらここ」(Ctrl+K でも開く・2026-11-26) */}
        <QuickJump userRole={userRole} currentPath={pathname ?? ""} />
        {/* 画面の動きの改善 P1b(M42): 長い画面の「上へ戻る」(困ったらここ のすぐ上) */}
        <BackToTop targetRef={mainRef} currentPath={pathname ?? ""} />
      </div>
    </ScreenProtectionProvider>
  );
}
