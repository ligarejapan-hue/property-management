"use client";

/**
 * 写真を1枚ずつ順番に表示する <img>(2026-12-03 発注者「一斉に読み込むので表示に時間がかかる」)。
 *
 * - 同じ画面の写真を、画面の上からの並び順に1枚ずつ読む(順番は src/lib/image-load-queue.ts)。
 * - 画面の外の写真は、画面に近づいてから列に入る(IntersectionObserver。loading="lazy" の良さを残す)。
 * - 待つあいだは同じ大きさの薄い灰色の枠とぐるぐる。<img> は最初から同じ class で置き、src を入れるのを待つだけ
 *   なので、枠の大きさは変わらない。
 * - 失敗したら「表示できませんでした」と再読み込み。15秒止まったら次の写真へ進む(この写真の読み込みは続ける)。
 * - priority(拡大表示)は列を飛ばしてすぐ読む。
 * - src・alt・class はそのまま <img> に渡す(URL・/uploads の権限の確かめ方は変えない)。
 * - 画面の動きの改善 P4-1(M29): 読み終わったら、ぼんやりからくっきりに変えて出す(data-seq-image="loaded"・globals.css)。
 */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Loader2 } from "lucide-react";
import { sharedImageLoadQueue } from "@/lib/image-load-queue";

/** 画面のこれだけ手前に来たら列に入る。 */
export const SEQUENTIAL_IMAGE_ROOT_MARGIN = "200px";

export interface SequentialImageProps {
  src: string;
  alt: string;
  /** <img> の class(今までのまま)。 */
  className?: string;
  /** 枠(外側の span)の class。<img> の大きさが親に頼るとき(h-full など)は同じ大きさを渡す。 */
  wrapperClassName?: string;
  /**
   * 表示できるまで(待ち・失敗のあいだ)付ける class(高さが中身で決まる写真の最小の高さなど)。
   * 失敗のときも残す(外すと「表示できませんでした」と再読み込みが枠からはみ出して見えない・@codex P2)。
   */
  pendingClassName?: string;
  width?: number;
  height?: number;
  /** 拡大表示など、列を飛ばしてすぐ読む。 */
  priority?: boolean;
  onError?: () => void;
  onLoad?: () => void;
  "data-testid"?: string;
}

type Status = "pending" | "loaded" | "failed";

export function SequentialImage({
  src,
  alt,
  className,
  wrapperClassName,
  pendingClassName,
  width,
  height,
  priority = false,
  onError,
  onLoad,
  "data-testid": testId,
}: SequentialImageProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const [attempt, setAttempt] = useState(0);
  const token = `${attempt}:${src}`;
  // 読んでよいと言われた写真と、その結果。src・再読み込みが変わったら token が変わり、自然に「待ち」に戻る。
  const [grantedToken, setGrantedToken] = useState<string | null>(null);
  const [result, setResult] = useState<{ token: string; status: Status } | null>(null);
  const finishRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ticket = sharedImageLoadQueue().register(el, () => setGrantedToken(token), { retry: attempt > 0 });
    finishRef.current = () => ticket.finish();
    if (priority) {
      ticket.startNow();
      return () => ticket.remove();
    }
    if (typeof IntersectionObserver === "undefined") {
      ticket.setVisible(true);
      return () => ticket.remove();
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) ticket.setVisible(e.isIntersecting);
      },
      { rootMargin: SEQUENTIAL_IMAGE_ROOT_MARGIN },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      ticket.remove();
    };
  }, [token, attempt, priority]);

  const granted = grantedToken === token;
  const status: Status = result?.token === token ? result.status : "pending";

  const handleLoad = () => {
    setResult({ token, status: "loaded" });
    finishRef.current?.();
    onLoad?.();
  };
  const handleError = () => {
    setResult({ token, status: "failed" });
    finishRef.current?.();
    onError?.();
  };
  const retry = (e: MouseEvent | KeyboardEvent) => {
    // 写真の枠全体が押せる面(拡大表示を開くボタン)の中にあるので、外へ伝えない。
    e.preventDefault();
    e.stopPropagation();
    setAttempt((n) => n + 1);
  };

  return (
    <span
      ref={ref}
      data-seq-image={status}
      data-testid={testId}
      className={`relative block overflow-hidden${wrapperClassName ? ` ${wrapperClassName}` : ""}${status !== "loaded" && pendingClassName ? ` ${pendingClassName}` : ""}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={token}
        src={granted ? src : undefined}
        alt={alt}
        width={width}
        height={height}
        decoding="async"
        onLoad={handleLoad}
        onError={handleError}
        className={`${className ?? ""}${status === "loaded" ? "" : " invisible"}`}
      />
      {status === "pending" && (
        <span
          aria-hidden="true"
          className="absolute inset-0 flex items-center justify-center bg-gray-100 dark:bg-gray-800"
        >
          <Loader2 className="h-5 w-5 animate-spin text-gray-400 motion-reduce:animate-none dark:text-gray-500" />
        </span>
      )}
      {status === "failed" && (
        <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-gray-100 p-1 text-center text-[11px] text-gray-600 dark:bg-gray-800 dark:text-gray-300">
          <span>表示できませんでした</span>
          <span
            role="button"
            tabIndex={0}
            onClick={retry}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") retry(e);
            }}
            className="cursor-pointer rounded border border-gray-300 bg-white px-2 py-0.5 text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-200"
          >
            再読み込み
          </span>
        </span>
      )}
    </span>
  );
}
