/**
 * 謄本(registry)添付の**表示名・保存名を作る唯一の決まりごと**。
 *
 * なぜ1本にまとめるか: 同じ1件の謄本が、画面ごとに違う名前で出ていた。
 *   - 物件詳細の添付タブ : 「謄本(所有者事項).pdf」
 *   - 添付ファイル検索   : 「registry-auto-<受付番号>.pdf」(DBの生の値)
 *   - ゴミ箱             : 「registry.pdf」固定
 *   - ダウンロードの保存名: サーバーの Content-Disposition が付ける「registry.pdf」
 * 名前の作り方が4か所に別々に書かれていたのが原因なので、ここへ集約する。
 *
 * ⚠**生ファイル名は絶対に使わない**。謄本の元ファイル名には所有者名・地番が入り得るため、
 *   名前は「種別(owner|all)」と「登録日時(日本時間の分まで)」と「同じ分の何番目か」という
 *   **非PIIの材料だけ**から組み立てる。
 * ⚠**種別は名前ではなく記録列(registryCertificateType)から取る**。名前と記録の二重管理にしない。
 */

/** 有料取得の請求種別。手動取込は記録されない(null)。 */
export type RegistryCertificateType = "owner" | "all";

/** 種別ラベル。ここに無い値はすべて「種別不明」として扱う(許可リスト方式)。 */
const CERTIFICATE_LABELS: Readonly<Record<RegistryCertificateType, string>> = {
  owner: "(所有者事項)",
  all: "(全部事項)",
};

/**
 * 非ASCIIを解釈しないクライアント向けのフォールバック名。
 * ⚠**従来の保存名と同じ値のまま**にする(挙動を戻す先を残す)。
 */
export const REGISTRY_ASCII_FALLBACK_NAME = "registry.pdf";

/**
 * 種別(owner|all)が記録されている謄本か。名前の種別のラベルを付けるかに使う。
 * 有料取得は必ず種別を owner|all のどちらかに確定させて保存する(auto-fetch の
 * `args.certificateType ?? DEFAULT_CERTIFICATE_TYPE`)。
 * ⚠2026-12-12 から、手で入れた謄本も本文から種別が分かれば記録する(人が付けることもある)。
 *   **種別があること=自動取得の印ではない**。自動取得かは isAutoFetchedRegistryFile で見る。
 */
export function isAutoFetchedRegistry(certType?: string | null): boolean {
  return certType === "owner" || certType === "all";
}

/** 自動取得が保存するときの機械の名前(今の決まった名前と昔の名前)。人が付けた名前ではない。 */
const MACHINE_REGISTRY_FILE_NAME = /^(?:謄本\.pdf|registry\.pdf|registry-(?:auto|recovered)-[^/\\]*\.pdf)$/;

/**
 * 自動取得(有料取得)で入った謄本か: 種別が記録されていて、ファイル名が機械の名前。
 * 手で入れた謄本は種別があっても元の名前を持つので、ここでは自動取得にしない(管理画面で元の名前を出すため)。
 */
export function isAutoFetchedRegistryFile(certType: string | null | undefined, fileName: string): boolean {
  return isAutoFetchedRegistry(certType) && MACHINE_REGISTRY_FILE_NAME.test(fileName);
}

/**
 * 登録日を日本時間の YYYY-MM-DD にする。
 * ⚠サーバーのタイムゾーンは UTC のことがあるため、実行環境のローカル時刻に頼らない。
 *   頼ると、夜に取った謄本の日付が画面(日本時間)と保存名(UTC)で1日ずれる。
 * 読めない値・空の値は null を返し、呼び出し側は日付を付けない。
 * ⚠他の添付の定型名(反響資料など)からも使う。タイムゾーンの決まりを写さない。
 */
