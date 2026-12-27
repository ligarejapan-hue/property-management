import ExcelJS from "exceljs";
import { YEN } from "../xlsx-writer";
import type { ValueRow, ValueTable } from "./common";

/**
 * 業務書類の Excel(値だけ・設計 §4.8)。A列=項目・B列=値。文字は文字のまま(数式として読まれない)。
 * issuerName = その書類を出す人(個人の売主の領収書では、その人の名前=自社の名前は入れない・最終レビュー)。
 */
export async function buildValuesXlsx(a: { title: string; dealNo: string; issuedOn: string; rows: ValueRow[]; issuerName: string; table?: ValueTable }): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = a.issuerName;
  const ws = wb.addWorksheet(a.title.slice(0, 31), { pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  ws.getColumn(1).width = 34;
  ws.getColumn(2).width = 48;
  const t = ws.getCell("A1");
  t.value = a.title;
  t.font = { bold: true, size: 16 };
  ws.getCell("A2").value = `取引番号 ${a.dealNo}`;
  ws.getCell("A3").value = `作成日 ${a.issuedOn}`;
  let r = 5;
  for (const row of a.rows) {
    const label = ws.getCell(`A${r}`);
    label.value = row.label;
    if (row.heading) {
      label.font = { bold: true };
    } else {
      const v = ws.getCell(`B${r}`);
      v.value = row.value ?? null;
      if (typeof row.value === "number") v.numFmt = YEN;
      if (typeof row.value === "string") v.alignment = { wrapText: true, vertical: "top" };
    }
    r++;
  }
  ws.getCell(`A${r + 1}`).value = a.issuerName;
  if (a.table) addTable(wb, a.table);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** 2枚目の一覧の表(1行目=見出し・見出しは固定)。文字は文字のまま入れる。 */
function addTable(wb: ExcelJS.Workbook, t: ValueTable) {
  const ws = wb.addWorksheet(t.name, {
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:1" },
    views: [{ state: "frozen", ySplit: 1 }],
  });
  ws.addRow(t.head).font = { bold: true };
  for (const row of t.rows) {
    ws.addRow(row).eachCell((cell, col) => {
      if (typeof cell.value === "number" && !t.plainNumberColumns?.includes(col - 1)) cell.numFmt = YEN;
    });
  }
  t.head.forEach((h, i) => { ws.getColumn(i + 1).width = Math.max(10, h.length * 2 + 2, ...t.rows.map((r) => (typeof r[i] === "string" ? Math.min(30, (r[i] as string).length * 1.6 + 2) : 0))); });
}
