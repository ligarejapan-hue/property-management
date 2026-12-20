"use client";

/**
 * 画面の動きの改善 P1a(M14・docs/ui-motion/plan.md): 画面を移るとき、いちばん上に細い線を出す。
 *
 * - この画面の中のリンクを押した瞬間に伸び始める(押したのに何も起きないように見える時間をなくす)。
 *   判断は src/lib/ui/route-progress.ts の shouldStartProgress。
 * - 移った先の場所(locationKey)が変わったら伸びきって消える。
 * - 押しても移らなかったときに残らないよう、PROGRESS_GIVE_UP_MS で必ず消す。
 * - ⚠押した瞬間を「取り込みの段階」で拾う。Next.js の Link は押したときに preventDefault で
 *   ふつうの移動を止めて自分で移るので、あとの段階では defaultPrevented で見分けられない。
 * - 読み上げない(aria-hidden)。移った先の画面の題名で分かる。
 * - データの読み込みには付けない(移ったあと各画面が出す読み込み中の形=M04 が受け持つ)。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { MOTION_MS, PROGRESS_GIVE_UP_MS } from "@/lib/ui/motion";
import { shouldStartProgress } from "@/lib/ui/route-progress";

type Phase = "idle" | "running" | "done";

export default function RouteProgress({ locationKey }: { locationKey: string }) {
  const [phase, setPhase] = useState<Phase>("idle");
  // 同じ「running」を続けて始めたときも動きを最初からやり直す。
  const [runId, setRunId] = useState(0);
  const phaseRef = useRef<Phase>("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyRef = useRef(locationKey);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  const go = (next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  };
  const finish = useCallback(() => {
    if (phaseRef.current !== "running") return;
    clearTimer();
    go("done");
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      go("idle");
    }, MOTION_MS.progressDone);
  }, []);
  const start = useCallback(() => {
    clearTimer();
    go("running");
    setRunId((n) => n + 1);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      finish();
    }, PROGRESS_GIVE_UP_MS);
  }, [finish]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(a instanceof HTMLAnchorElement)) return;
      const ok = shouldStartProgress(
        {
          href: a.href,
          target: a.getAttribute("target"),
          download: a.hasAttribute("download"),
          button: e.button,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          defaultPrevented: e.defaultPrevented,
        },
        { href: window.location.href },
      );
      if (ok) start();
    };
    // 戻る・進む: その時点で場所はもう変わっている。前に描いた場所と違えば線を出す。
    const onPopState = () => {
      if (`${window.location.pathname}${window.location.search}` !== keyRef.current) start();
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPopState);
      clearTimer();
    };
  }, [start]);

  useEffect(() => {
    if (keyRef.current === locationKey) return;
    keyRef.current = locationKey;
    finish();
  }, [locationKey, finish]);

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 z-[70]">
      {phase !== "idle" && <div key={runId} data-phase={phase} data-testid="route-progress" className="pm-route-progress" />}
    </div>
  );
}
