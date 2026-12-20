/**
 * 画面の動きの改善 P1b(M18): 開いたり閉じたりする欄の中身を、伸び縮みさせて出し入れする枠。
 *
 * - 動きは globals.css の .pm-collapse(高さを grid の行で動かす・--pm-dur-collapse)。
 *   視差効果を減らす人には動かさない(すぐ開く・閉じる)。
 * - 閉じている間も中身は作ったまま(開くたびに作り直さない)。閉じている間は inert=
 *   Tab キーで中へ入らない・読み上げにも出ない(見えない物を操作させない)。
 * - 開閉のボタンは呼び出し側が持つ。ボタンの aria-controls にこの id を渡し、aria-expanded を付ける。
 */
import type { ReactNode } from "react";

export interface CollapsePanelProps {
  open: boolean;
  /** 開閉ボタンの aria-controls が指す id。 */
  id?: string;
  children: ReactNode;
  /** 中身の側に付けるクラス(余白・線など)。縦の余白もここでよい(閉じたときは枠ごと切る)。 */
  className?: string;
}

export function CollapsePanel({ open, id, children, className }: CollapsePanelProps) {
  return (
    <div id={id} className="pm-collapse" data-open={open ? "true" : "false"} inert={!open}>
      {/* 1枚目=はみ出しを切る枠(余白を持たない)。余白は2枚目に付ける=閉じたときに余白だけ残らない。 */}
      <div>
        <div className={className}>{children}</div>
      </div>
    </div>
  );
}
