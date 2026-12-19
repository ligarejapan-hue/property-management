/**
 * Google 広告の「クリック ID を使ったコンバージョンのインポート」用 CSV(広告の成約データを送り返す準備 Phase 1・2026-12-20)。
 *  - 1行目 `Parameters:TimeZone=Asia/Tokyo`、2行目の見出しは `Google Click ID,Conversion Name,Conversion Time` の3つだけ。
 *  - 出すのはクリックID・段階(=コンバージョン名)・日時だけ。氏名・電話・メール・住所・物件の所在地・メモは
 *    **入力の型に持たせない**(この関数は受け取れない=出しようがない)。
 *  - 対象は gclid があって、段階の日時が入っているものだけ。gbraid / wbraid は保存だけで CSV には出さない
 *    (Google のテンプレートの列名を確かめるまで・発注者決定 2026-12-20)。1件の申込から段階の数だけ行が出る。
 *  - 各セルは数式の無害化(sanitizeCsvCellForExcel)→ RFC の囲み(escapeCsvField)。UTF-8・BOM なし・改行は CRLF。
 */
import { escapeCsvField, sanitizeCsvCellForExcel } from "@/lib/csv-encode";
import { normalizeLpClickId } from "./lp-click-ids";
import { INQUIRY_STAGES, INQUIRY_STAGE_FIELD, INQUIRY_STAGE_LABEL, formatJstSeconds, type InquiryStageTimes } from "./inquiry-stage";

export const GOOGLE_ADS_CSV_PARAMETERS_LINE = "Parameters:TimeZone=Asia/Tokyo";
export const GOOGLE_ADS_CSV_HEADERS = ["Google Click ID", "Conversion Name", "Conversion Time"] as const;

/** CSV に渡してよい項目だけの形(個人情報の項目は持たない)。 */
export type ConversionSourceRow = { gclid: string | null } & InquiryStageTimes;

export interface ConversionRange {
  /** 含む(段階の日時がこれ以降)。null=下限なし。 */
  from: Date | null;
  /** 含まない(段階の日時がこれより前)。null=上限なし。 */
  toExclusive: Date | null;
}

export interface ConversionCsvResult {
  csv: string;
  /** データ行の数(見出しを除く)。 */
  rowCount: number;
  /** 行を出した申込の数。 */
  inquiryCount: number;
}

function inRange(d: Date, range: ConversionRange): boolean {
  if (range.from && d.getTime() < range.from.getTime()) return false;
  if (range.toExclusive && d.getTime() >= range.toExclusive.getTime()) return false;
  return true;
}

export function buildGoogleAdsConversionCsv(rows: readonly ConversionSourceRow[], range: ConversionRange): ConversionCsvResult {
  const lines: string[] = [GOOGLE_ADS_CSV_PARAMETERS_LINE, GOOGLE_ADS_CSV_HEADERS.map(escapeCsvField).join(",")];
  let rowCount = 0;
  let inquiryCount = 0;
  for (const r of rows) {
    // 保存のときにも確かめているが、前からある gclid の列(2026-12-20 より前は形を確かめずに保存)もあるので出す前にもう一度。
    const gclid = normalizeLpClickId(r.gclid);
    if (!gclid) continue;
    let used = false;
    for (const stage of INQUIRY_STAGES) {
      const at = r[INQUIRY_STAGE_FIELD[stage]];
      if (!at || !inRange(at, range)) continue;
      lines.push([gclid, INQUIRY_STAGE_LABEL[stage], formatJstSeconds(at)].map((v) => escapeCsvField(sanitizeCsvCellForExcel(v))).join(","));
      rowCount++;
      used = true;
    }
    if (used) inquiryCount++;
  }
  return { csv: lines.join("\r\n") + "\r\n", rowCount, inquiryCount };
}

/** 画面の日付(YYYY-MM-DD・日本時間)を範囲にする。from はその日の0時から・to はその日の終わりまで(翌日0時を含まない)。形が違えば invalid。 */
export function parseConversionRange(from: string | null, to: string | null): { ok: true; range: ConversionRange; from: string | null; to: string | null } | { ok: false } {
  const day = (v: string | null): Date | null | "bad" => {
    if (v === null || v === "") return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) return "bad";
    const [y, mo, d] = m.slice(1).map(Number);
    const t = Date.UTC(y, mo - 1, d, -9, 0, 0);
    const back = new Date(t + 9 * 3_600_000);
    if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return "bad";
    return new Date(t);
  };
  const f = day(from);
  const t = day(to);
  if (f === "bad" || t === "bad") return { ok: false };
  const toExclusive = t ? new Date(t.getTime() + 24 * 3_600_000) : null;
  if (f && toExclusive && f.getTime() >= toExclusive.getTime()) return { ok: false };
  return { ok: true, range: { from: f, toExclusive }, from: f ? from : null, to: t ? to : null };
}
