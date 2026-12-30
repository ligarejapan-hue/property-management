/**
 * テスト用の小さな PDF を、その場で組み立てる（新しい依存なし・リポジトリに PDF を置かない）。
 *
 * ⚠ 中身はすべて架空（氏名・住所・番号）。本物の謄本は使わない。
 *
 * 作り:
 *   - 文字は埋め込みなしの CID フォント（Identity-H）。CID = 文字コード（BMP）で、
 *     ToUnicode で同じ値に戻す。幅はどの字も「文字の大きさ」と同じ（DW 1000）。
 *   - 下線は実物と同じく**図形の横線**（線幅 0.1・ベースラインの 1.0pt 下・1文字ずつ）。
 *   - 【…】で囲んだ文字に下線を引く（helpers.ts の marked と同じ書き方）。
 */
const FONT_SIZE = 8.4;
const LEFT = 30;
const TOP = 800;
const LINE_HEIGHT = 12;

function hex4(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, "0");
}

function pageContent(src: string): string {
  const out: string[] = [];
  src.split("\n").forEach((raw, row) => {
    const y = TOP - row * LINE_HEIGHT;
    const chars: string[] = [];
    const struck: boolean[] = [];
    let on = false;
    for (const ch of Array.from(raw)) {
      if (ch === "【") on = true;
      else if (ch === "】") on = false;
      else {
        chars.push(ch);
        struck.push(on && ch.trim() !== "");
      }
    }
    if (chars.length === 0) return;
    const codes = chars.map((c) => hex4(c.codePointAt(0)!)).join("");
    out.push(`BT /F1 ${FONT_SIZE} Tf ${LEFT} ${y} Td <${codes}> Tj ET`);
    chars.forEach((_, i) => {
      if (!struck[i]) return;
      const x1 = LEFT + FONT_SIZE * i;
      out.push(`0.1 w ${x1.toFixed(2)} ${(y - 1).toFixed(2)} m ${(x1 + FONT_SIZE).toFixed(2)} ${(y - 1).toFixed(2)} l S`);
    });
  });
  return out.join("\n");
}

/** ページごとの文字（【…】= 下線）から PDF を作る。 */
export function buildFixturePdf(pages: string[]): Buffer {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length; // 1 始まりの番号
  };
  const stream = (s: string) => `<< /Length ${Buffer.byteLength(s, "latin1")} >>\nstream\n${s}\nendstream`;

  const catalogNo = add(""); // 1
  const pagesNo = add(""); // 2
  const ranges = Array.from({ length: 256 }, (_, hi) => {
    const h = hi.toString(16).toUpperCase().padStart(2, "0");
    return `<${h}00> <${h}FF> <${h}00>`;
  });
  const cmap = [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    ...[0, 100, 200].flatMap((from) => {
      const part = ranges.slice(from, from + 100);
      return [`${part.length} beginbfrange`, ...part, "endbfrange"];
    }),
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
  const toUnicodeNo = add(stream(cmap));
  const descriptorNo = add(
    "<< /Type /FontDescriptor /FontName /Fixture /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>",
  );
  const cidFontNo = add(
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Fixture /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptorNo} 0 R /DW 1000 /CIDToGIDMap /Identity >>`,
  );
  const fontNo = add(
    `<< /Type /Font /Subtype /Type0 /BaseFont /Fixture /Encoding /Identity-H /DescendantFonts [${cidFontNo} 0 R] /ToUnicode ${toUnicodeNo} 0 R >>`,
  );
  const pageNos: number[] = [];
  for (const p of pages) {
    const contentNo = add(stream(pageContent(p)));
    pageNos.push(
      add(
        `<< /Type /Page /Parent ${pagesNo} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontNo} 0 R >> >> /Contents ${contentNo} 0 R >>`,
      ),
    );
  }
  objects[catalogNo - 1] = `<< /Type /Catalog /Pages ${pagesNo} 0 R >>`;
  objects[pagesNo - 1] = `<< /Type /Pages /Kids [${pageNos.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageNos.length} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) pdf += `${String(o).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogNo} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
