/**
 * 画面の動きの改善 P3-1(M53・見本5-07): 表の上のマウスの位置に、行と列の十字の色。
 *
 * `<table {...TABLE_CROSSHAIR}>` で付ける。色は globals.css の [data-pm-cross]
 * (テーマの藍の色から作る・暗い画面は別の濃さ)。マウスの無い端末では何もしない。
 * - 印は本体の行(tbody)だけ。見出しの行・列の数が見出しと違う行(「見つかりません」の1マス)は見ない。
 * - React が持たない data 属性を直接付け外しする(マウスが動くたびに画面を作り直さない)。
 */
import type { MouseEvent } from "react";
import { crossKind } from "@/lib/ui/table-motion";

const ATTR = "data-pm-cross";
const last = new WeakMap<HTMLTableElement, HTMLTableCellElement>();

function clear(table: HTMLTableElement) {
  for (const el of Array.from(table.querySelectorAll(`[${ATTR}]`))) el.removeAttribute(ATTR);
  last.delete(table);
}

function onMouseOver(e: MouseEvent<HTMLTableElement>) {
  const table = e.currentTarget;
  const cell = (e.target as Element).closest?.("td");
  const row = cell?.parentElement;
  const columns = table.tHead?.rows[0]?.cells.length ?? 0;
  if (!cell || !(row instanceof HTMLTableRowElement) || row.parentElement?.tagName !== "TBODY" || row.cells.length !== columns) {
    if (last.has(table)) clear(table);
    return;
  }
  const td = cell as HTMLTableCellElement;
  if (last.get(table) === td) return;
  clear(table);
  const ci = td.cellIndex;
  for (const body of Array.from(table.tBodies)) {
    for (const r of Array.from(body.rows)) {
      if (r.cells.length !== columns) continue;
      Array.from(r.cells).forEach((c, i) => {
        const kind = crossKind(r === row, i === ci);
        if (kind) c.setAttribute(ATTR, kind);
      });
    }
  }
  last.set(table, td);
}

function onMouseLeave(e: MouseEvent<HTMLTableElement>) {
  clear(e.currentTarget);
}

export const TABLE_CROSSHAIR = { onMouseOver, onMouseLeave } as const;
