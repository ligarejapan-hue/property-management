"use client";

import { useEffect, useRef, useState } from "react";
import { CountUp } from "@/components/ui/count-up";
import {
  monthLabel,
  parseMonthlyCounts,
  summarizeMonthly,
  type MonthCount,
} from "@/lib/home/monthly-counts";

/**
 * 画面の動きの改善 P7(M34・M59): ホームの「月ごとの件数」の札(業者からの反響・売主からの査定の申込)。
 *
 * - 直近6か月の棒グラフ(下から順に伸びて出る=globals.css の .pm-bar)と、今月の件数・先月からの増え減り(矢印)。
 * - 読めない札(権限が無い・通信の失敗・壊れた返事)は出さない=ホームのほかの部分は壊れない。
 * - グラフは見た目だけ(読み上げには隠す)。読み上げ用に、同じ数を月ごとの表で持つ。
 */

export const MONTHLY_SOURCES = [
  {
    key: "agent",
    label: "業者からの反響",
    note: "届いた日で数えています",
    url: "/api/agent-inquiries/monthly-counts",
    href: "/inquiry-desk",
    target: "pm-inquiry-desk" as string | undefined,
  },
  {
    key: "dm",
    label: "売主からの査定の申込",
    note: "申込の日で数えています(迷惑の疑いは除く)",
    url: "/api/properties/sale-dm/inquiries/monthly-counts",
    href: "/properties/sale-dm/inquiries",
    target: undefined as string | undefined,
  },
] as const;

type SourceKey = (typeof MONTHLY_SOURCES)[number]["key"];

/** 先月からの増え減りの見せ方(矢印と、読み上げの文)。 */
export function monthlyDeltaText(delta: number): { arrow: string; text: string; spoken: string } {
  if (delta > 0) return { arrow: "↑", text: `${delta}件`, spoken: `先月より${delta}件多い` };
  if (delta < 0) return { arrow: "↓", text: `${-delta}件`, spoken: `先月より${-delta}件少ない` };
  return { arrow: "→", text: "同じ", spoken: "先月と同じ" };
}

/** 棒の高さ(%)。いちばん多い月を 100。1件以上ある月は低くても見えるようにする。 */
export function barHeightPct(count: number, max: number): number {
  if (max <= 0 || count <= 0) return 0;
  return Math.max(6, Math.round((count / max) * 100));
}

function MonthlyCard({ source, months }: { source: (typeof MONTHLY_SOURCES)[number]; months: MonthCount[] }) {
  const s = summarizeMonthly(months);
  const d = monthlyDeltaText(s.delta);
  const last = months.length - 1;
  return (
    <section
      aria-label={`${source.label}の月ごとの件数`}
      className="rounded-xl border border-gray-200 bg-white p-4 text-gray-700 shadow-sm dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200"
    >
      <div className="flex items-baseline justify-between gap-2">
        <a href={source.href} target={source.target} className="text-sm font-semibold hover:text-indigo-700 hover:underline dark:hover:text-indigo-300">
          {source.label}
        </a>
        <span className="text-xs text-gray-500 dark:text-gray-400">月ごとの件数</span>
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
        <span className="text-xs text-gray-500 dark:text-gray-400">今月</span>
        <span className="text-2xl font-bold">
          <CountUp value={s.current} />
          <span className="ml-0.5 text-sm font-medium">件</span>
        </span>
        <span className="text-xs text-gray-600 dark:text-gray-300" data-pm-delta={s.direction}>
          <span aria-hidden="true">
            先月より <span className="font-semibold">{d.arrow}</span> {d.text}
          </span>
          <span className="sr-only">{d.spoken}</span>
        </span>
      </div>
      {/* 棒グラフ(見た目だけ)。当てると月と件数が出る。今月の棒だけ濃い色。 */}
      <div aria-hidden="true" className="mt-3">
        <div className="flex h-16 items-end gap-0.5 border-b border-gray-300 dark:border-gray-600">
          {months.map((m, i) => (
            <div key={m.month} className="group relative flex h-full flex-1 items-end justify-center">
              <div
                data-pm-bar
                className={`pm-bar w-full max-w-8 rounded-t ${
                  i === last ? "bg-indigo-600 dark:bg-indigo-400" : "bg-indigo-300 dark:bg-indigo-700"
                }`}
                style={{ height: `${barHeightPct(m.count, s.max)}%`, "--pm-i": i } as React.CSSProperties}
              />
              <span className="pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded bg-gray-900 px-1.5 py-0.5 text-xs text-white group-hover:block dark:bg-gray-100 dark:text-gray-900">
                {monthLabel(m.month)} {m.count}件
              </span>
            </div>
          ))}
        </div>
        <div className="mt-1 flex gap-0.5 text-center text-[11px] text-gray-500 dark:text-gray-400">
          {months.map((m) => (
            <span key={m.month} className="flex-1">
              {monthLabel(m.month)}
            </span>
          ))}
        </div>
      </div>
      <table className="sr-only">
        <caption>{source.label}の月ごとの件数</caption>
        <thead>
          <tr>
            <th scope="col">月</th>
            <th scope="col">件数</th>
          </tr>
        </thead>
        <tbody>
          {months.map((m) => (
            <tr key={m.month}>
              <td>{monthLabel(m.month)}</td>
              <td>{m.count}件</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-[11px] text-gray-500 dark:text-gray-400">{source.note}</p>
    </section>
  );
}

/** 見た目。読めた札だけを並べる。どちらも読めなければ何も出さない。 */
export function HomeMonthlyCountsView({ data }: { data: Partial<Record<SourceKey, MonthCount[] | null>> }) {
  const shown = MONTHLY_SOURCES.filter((s) => (data[s.key]?.length ?? 0) > 0);
  if (shown.length === 0) return null;
  return (
    <div className={`mb-3 grid grid-cols-1 gap-3 ${shown.length === 2 ? "sm:grid-cols-2" : ""}`}>
      {shown.map((s) => (
        <MonthlyCard key={s.key} source={s} months={data[s.key] as MonthCount[]} />
      ))}
    </div>
  );
}

async function loadMonthly(url: string): Promise<MonthCount[] | null> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) return null;
  return parseMonthlyCounts(await res.json());
}

/** 読んで出す。画面に戻ったら読み直す(古い件数を残さない)。 */
export default function HomeMonthlyCounts() {
  const [agent, setAgent] = useState<MonthCount[] | null>(null);
  const [dm, setDm] = useState<MonthCount[] | null>(null);
  const gen = useRef(0);
  useEffect(() => {
    const load = () => {
      const g = ++gen.current;
      const setters = { agent: setAgent, dm: setDm } as const;
      for (const s of MONTHLY_SOURCES) {
        loadMonthly(s.url)
          .catch(() => null)
          .then((v) => {
            if (gen.current === g) setters[s.key](v);
          });
      }
    };
    const first = setTimeout(load, 0);
    window.addEventListener("focus", load);
    return () => {
      clearTimeout(first);
      window.removeEventListener("focus", load);
      gen.current += 1;
    };
  }, []);
  return <HomeMonthlyCountsView data={{ agent, dm }} />;
}
