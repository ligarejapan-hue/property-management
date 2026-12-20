/**
 * 画面の動きの改善 P2(M12): 保存していない変更があるときの「未保存」の印。
 *
 * - 出ていないときも場所は空けておく(出たり消えたりで周りが動かない)。読み上げは出ているときだけ。
 * - 画面を離れるのは止めない(2026-10-13 の設計「控えて、戻ったら戻す」のまま)。
 * - 薄く出す動きは視差効果を減らさない人だけ(globals.css の [data-pm-unsaved])。
 */
export function UnsavedMark({ show, label = "未保存" }: { show: boolean; label?: string }) {
  return (
    <span
      data-pm-unsaved={show ? "on" : "off"}
      aria-hidden={show ? undefined : true}
      className={`inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-amber-700 dark:text-amber-300 ${
        show ? "opacity-100" : "opacity-0"
      }`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {label}
    </span>
  );
}
