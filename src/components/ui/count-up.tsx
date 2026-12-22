/**
 * 画面の動きの改善 P5-2(M33): 数字を 0 から数え上げて出す(0.5秒=--pm-dur-count)。
 *
 * - CSS だけで動かす(globals.css の .pm-count・数を CSS の変数 --pm-n に入れ、0 から今の数まで動かす)。
 *   JavaScript で毎回描き直さない=画面を作り直しても余計な処理が無い。数が変わったら、その数へ数え直す(key)。
 * - 読み上げは最後の数だけ(sr-only)。数え上げの見た目は読み上げに出さない(content の代わりの文字を空に)。
 * - 視差効果を減らす人・この動きに対応していないブラウザでは、すぐ最後の数を出す。
 */
export function CountUp({ value, className = "" }: { value: number; className?: string }) {
  const n = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  return (
    <span key={n} data-pm-count className={`pm-count tabular-nums ${className}`} style={{ "--pm-n": n } as React.CSSProperties}>
      <span className="sr-only">{n}</span>
    </span>
  );
}
