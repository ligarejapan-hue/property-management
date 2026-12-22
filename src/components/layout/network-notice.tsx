"use client";

/**
 * 画面の動きの改善 P7(M64): 通信が切れたら画面の上に赤い帯を出し、つながったら緑の「つながりました」に
 * 変えて少しして消す。決まりは src/lib/ui/network-status.ts。
 *
 * - 置き場所はヘッダーの上(dashboard-layout)。ヘッダーに重ねない=ベルや検索を隠さない。
 * - 伸び縮みは .pm-collapse(--pm-dur-collapse)。視差効果を減らす人には動かさない(globals.css)。
 * - 読み上げの枠(role="status")は何も出していないときも置いておく(あとから足した枠は読み上げられないことがある)。
 * - ⚠知らせるだけ。保存を後から送り直さない・サーバーを呼ばない。
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { Wifi, WifiOff } from "lucide-react";
import { MOTION_MS } from "@/lib/ui/motion";
import { NET_NOTICE_TEXT, netPhase, readOnline, subscribeOnline, type NetPhase } from "@/lib/ui/network-status";

const subscribe = (onChange: () => void) => subscribeOnline(window, onChange);
const getSnapshot = () => readOnline(navigator);
// サーバーでの描画では「つながっている」=帯を出さない(画面を開いた時点で切れていれば、読み込んだあとすぐ出る)。
const getServerSnapshot = () => true;

const TONE: Record<Exclude<NetPhase, "online">, string> = {
  offline: "bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200",
  back: "bg-green-50 text-green-800 dark:bg-green-950/60 dark:text-green-200",
};

/** 見た目だけ(テストで使う)。 */
export function NetworkNoticeView({ phase }: { phase: NetPhase }) {
  const open = phase !== "online";
  const Icon = phase === "back" ? Wifi : WifiOff;
  return (
    <div className="pm-collapse shrink-0" data-open={open ? "true" : "false"}>
      <div role="status" aria-live="polite" data-net={phase}>
        {open && (
          <p className={`flex items-center gap-2 px-4 py-1.5 text-xs font-medium ${TONE[phase]}`}>
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{NET_NOTICE_TEXT[phase]}</span>
          </p>
        )}
      </div>
    </div>
  );
}

export default function NetworkNotice() {
  const online = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  // 切れていたことがあるか(つながったあと「つながりました」を出し終えるまで true)。
  const [seenOffline, setSeenOffline] = useState(false);
  if (!online && !seenOffline) setSeenOffline(true);
  const phase = netPhase(online, seenOffline);

  useEffect(() => {
    if (phase !== "back") return;
    // 成功のトーストと同じ長さで消す。そのあいだにまた切れたら、この待ちは取り消す。
    const t = setTimeout(() => setSeenOffline(false), MOTION_MS.toastLife);
    return () => clearTimeout(t);
  }, [phase]);

  return <NetworkNoticeView phase={phase} />;
}
