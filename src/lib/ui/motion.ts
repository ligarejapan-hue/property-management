/**
 * 画面の動きの改善 P1a(2026-12-20・docs/ui-motion/plan.md §1.2)。
 *
 * JavaScript でも使う動きの時間。CSS 側の正本は src/app/globals.css の :root(--pm-*)で、
 * ここには同じ値を置く(src/app/__tests__/ui-motion-tokens.test.ts が両方の一致を確かめる)。
 */
export const MOTION_MS = {
  /** 成功のトーストが自動で消えるまで(--pm-toast-life)。警告・失敗は自動で消さない。 */
  toastLife: 4000,
  /** 「取り消す」付きのトーストが消えるまで(--pm-undo-life)。 */
  undoLife: 5000,
  /** トーストが消える動き(--pm-dur-toast-out)。 */
  toastOut: 150,
  /** 保存ボタンの「保存しました」を出しておく時間(--pm-done-life)。 */
  doneLife: 1200,
  /** 画面を切り替えたときの中身の入れ替え(--pm-dur-page)。 */
  page: 160,
  /** 上の細い線が伸びきってから消えるまで(--pm-dur-progress-done)。 */
  progressDone: 200,
  /** 上の細い線が 85% まで伸びる時間(--pm-dur-progress-run)。移り終わらなくてもこの先は伸びない。 */
  progressRun: 8000,
  /** メニューが閉じる動き(--pm-dur-menu-out)。動き終わるまで中身を残す。 */
  menuOut: 100,
  /** 「コピーしました」を出しておく時間(--pm-copied-life)。 */
  copiedLife: 1200,
  /** 押せないボタンを押したとき、必要な場所を光らせる時間(--pm-dur-flash)。 */
  flash: 1200,
  /** 開け閉め・行を縮めて消す動き(--pm-dur-collapse)。縮め終わってから一覧を読み直す。 */
  collapse: 220,
  /** 写真を押した場所から大きくする・元の位置へ戻す動き(--pm-dur-panel)。戻し終わってから閉じる。 */
  panel: 250,
} as const;

/** 移り終わったと知らせが来なくても、上の細い線を消すまで(押したのに移らなかったリンクなど)。 */
export const PROGRESS_GIVE_UP_MS = 10000;

/** --ease-out-soft と同じ曲線(JavaScript の動きで使う)。 */
export const EASE_OUT_SOFT = "cubic-bezier(.2, .8, .2, 1)";

/** CSS の変数名との対応(テストで使う)。 */
export const MOTION_CSS_VARS: Record<keyof typeof MOTION_MS, string> = {
  toastLife: "--pm-toast-life",
  undoLife: "--pm-undo-life",
  toastOut: "--pm-dur-toast-out",
  doneLife: "--pm-done-life",
  page: "--pm-dur-page",
  progressDone: "--pm-dur-progress-done",
  progressRun: "--pm-dur-progress-run",
  menuOut: "--pm-dur-menu-out",
  copiedLife: "--pm-copied-life",
  flash: "--pm-dur-flash",
  collapse: "--pm-dur-collapse",
  panel: "--pm-dur-panel",
};

/** 端末で「視差効果を減らす」を選んでいるか(サーバーでの描画中は false)。 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
