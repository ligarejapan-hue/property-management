/**
 * iPhone のショートカットのテストで使う見本の PDF(数字だけ・本物の物件ではない)。
 * 1ページ目に「22.95 m」+上付きの「2」(PanoRoom の書き出しと同じく別の文字の塊)・2ページ目あり。
 */
export const SAMPLE_PDF_LINES: string[][] = [["LDK", "22.95 m", "2"], ["Floor plan"]];

/** 本物の読み取り(readFloorplanPdf)がこの見本を読んだ結果。shortcut-sample-pdf.test.ts で一致を確かめる。 */
export const SAMPLE_PDF_READ = { text: "LDK\n22.95 m\n2\n\n-- 1 of 2 --\n\nFloor plan\n\n-- 2 of 2 --", pageCount: 2 };
