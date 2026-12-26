import type ExcelJS from "exceljs";
import type { StampTableUsed } from "../calc/stamp";
import { YEN } from "./xlsx-writer";

export const STAMP_SHEET = "印紙税の表";
export interface StampGroup { title: string; table: StampTableUsed }

/** 「印紙税の表」のシート。書類で実際に使った表を、値だけで出す(事業計画書・資金計画表で共通)。 */
export function addStampSheet(wb: ExcelJS.Workbook, groups: StampGroup[], share: "full" | "half") {
  const ws = wb.addWorksheet(STAMP_SHEET);
  ws.getColumn(1).width = 36;
  ws.getColumn(2).width = 16;
  ws.getCell("A1").value = "不動産売買契約書の印紙税(この計画で使った表)";
  ws.getCell("A1").font = { bold: true, size: 14 };
  ws.getCell("A2").value = "取引の設定の税率の表から、契約書の基準日で引いた表です。";
  let row = 3;
  if (share === "half") ws.getCell(`A${row++}`).value = "印紙は折半のため、計画にはこの額の半分(円未満切り捨て)を入れています。";
  if (!groups.length) {
    ws.getCell(`A${row + 1}`).value = "使える印紙税の表がありません(取引の設定の税率の表を確かめてください)。";
    return;
  }
  for (const g of groups) {
    row++;
    ws.getCell(`A${row}`).value = `${g.title}(基準日 ${g.table.baseDate}):${g.table.note}`;
    ws.getCell(`A${row++}`).font = { bold: true };
    ws.getCell(`A${row}`).value = "契約金額(この金額以下・円)";
    ws.getCell(`B${row}`).value = "印紙税(円)";
    ws.getCell(`A${row}`).font = { bold: true };
    ws.getCell(`B${row++}`).font = { bold: true };
    for (const b of g.table.brackets) {
      const a = ws.getCell(`A${row}`);
      a.value = b.upTo === null ? "それより上" : b.upTo;
      if (b.upTo !== null) a.numFmt = YEN;
      const tax = ws.getCell(`B${row++}`);
      tax.value = b.tax;
      tax.numFmt = YEN;
    }
    ws.getCell(`A${row++}`).value = "※1万円未満は非課税(0円)です。";
  }
}