export function toJstDateString(
  value?: Date | string | number | null,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  // en-CA は YYYY-MM-DD 形式。timeZone を明示して日本時間で数える。
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/** JST は UTC+9 固定(夏時間なし)。分の境目は UTC と同じ位置にある。 */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function toValidDate(value?: Date | string | number | null): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * 登録日時を日本時間の「YYYY-MM-DD」と「HHMM」(24時間・ゼロ埋め)にする。
 * ⚠実行環境のローカル時刻に頼らない(サーバーは UTC のことがある)。
 * 読めない値・空の値は null。
 */
export function toJstDateMinute(
  value?: Date | string | number | null,
): { date: string; hhmm: string } | null {
  const d = toValidDate(value);
  if (!d) return null;
  const j = new Date(d.getTime() + JST_OFFSET_MS);
  const p2 = (n: number) => String(n).padStart(2, "0");
  return {
    date: `${String(j.getUTCFullYear()).padStart(4, "0")}-${p2(j.getUTCMonth() + 1)}-${p2(j.getUTCDate())}`,
    hhmm: `${p2(j.getUTCHours())}${p2(j.getUTCMinutes())}`,
  };
}

/**
 * 謄本の表示名・保存名を組み立てる。
 *   registryDisplayName("all",   2026-12-12 22:58 JST)    => "謄本(全部事項)_2026-12-12_2258.pdf"
 *   registryDisplayName("all",   2026-12-12 22:58 JST, 2) => "謄本(全部事項)_2026-12-12_2258_2.pdf"
 *   registryDisplayName(null,    2026-08-25 12:00 JST)    => "謄本_2026-08-25_1200.pdf"
 *   registryDisplayName("owner")                          => "謄本(所有者事項).pdf"
 *
 * ⚠**時刻(日本時間の時分)は1件だけの日も必ず付ける**(発注者決定 2026-12-13)。
 *   同じ日に2件目が来たときに1件目の名前が変わらないようにするため。
 * @param sameMinuteSeq 同じ対象・同じ種類・同じ分の中で何番目か(1始まり)。
 *   2以上のときだけ `_2` `_3` を付ける。数え方は registryNameSequences が唯一の決まり。
 */
export function registryDisplayName(
  certType?: string | null,
  createdAt?: Date | string | number | null,
  sameMinuteSeq?: number | null,
): string {
  const label = isAutoFetchedRegistry(certType)
    ? CERTIFICATE_LABELS[certType as RegistryCertificateType]
    : "";
  const dm = toJstDateMinute(createdAt);
  if (!dm) return `謄本${label}.pdf`;
  const seq =
    typeof sameMinuteSeq === "number" && Number.isInteger(sameMinuteSeq) && sameMinuteSeq >= 2
      ? `_${sameMinuteSeq}`
      : "";
  return `謄本${label}_${dm.date}_${dm.hhmm}${seq}.pdf`;
}

/** 同じ分の何番目かを数えるための1行(非PIIの材料だけ)。 */
export interface RegistryNameSeqRow {
  id: string;
  targetType: string;
  targetId: string;
  createdAt: Date | string | number;
  registryCertificateType?: string | null;
}

/** 名前の種類のまとまり。名前のラベルと同じ決まり(owner/all 以外は全部「種類なし」)。 */
function certGroupKey(certType?: string | null): string {
  return isAutoFetchedRegistry(certType) ? (certType as string) : "";
}

/** 同じ分の日本時間の境目 = UTC の分の境目(UTC+9 固定のため)。 */
export function minuteWindowUtc(value: Date | string | number): { gte: Date; lt: Date } | null {
  const d = toValidDate(value);
  if (!d) return null;
  const start = Math.floor(d.getTime() / MINUTE_MS) * MINUTE_MS;
  return { gte: new Date(start), lt: new Date(start + MINUTE_MS) };
}

/**
 * 「同じ分に2件以上あるとき何番目か」を数える**唯一の決まり**(1始まり)。
 *
 * まとまり = 同じ対象(targetType+targetId)・同じ名前の種類(全部事項/所有者事項/種類なし)・
 *   日本時間の同じ分。並びは登録日時(ミリ秒まで)の古い順、同じなら id の順。
 * ⚠**削除済み(ゴミ箱)の行も数に入れて渡す**こと。兄弟をゴミ箱へ入れる・戻すたびに
 *   残った謄本の名前が変わると、画面・ダウンロード・ゴミ箱で名前が食い違うため。
 * 登録日時が読めない行は数えない(名前に日付も付かないので番号も要らない)。
 */
export function registryNameSequences(
  rows: ReadonlyArray<RegistryNameSeqRow>,
): Map<string, number> {
  const groups = new Map<string, { id: string; ms: number }[]>();
  for (const r of rows) {
    const d = toValidDate(r.createdAt);
    if (!d) continue;
    const ms = d.getTime();
    const key = [
      r.targetType,
      r.targetId,
      certGroupKey(r.registryCertificateType),
      Math.floor(ms / MINUTE_MS),
    ].join("\u0000");
    const list = groups.get(key) ?? [];
    if (!list.some((x) => x.id === r.id)) list.push({ id: r.id, ms });
    groups.set(key, list);
  }
  const out = new Map<string, number>();
  for (const list of groups.values()) {
    list.sort((a, b) => a.ms - b.ms || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    list.forEach((x, i) => out.set(x.id, i + 1));
  }
  return out;
}

/**
 * `/uploads` が返す Content-Disposition の値。
 *
 * ⚠**保存名を決めるのは `<a download>` ではなくこのヘッダ**。同一オリジンでも
 *   Content-Disposition の filename が指定されていればブラウザはそちらを採用するため、
 *   画面側だけ名前を変えても手元に落ちるファイルは変わらない。
 *
 * 日本語名は RFC 5987 の `filename*` で渡し、`filename` には従来どおり ASCII の
 * フォールバックを残す(ヘッダに生の非ASCIIを置かない=文字化け・ヘッダ事故を避ける)。
 */
export function registryContentDisposition(args: {
  downloadIntent: boolean;
  certType?: string | null;
  createdAt?: Date | string | number | null;
  /** 同じ分の何番目か(registryNameSequences の値)。一覧と同じ名前にするため必ず渡す。 */
  sameMinuteSeq?: number | null;
}): string {
  if (!args.downloadIntent) return "inline";
  const name = registryDisplayName(args.certType, args.createdAt, args.sameMinuteSeq);
  return [
    "attachment",
    `filename="${REGISTRY_ASCII_FALLBACK_NAME}"`,
    `filename*=UTF-8''${encodeRfc5987(name)}`,
  ].join("; ");
}

/** RFC 5987 attr-char（ここに無い文字はすべて %XX にする＝許可リスト方式）。 */
const ATTR_CHAR = /[A-Za-z0-9!#$&+\-.^_`|~]/;

/**
 * RFC 5987 の ext-value 用の符号化。
 *
 * ⚠`encodeURIComponent` では**足りない**。あれは `( ) ! * ' ~` をそのまま残すが、
 *   RFC 5987 が許すのは attr-char（英数字と `!#$&+-.^_\`|~`）だけで、丸括弧は入っていない。
 *   「謄本(所有者事項)」の括弧が生のままヘッダに出ると、厳しめの実装で壊れ得る。
 *   許可した文字だけを通し、それ以外はすべてバイト単位で %XX にする。
 * ⚠他の添付の Content-Disposition(反響資料など)からも使う。符号化の決まりを写さない。
 */
export function encodeRfc5987(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let out = "";
  for (const b of bytes) {
    const c = String.fromCharCode(b);
    out += ATTR_CHAR.test(c)
      ? c
      : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/**
 * 謄本PDFを保存するときの generic なファイル名（全経路共通・非PII）。
 *
 * 以前は取得経路ごとに `registry-auto-<受付番号>.pdf` / `registry-recovered-<受付番号>.pdf`
 * とバラバラだった。受付番号は台帳と providerRequestId に残るため、ファイル名に
 * 持たせる必要はない。**画面に出す名前はこの値ではなく `registryDisplayName` が作る**。
 */
export const REGISTRY_STORED_FILE_NAME = "謄本.pdf";
