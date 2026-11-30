import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import {
  getApiSession,
  getUserPermissions,
  ApiError,
  handleApiError,
  apiResponse,
} from "@/lib/api-helpers";
import { hasPermission, hasExplicitWritePerm } from "@/lib/permissions";
import { createOwnerSchema } from "@/lib/validators";
import { prisma } from "@/lib/prisma";
import { writeAuditLog } from "@/lib/audit";
import { lockPropertyRow } from "@/lib/property-record-guard";
import { isPdfBuffer } from "@/lib/pdf-extract";
import { getStorage, validateFile, ALLOWED_ATTACHMENT_MIMES } from "@/lib/storage";
import { MAX_ATTACHMENT_BYTES, MAX_PDF_UPLOAD_BYTES, pdfTooLargeToAcceptMessage } from "@/lib/pdf-compress/policy";
import { fitPdfToLimit, reserveLargePdfSlot } from "@/lib/pdf-compress/fit";
import {
  assertImportJsonBodySize,
  assertImportMultipartBodySize,
} from "@/lib/import-body-size";
import { PROPERTY_TYPE_VALUES, OCCUPANCY_STATUS_LABELS } from "@/lib/property-types";
import {
  toFullWidth,
  normalizeExternalLinkKey,
} from "@/lib/paste-import/normalize";
import {
  REFERRAL_ATTACHMENT_TYPE,
  referralDisplayName,
} from "@/lib/attachments/referral-display-name";
import {
  normalizeBuildingName,
  normalizeUnitOnlyFields,
  supportsUnitFields,
  BUILDING_NAME_MAX_LENGTH,
  BUILDING_NAME_TOO_LONG_MESSAGE,
} from "@/lib/property-building-name";
import { customerAreaNoteLines } from "@/lib/paste-import/customer-area";
import { structuredFieldsFor } from "@/lib/paste-import/structured-fields";
import { introductionRouteForLeadSource } from "@/lib/paste-import/lead-source-route";
import { bulkAssessmentSiteForLeadSource } from "@/lib/bulk-assessment-site";
import { countPasteDuplicatesUnscoped, findSameContentProperties } from "@/lib/paste-import-duplicates";
import type { PropertyType, OccupancyStatus } from "@/generated/prisma";
import { phoneForStore } from "@/lib/phone-format-jp";
import { buildingChoiceSchema } from "@/lib/validators";
import { applyBuildingLink, writeBuildingLinkAudit } from "@/lib/building-link/apply";
import { AUTO_CHOICE } from "@/lib/building-link/resolve";
import {
  INQUIRER_NAME_TOO_LONG_MESSAGE,
  isInquirerNameTooLong,
  normalizeInquirerName,
} from "@/lib/inquirer-name";
// 画面が組み立てる側(composePasteOwnerNote)が同じ上限で切り詰めるので、正しく使えばここで断られない。
import { MAX_PASTE_OWNER_NOTE_LENGTH } from "@/lib/paste-import/paste-owner-note";

// ---------------------------------------------------------------------------
// 入力の検査（全体レビュー I-3）
//
// ⚠確認画面の欄は**全部が自由入力**で、人がその場で直す前提の画面。生の文字列を
//   そのまま Prisma に渡すと、Prisma 側の例外が handleApiError で
//   「サーバーエラーが発生しました」(500) に化け、**どの欄が悪いのか誰にも
//   分からない**まま入力内容が失われる。ここで欄の名前つきで 400 を返す。
// ---------------------------------------------------------------------------

/**
 * 面積として受け付ける形。
 * ⚠**桁数まで見る**。列は `Decimal(8, 2)`＝整数部6桁・小数部2桁が上限。
 *   桁数を見ないと、見出しの取り違えで日付「20250815」が面積欄に入ったまま
 *   ここを通り、PostgreSQL 側があふれて **I-3 で消したはずの汎用500に戻る**。
 */
const AREA_PATTERN = /^\d{1,6}(\.\d{1,2})?$/;

const PROPERTY_TYPE_SET = new Set<string>(PROPERTY_TYPE_VALUES);
/** 現況(OccupancyStatus)の許容値。表示ラベルの定義元と同じ集合を使う。 */
const OCCUPANCY_STATUS_SET = new Set<string>(Object.keys(OCCUPANCY_STATUS_LABELS));

/** 面積の検査。空欄は null（未入力は誤りではない）。 */
function parseAreaInput(raw: string | null | undefined, fieldLabel: string): string | null {
  const v = (raw ?? "").trim();
  if (v === "") return null;
  if (!AREA_PATTERN.test(v)) {
    throw new ApiError(
      400,
      `${fieldLabel}は数字だけで入力してください（例: 70 または 70.5）。単位や「約」は入れず、整数6桁・小数2桁までにしてください`,
      "BAD_REQUEST",
    );
  }
  return v;
}

/**
 * 土地面積・延床面積の検査。列は `Decimal(10, 2)`＝整数部8桁・小数部2桁が上限
 * (専有面積の Decimal(8,2) とは桁が違うので別の型を使う)。
 */
const WIDE_AREA_PATTERN = /^\d{1,8}(\.\d{1,2})?$/;
function parseWideAreaInput(raw: string | null | undefined, fieldLabel: string): string | null {
  const v = (raw ?? "").trim();
  if (v === "") return null;
  if (!WIDE_AREA_PATTERN.test(v)) {
    throw new ApiError(
      400,
      `${fieldLabel}は数字だけで入力してください（例: 90 または 90.5）。単位や「約」は入れず、整数8桁・小数2桁までにしてください`,
      "BAD_REQUEST",
    );
  }
  return v;
}

/** 築年の検査(西暦の整数)。範囲は通常の物件編集(updatePropertySchema)と同じ。 */
function parseBuiltYearInput(raw: string | number | null | undefined): number | null {
  const v = String(raw ?? "").trim();
  if (v === "") return null;
  const n = /^\d{4}$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < 1800 || n > 2200) {
    throw new ApiError(400, "築年は西暦の4桁で入力してください（例: 2018）", "BAD_REQUEST");
  }
  return n;
}

// ---------- POST /api/import/paste/commit ----------
// 「貼り付けて物件化」の確認画面で人が直した最終値を受け取り、物件・所有者・
// 紐付け・(あれば)添付を1つのトランザクションで確定する。
//
// リクエスト形式:
//   application/json    → CommitBody のみ(PDF なし)
//   multipart/form-data → data: CommitBody を JSON 文字列で・file: PDF(任意)
//                          (取込元の PDF をそのまま物件の添付として保存したい場合)
//
// ⚠この API は「貼った原文」を受け取らない・返さない・監査ログにも書かない。
//   確認画面は Task 7 の下書き(PasteDraft)を人が直した後の**確定値**だけを渡す。

interface CommitBody {
  property: {
    address: string;
    lotNumber: string | null;
    propertyType: string;
    buildingName: string | null;
    roomNo: string | null;
    exclusiveArea: string | null;
    layoutType: string | null;
    occupancyStatus: string | null;
    note: string | null;
    /**
     * 土地面積・延床面積(㎡)・築年(西暦)。Excel まとめ取込が送る(省略可・
     * 貼り付け画面は従来どおり備考へ畳んで送らない)。
     * ⚠区分マンションの延床面積・築年は棟の値が正(通常の物件編集と同じ)なので受け付けない。
     */
    landArea?: string | null;
    totalFloorArea?: string | null;
    builtYear?: string | number | null;
    /**
     * 問い合わせ者(反響の申込者の氏名=下書きの applicantName)。所有者の氏名とは別に残す
     * (ご所有者様名が別にあると所有者はそちらになるため)。省略可。
     * ⚠個人情報=所有者の氏名と同じ権限(owner:read+owner_name の書き込み)が要る。
     */
    inquirerName?: string | null;
  };
  owner: {
    name: string;
    nameKana: string | null;
    phone: string | null;
    email: string | null;
    currentAddress: string | null;
    /**
     * 所有者の備考。Excel の顧客管理表からのまとめ取込が、見込度・担当者・メモなど
     * **物件の備考へ入れてはいけない管理の情報**を入れる(owner_note の権限で守られる欄)。
     * 貼り付け画面は送らない(省略可)。
     */
    note?: string | null;
    /**
     * 貼り付け画面が自動で組み立てた所有者の備考(コメント・ご要望などの自由記述・2026-10-24)。省略可。
     * ⚠note と違い、owner_note を書けない人のときは**断らずに残さない**(取込そのものは止めない)。
     *   画面は権限を見ずに送るので、断ると今まで取り込めていた役割の取込がすべて止まる(問い合わせ者と同じ)。
     */
    importNote?: string | null;
  } | null;
  externalLinkKey: string | null;
  /** 確認画面で選んだ棟。省略=auto。形は入口で buildingChoiceSchema が検査する。 */
  buildingChoice?: unknown;
  /** 既存の所有者に紐付ける場合。指定があれば新規作成しない。 */
  linkExistingOwnerId?: string | null;
  /**
   * Excel まとめ取込が送る。同じ住所の物件・同じ名前の所有者が**確定の時点で**
   * 見つかったら作らずに 409(NEEDS_REVIEW)を返す(人が確かめる)。
   */
  requireNoDuplicates?: boolean;
  /**
   * 貼り付け画面で「別の依頼として登録する」にチェックを入れたときだけ true。
   * 査定ナンバーの無い依頼で、住所・建物名・部屋番号・所有者の名前がすべて同じ物件が
   * すでにあるとき、これが無ければ 409(SAME_CONTENT)で作らない(2026-11-15 発注者決定)。
   */
  confirmSameContent?: boolean;
  /**
   * どこから来た反響か(貼り付け=読み取った書式・Excel まとめ取込="excel_lead")。
   * 導入ルートと一括査定の会社に使う(査定サイト=一括査定・それ以外/省略=Web問い合わせ)。
   */
  leadSource?: unknown;
  /**
   * Excel まとめ取込の行を読み取った書式(URL 列の反響メール本文から見分けたもの・2026-11-30)。
   * leadSource が "excel_lead" のときだけ、一括査定の会社に使う。知らない値は会社なし(null)。
   */
  leadSourceProfile?: unknown;
  /**
   * 物件の担当者(ユーザーの id)。Excel まとめ取込が行ごとに送る(従業員の指摘⑨ 2026-10-25)。
   * 省略・null=担当者なし(今までどおり)。在籍中のユーザーでなければ断る。
   */
  assignedTo?: unknown;
}

const ASSIGNED_TO_FORMAT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * この口(貼り付け・まとめ取込)の確定を直列化する助言ロックの鍵
 * (外部キーの鍵と混ざらない固定文字列)。
 */
const COMMIT_LOCK_KEY = "paste-excel-bulk-commit";

/** 同じ内容の物件がすでにあるときの断り(確認のチェックで通せる)。 */
const SAME_CONTENT_MESSAGE =
  "住所・建物名・部屋番号・所有者の名前が同じ物件が、すでに登録されている可能性があります。同じ依頼をもう一度登録しようとしていないか確かめてください。別の依頼として登録するときは、チェックを入れてからもう一度押してください";

/**
 * JSON body の上限（この口専用）。
 * ⚠共有の既定値(64MB)は CSV/XLSX 取込の口に合わせた値で、**この口の実態とは
 *   桁が違う**(@codex PR#414 5巡目)。ここが受け取るのは確認画面で人が直した
 *   最終値だけ。ほとんどの欄は数十〜数百文字だが、**備考(note)は辞書に無かった
 *   見出しをまとめたもの**で、最悪 貼り付け全体(20万文字)に迫りうるため
 *   「数KB」にはできない。
 *   根拠: 20万文字 × 3バイト(日本語 UTF-8) = 600KB を実質の上限とみなし、
 *   異常な入力でも正規の登録を弾かない余裕を見て 2MB(下書き側の半分)。
 */
const MAX_COMMIT_JSON_BODY_BYTES = 2 * 1024 * 1024;

export async function POST(request: NextRequest) {
  let releaseSlot = () => {};
  try {
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);
    // ⚠取込系 route は例外なく import:write を先に要求する（全体レビュー I-1）。
    //   src/app/api/import/** の他の全 route と同じ順序・同じ文言に揃える。
    if (!hasPermission(perms, "import", "write")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }
    if (!hasPermission(perms, "property", "write")) {
      throw new ApiError(403, "物件を作る権限がありません", "FORBIDDEN");
    }

    let body: CommitBody;
    let pdfBuffer: Buffer | null = null;
    let pdfFileName = "paste-import.pdf";

    const contentType = request.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      // ⚠formData() は**ボディ全体をメモリに読み込む**。読み込んだ後で file.size を
      //   見ても、巨大なリクエストでメモリを食い潰せる(@codex PR#414 2巡目 P1)。
      //   registry-pdf-bulk と同じく Content-Length を**先に**見る。
      //   上限は自動圧縮の前に受け取ってよい大きさ(50MB)。8MB を超えた分は後で縮める。
      assertImportMultipartBodySize(request, MAX_PDF_UPLOAD_BYTES);
      // 圧縮が要るかもしれない大きさなら、本文を読む前に圧縮の席を取る(埋まっていれば 503)。
      releaseSlot = reserveLargePdfSlot(request);
      const form = await request.formData();
      const dataRaw = form.get("data");
      if (typeof dataRaw !== "string") {
        throw new ApiError(400, "登録データがありません", "BAD_REQUEST");
      }
      try {
        body = JSON.parse(dataRaw) as CommitBody;
      } catch {
        throw new ApiError(400, "登録データが不正な JSON です", "BAD_REQUEST");
      }

      const file = form.get("file");
      if (file && typeof file !== "string") {
        // ⚠案内文言と実際の上限を二重管理しない(Task 8 レビュー Minor)。
        //   受け取る上限は MAX_PDF_UPLOAD_BYTES、保存の上限は validateFile の MAX_FILE_SIZE
        //   (8MB を超えた分は下で自動圧縮する・2026-10-09)。
        if (file.size > MAX_PDF_UPLOAD_BYTES) {
          throw new ApiError(400, pdfTooLargeToAcceptMessage(), "BAD_REQUEST");
        }
        const buffer = Buffer.from(await file.arrayBuffer());
        if (!isPdfBuffer(buffer)) {
          throw new ApiError(400, "PDFファイルではありません", "BAD_REQUEST");
        }
        pdfBuffer = buffer;
        pdfFileName = file.name || pdfFileName;
      }
    } else {
      // ⚠request.json() でボディ全体をバッファする前に過大サイズを弾く
      //   (兄弟ルート /api/import/paste と同じ姿勢。Task 8 レビュー Important)。
      assertImportJsonBodySize(request, MAX_COMMIT_JSON_BODY_BYTES);
      body = (await request.json()) as CommitBody;
    }

    if (!body?.property?.address || body.property.address.trim() === "") {
      throw new ApiError(400, "住所がありません", "BAD_REQUEST");
    }
    // ⚠**黙って捨てない**(@codex PR#414 13巡目 ②)。`owner` を送ってきているのに
    //   氏名が空(または空白だけ)なら、これまでは
    //     ・`""`      → 所有者を作らず**物件だけ**が黙って出来る
    //     ・`"   "`   → **空名の所有者**が出来る
    //   という食い違いが起きていた。画面のガード(9巡目)頼みで、直叩きや古い画面から
    //   不整合データが入る。所有者なしにしたいなら `owner: null` を送る。
    if (body.owner !== null && body.owner !== undefined) {
      if ((body.owner.name ?? "").trim() === "") {
        throw new ApiError(400, "所有者の氏名を入力してください", "BAD_REQUEST");
      }
    }

    const wantsOwner = Boolean(body.owner?.name || body.linkExistingOwnerId);
    if (wantsOwner && !hasPermission(perms, "owner", "write")) {
      throw new ApiError(403, "所有者を作る権限がありません", "FORBIDDEN");
    }

    // ---- 項目ごとの書き込み権限（@codex PR#414 P1-1） ----
    // ⚠通常の所有者作成 (POST /api/owners) は、**値が入っている項目ごとに**
    //   owner_phone / owner_address / owner_email … の書き込み権限を
    //   hasExplicitWritePerm で確かめている。ここが素通しだと、管理者が
    //   「この担当者には電話を触らせない」と個別に設定していても
    //   **この画面からなら書けてしまう**（既存の制限の迂回路）。
    //   判定は自前で書かず、owners/route.ts と同じヘルパーを同じ形で使う。
    // ⚠owners 側は `value != null` で見るが、この route は値を
    //   `?.trim() || null` に畳んでから書く＝空文字は**何も書かない**。
    //   よって「空白を除いて中身がある」ものだけを対象にする（空欄で403にしない）。
    if (body.owner) {
      const ownerFieldWriteChecks: { value: string | null | undefined; resource: string; label: string }[] = [
        { value: body.owner.name, resource: "owner_name", label: "氏名" },
        { value: body.owner.nameKana, resource: "owner_name_kana", label: "フリガナ" },
        { value: body.owner.phone, resource: "owner_phone", label: "電話番号" },
        { value: body.owner.email, resource: "owner_email", label: "メールアドレス" },
        // ⚠現住所は登記上の住所と同じ機微度＝同じ権限で扱う(owners/route.ts と同じ)。
        { value: body.owner.currentAddress, resource: "owner_address", label: "現住所" },
        // ⚠備考も項目の1つ(owners/route.ts と同じ owner_note)。管理のメモには
        //   個人の事情が書かれるので、書けない人の経路にしない。
        { value: body.owner.note, resource: "owner_note", label: "備考" },
      ];
      for (const { value, resource, label } of ownerFieldWriteChecks) {
        if ((value ?? "").trim() !== "" && !hasExplicitWritePerm(perms, resource)) {
          throw new ApiError(403, `${label}を書き込む権限がありません`, "FORBIDDEN");
        }
      }

      // ---- メールアドレスの形式（@codex PR#414 3巡目 P2） ----
      // ⚠通常の所有者作成 (createOwnerSchema) は形式を弾いている。ここが無検証だと
      //   **通常のAPIでは作れない所有者をこの経路からは作れて**しまい、DMの送信先
      //   として使えないデータが静かに入る。
      // ⚠自前の正規表現は書かない。**同じスキーマの同じ欄**をそのまま使い、
      //   文言も向こう側の定義から取る(片方だけ直る食い違いを作らない)。
      // ⚠空文字・null は今までどおり「未入力」として通す(必須にはしない)。
      const emailInput = (body.owner.email ?? "").trim();
      if (emailInput !== "") {
        const parsed = createOwnerSchema.shape.email.safeParse(emailInput);
        if (!parsed.success) {
          throw new ApiError(
            400,
            parsed.error.issues[0]?.message ?? "メールアドレスの形式が正しくありません",
            "BAD_REQUEST",
          );
        }
      }
    }
    let pdfOriginalSize: number | null = null;
    if (pdfBuffer) {
      // ⚠反響PDFも「謄本以外の添付」なので、上限(8MB)を超えていれば自動で縮める
      //   (発注者決定 2026-10-09・原本は残さない)。縮めた後の実物で上限を確かめる。
      //   保存してよい上限は 20MB(発注者決定 2026-10-19・8MB まで縮まなくても保存する)。
      const fitted = await fitPdfToLimit(pdfBuffer);
      pdfBuffer = fitted.buffer;
      pdfOriginalSize = fitted.originalSize;
      const validationError = validateFile(
        pdfBuffer.length,
        "application/pdf",
        ALLOWED_ATTACHMENT_MIMES,
        MAX_ATTACHMENT_BYTES,
      );
      if (validationError) {
        throw new ApiError(400, validationError, "INVALID_FILE");
      }
    }

    const p = body.property;

    // ---- 問い合わせ者（反響の申込者の氏名・2026-10-24） ----
    // ⚠所有者の氏名と同じ個人情報。書けるのは読めて(owner:read)氏名を書ける(owner_name)人だけ
    //   (所有者の項目ごとの書き込み権限と同じ考え方)。
    // ⚠書けない人のときは**問い合わせ者だけ残さない**(取込そのものは止めない)。画面は権限を見ずに
    //   申込者の氏名を必ず送るので、ここで断ると、今まで取り込めていた役割の取込がすべて止まる(内部レビュー P2)。
    // ⚠長さは整えてから測る(切り詰めない)。
    if (typeof p.inquirerName !== "undefined" && p.inquirerName !== null && typeof p.inquirerName !== "string") {
      throw new ApiError(400, "問い合わせ者の形式が正しくありません", "BAD_REQUEST");
    }
    if (isInquirerNameTooLong(p.inquirerName)) {
      throw new ApiError(400, INQUIRER_NAME_TOO_LONG_MESSAGE, "BAD_REQUEST");
    }
    const canWriteInquirer = hasPermission(perms, "owner", "read") && hasExplicitWritePerm(perms, "owner_name");
    const inquirerName = canWriteInquirer ? normalizeInquirerName(p.inquirerName) : null;

    // ---- 所有者の備考へ自動で入れる自由記述（2026-10-24） ----
    // ⚠owner_note を書ける人のときだけ残す(書けない人は黙って残さない=取込は通す)。
    const importNoteInput = body.owner?.importNote;
    if (typeof importNoteInput !== "undefined" && importNoteInput !== null && typeof importNoteInput !== "string") {
      throw new ApiError(400, "所有者の備考の形式が正しくありません", "BAD_REQUEST");
    }
    if ((importNoteInput ?? "").length > MAX_PASTE_OWNER_NOTE_LENGTH) {
      throw new ApiError(400, `所有者の備考は${MAX_PASTE_OWNER_NOTE_LENGTH}文字までです`, "BAD_REQUEST");
    }
    const importOwnerNote = hasExplicitWritePerm(perms, "owner_note") ? importNoteInput?.trim() || null : null;

    // ---- 担当者（Excel まとめ取込で行ごとに決めた人・従業員の指摘⑨ 2026-10-25） ----
    // ⚠形の検査はここで(DB に渡す前)。在籍中かどうかは物件を作るトランザクションの中で確かめる。
    const assignedToInput = body.assignedTo ?? null;
    if (assignedToInput !== null && (typeof assignedToInput !== "string" || !ASSIGNED_TO_FORMAT.test(assignedToInput))) {
      throw new ApiError(400, "担当者の形式が正しくありません", "BAD_REQUEST");
    }
    const assignedToRequested = assignedToInput as string | null;

    // ---- 値の検査（全体レビュー I-3）。Prisma に渡す前に、欄の名前つきで断る ----
    const exclusiveArea = parseAreaInput(p.exclusiveArea, "専有面積");

    const propertyTypeInput = (p.propertyType ?? "").trim() || "unknown";
    if (!PROPERTY_TYPE_SET.has(propertyTypeInput)) {
      throw new ApiError(400, "物件種別が正しくありません。一覧から選び直してください", "BAD_REQUEST");
    }
    const propertyType = propertyTypeInput as PropertyType;

    const occupancyInput = (p.occupancyStatus ?? "").trim();
    if (occupancyInput !== "" && !OCCUPANCY_STATUS_SET.has(occupancyInput)) {
      throw new ApiError(400, "現況が正しくありません。一覧から選び直してください", "BAD_REQUEST");
    }
    const occupancyStatus = occupancyInput === "" ? null : (occupancyInput as OccupancyStatus);

    // ---- 物件名（建物名）（@codex PR#414 2巡目 P2） ----
    // ⚠**種別に合わないときは必ず null に落とす**。読み取った種別を人が土地や
    //   戸建に直すと画面から建物名の欄が消えるが、値は送られたままになる。
    //   保存すると**画面に出ないデータが DB に残り**、誰も直せないまま CSV 出力や
    //   DM 差込で初めて表に出る。判定は UI・通常の作成/更新と同じ純関数を通す
    //   (src/lib/property-building-name.ts。自前の判定を書かない)。
    // ⚠長さは「整えてから測って、超えていれば断る」(切り詰めない)。
    //   createPropertySchema と同じ上限・同じ文言。
    if ((p.buildingName ?? "").trim().length > BUILDING_NAME_MAX_LENGTH) {
      throw new ApiError(400, BUILDING_NAME_TOO_LONG_MESSAGE, "BAD_REQUEST");
    }
    const buildingName = normalizeBuildingName(propertyType, p.buildingName);

    // ---- 区分マンション専用の欄（@codex PR#414 10巡目） ----
    // ⚠**種別に合わない欄は null に落とす**。物件詳細はこれらを区分のときしか
    //   描かず、通常の編集画面(updatePropertySchema)にも無いので、
    //   種別を土地や戸建に直したのに保存されると**見えず直せないデータ**が残り、
    //   CSV 出力や DM 差込で初めて表に出る。
    // ⚠個別に3つ並べず、判定は1か所(normalizeUnitOnlyFields)に置く。
    //   区分専用の欄が増えたときは UNIT_ONLY_PROPERTY_FIELDS に足すだけで、
    //   この経路が自動的に守られる(走査テストで固定)。
    // ⚠専有面積はここでは欄に入れない(下の「面積は備考へ」)。
    const unitOnly = normalizeUnitOnlyFields(propertyType, {
      roomNo: p.roomNo?.trim() || null,
      exclusiveArea: null,
      layoutType: p.layoutType?.trim() || null,
      occupancyStatus,
    });

    // ---- 面積は備考へ(お客様の記載・2026-10-24/10-26 発注者決定) ----
    // ⚠取込で受け取った面積(専有・建物・土地・延床)は**どの欄にも入れず、物件の備考に1行ずつ残す**。
    //   査定の申込の面積は実際と違うことが多々あるため。種別に関係なく備考へ回すので、種別では断らない。
    //   形の検査(単位・桁あふれは 400)は残す=備考に変な値を書かない。
    const landArea = parseWideAreaInput(p.landArea, "土地面積");
    const totalFloorArea = parseWideAreaInput(p.totalFloorArea, "延床面積");
    const customerAreaLines = customerAreaNoteLines({
      isUnit: supportsUnitFields(propertyType),
      exclusiveArea,
      landArea,
      totalFloorArea,
    });

    // ---- 築年（@codex PR#456 3巡目） ----
    // ⚠**その種別の編集画面に出る欄だけ**受け付ける(@codex PR#456 4巡目)。
    //   土地の築年のように画面に出ない欄へ入れると、誰も見られず直せない。
    //   黙って捨てず、送られてきたら断る(呼び出し側が備考に残す)。
    //   規則は structuredFieldsFor(編集画面の salesFieldsFor と一致をテストで固定)。
    const builtYear = parseBuiltYearInput(p.builtYear);
    if (builtYear !== null && !structuredFieldsFor(propertyType).has("builtYear")) {
      throw new ApiError(400, "この物件種別では築年を物件の欄に入れられません", "BAD_REQUEST");
    }

    // 外部キー（査定ナンバー等）。
    // ⚠**ここで1回だけ正規化し、この先はすべてこの値を使う**
    //   （① 助言ロックの鍵 ② 重複ガードの findFirst ③ property.create に保存する値）。
    //   ⚠ロックの鍵が比較に使う鍵と一致していなければ、鍵がずれた瞬間に直列化が
    //   外れ、二重登録のガードが静かに無効になる。ロックと比較は同じ値でなければ
    //   意味がない。保存する値まで揃えることで「保存した値 == 検索する値 ==
    //   ロックの鍵」が常に成立する。
    //   正規化は既存の toHalfWidth + 前後の空白除去だけ（新しい正規化は増やさない）。
    //   査定ナンバーは元々半角ASCIIなので、実際に保存される文字列は変わらない。
    //   ⚠この route は画面以外からも呼べるので、下書き側(build-draft.ts)で
    //   正規化済みでも**ここでも必ず通す**。
    const choiceParsed = buildingChoiceSchema.optional().safeParse(body.buildingChoice);
    if (!choiceParsed.success) {
      throw new ApiError(400, "棟の選び方の形式が正しくありません", "BAD_REQUEST");
    }
    const buildingChoice = choiceParsed.data ?? AUTO_CHOICE;

    const externalLinkKey = normalizeExternalLinkKey(body.externalLinkKey);
    // ⚠**検索だけは全角形も見る**(@codex PR#414 2巡目 P2)。CSV取込
    //   (src/app/api/import/csv/route.ts) は externalLinkKey を**生値のまま**保存する
    //   ため、全角で入った既存行は正規化後の完全一致では見つからない。
    //   ⚠助言ロックの鍵は**正規化した値のまま**にする。自分たちが書く値は常に
    //   正規化されるので、直列化はそれで足りる(鍵を増やすと同じ案件が別の鍵で
    //   走り、直列化が外れる)。
    const externalLinkKeySearch =
      externalLinkKey === null
        ? null
        : Array.from(new Set([externalLinkKey, toFullWidth(externalLinkKey)]));
    // 既存の所有者へ紐付ける指定。空文字は「無い」と同じに畳む。
    const linkOwnerId = body.linkExistingOwnerId?.trim() || null;

    // PDF があるときだけ、物件 id を先に確定する。ストレージ保存(外部I/O)を
    // トランザクションの外で行うために、保存先キーへ埋め込む id が要る。
    // PDF が無ければ id は Prisma の既定(uuid)に任せる。
    const pregenPropertyId = pdfBuffer ? randomUUID() : null;

    // ⚠外部ストレージへの保存はトランザクションの外で行う(ロックを持つのは
    //   作成の一瞬だけ・attachment-create-parent-lock.test.ts のコメントと同じ型)。
    let uploadedUrl: string | null = null;
    // ⚠保存先の key を控える。トランザクションが失敗したら消すため
    //   (@codex PR#414 2巡目 P1・発注者判断で見送りを撤回)。
    let uploadedKey: string | null = null;
    if (pdfBuffer && pregenPropertyId) {
      const key = `properties/${pregenPropertyId}/paste-import/${Date.now()}-${randomUUID()}.pdf`;
      const uploaded = await getStorage().upload(pdfBuffer, {
        key,
        mimeType: "application/pdf",
        fileName: pdfFileName,
      });
      uploadedUrl = uploaded.url;
      // ⚠**要求した key ではなく、アダプタが返した最終的な保存先**を控える
      //   (@codex PR#414 4巡目)。server アダプタは実際に保存した key を返すため、
      //   要求と違う場所に保存された場合、要求した key で消しに行くと
      //   **存在しないパスを消して、実物のPDFは孤児のまま残る**。
      uploadedKey = uploaded.key;
    }

    // ⚠トランザクションが失敗したら、**先に保存した PDF を best-effort で消す**。
    //   放置すると Attachment 行を持たない孤児 PDF が storage に残る。孤児は
    //   自動お掃除(添付を辿る)の対象外なので**消えないまま溜まり続ける**うえ、
    //   中身は所有者の個人情報。容量の話ではなく個人情報の話なので見送れない。
    //   二重登録の 409 を新設したことで、この経路は普通に起きるようになった。
    // ⚠削除の失敗は握り潰す(登録の失敗を上書きして原因を隠さない)。
    let result;
    try {
      result = await prisma.$transaction(async (tx) => {
        // ---- この口の確定は**すべて1本のロックで直列化**する（@codex PR#456 4巡目 ①・13巡目） ----
        // ⚠まとめ取込は、ロックを取った**あとに**同じ住所・同じ名前を確かめて作る
        //   (先の確定はロックを放す前にコミット済み＝見える)。画面から「確認」と
        //   「登録」を別々に呼ぶと、その間に同じ人・同じ物件が作られても止められない。
        // ⚠**貼り付け画面の確定も同じロックを取る**(13巡目)。取らないと、まとめ取込の
        //   確認と作成の間に貼り付けの確定が割り込み、所有者・物件が二重にできる。
        //   (貼り付け画面は確認そのものはしない＝人が確認画面で候補を見て決めている。)
        // ⚠ロックの順序はどの経路も「この共通のロック → 外部キーのロック」
        //   (逆順で取る経路は無い＝待ちの輪ができない)。
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${COMMIT_LOCK_KEY})::bigint)`;
        // まとめ取込の確認そのものは、同じ外部キーの確認(409 DUPLICATE)の後で行う(下)。

        // ---- 二重登録を**サーバー側で**止める（全体レビュー Critical 1） ----
        // ⚠これまで重複判定は下書き route (/api/import/paste) にしか無く、確定側は
        //   externalLinkKey を無検査で書いていた。Property.externalLinkKey は
        //   @@index であって @@unique ではないため、二重登録を防いでいたのは
        //   画面のボタンの disabled だけだった。同じ査定依頼を2人が貼る／確認画面を
        //   開いたまま同僚が先に登録する、のどちらでも 200 で通り、物件・所有者・
        //   お手紙・有料の謄本取得がもう一式できてしまう。
        //
        // ⚠advisory lock は**省略しない**。素の findFirst だけでは足りない:
        //   READ COMMITTED では、待っている間に別トランザクションが確定させた行は
        //   **先に開始した文からは見えない**（#402 で実測済み）。同じキーの確定を
        //   advisory lock で直列化し、ロックを取った**あとに**存在を確かめる。
        //   xact lock はトランザクション終了時に自動解放される
        //   (src/app/api/import/reception-property/route.ts と同じ型)。
        if (externalLinkKey) {
          // ⚠**$executeRaw + ::bigint**。$queryRaw にしてはいけない。
          //   本番は driver adapter 構成(src/lib/prisma.ts の PrismaPg)で、
          //   $queryRaw は返却列の型 OID を必ず変換する。pg_advisory_xact_lock の
          //   戻り型は void(OID 2278)で変換先が無く、UnsupportedNativeDataType を
          //   投げる = 査定ナンバーのある登録が毎回500になり、このガードは一度も
          //   働かない。$executeRaw は行を返さないので列型の変換を通らない。
          //   (prisma を丸ごとモックするテストでは原理的に検出できない種類の穴。
          //    リポジトリ内の唯一の前例 reception-property/route.ts と同じ形に揃える。)
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${externalLinkKey})::bigint)`;
          const already = await tx.property.findFirst({
            where: { externalLinkKey: { in: externalLinkKeySearch }, isArchived: false },
            select: { id: true },
          });
          if (already) {
            throw new ApiError(409, "この案件は登録済みです", "DUPLICATE");
          }
        }

        // ---- まとめ取込: 同じ住所の物件・同じ名前の所有者(まとめ取込のロックの内側) ----
        // ⚠**見る人の権限・担当で絞らない**確認で止める(@codex PR#456 7巡目 ①)。
        //   画面向けの lookupPasteDuplicates は見えない相手を除くので、書き込みの
        //   判定に使うと担当外の物件と重なる物件がそのまま作られる。
        // ⚠**このトランザクションのクライアント(tx)で引く**(7巡目 ②)。ロックを
        //   持ったまま別の接続を取りに行くと、ロック待ちの取引が接続を使い切った
        //   ときに全員が止まる。
        if (body.requireNoDuplicates === true) {
          const dup = await countPasteDuplicatesUnscoped(tx, {
            address: p.address.trim(),
            lotNumber: p.lotNumber?.trim() || null,
            ownerName: body.owner?.name?.trim() || null,
          });
          // ⚠理由は**常に1つの同じ文言**(@codex PR#456 8巡目)。絞らずに数えた結果なので、
          //   「同じ住所の物件」「同じ名前の所有者」と言い分けると、担当外の物件や
          //   マスクされた所有者の存在を言い当てられる(検索オラクル)。中身は
          //   「貼り付けて物件化」の画面が、見る人の権限の範囲で見せる。
          if (dup.similarCount > 0 || dup.ownerCount > 0 || dup.truncated) {
            throw new ApiError(
              409,
              "既存のデータと重なる可能性があります。「貼り付けて物件化」で候補を確かめてから登録してください",
              "NEEDS_REVIEW",
            );
          }
        }

        // ---- 既存の所有者に紐付ける場合の確認（@codex PR#414 P1-2） ----
        // ⚠外部キー制約は「行が存在する」ことしか保証しない。アーカイブ済み
        //   （＝通常の検索から隠されている）所有者にも紐付けられてしまう。
        //   下書きを取ってから登録するまでの間にアーカイブされた場合も同じ。
        // ⚠既存の紐付けルート (POST /api/properties/[id]/owners) と**同じやり方**:
        //   トランザクション内で owner 行に updateMany を発行し isArchived=false を
        //   再確認しつつ PostgreSQL の行ロックを取る。archive 側の updateMany と
        //   競合したら片方が必ずロック待ちになり、後勝ち側が条件不一致で失敗する。
        // ⚠ロックの順序は **Owner → 物件親行 → 子行**（既存の書き込み規約）。
        //   この位置なら、後段の lockPropertyRow(添付用) より必ず先になる。
        //   物件を作る前に確かめるので、断ったときに無駄な行も作らない。
        if (linkOwnerId !== null) {
          const lockRes = await tx.owner.updateMany({
            where: { id: linkOwnerId, isArchived: false },
            data: { updatedAt: new Date() },
          });
          if (lockRes.count === 0) {
            throw new ApiError(
              409,
              "この所有者は使用できません（アーカイブ済み、または削除されています）",
              "OWNER_UNAVAILABLE",
            );
          }
        }

        // 担当者は在籍中のユーザーだけ(いない人・無効にした人は断る=黙って空にしない)。
        if (assignedToRequested !== null) {
          const assignee = await tx.user.findFirst({
            where: { id: assignedToRequested, isActive: true },
            select: { id: true },
          });
          if (!assignee) {
            throw new ApiError(400, "担当者が見つかりません（無効にした人かもしれません）。選び直してください", "BAD_REQUEST");
          }
        }

        // ---- 査定ナンバーの無い依頼: 同じ内容の物件があれば確認を挟む（2026-11-15 発注者決定） ----
        // ⚠**この確認は、ほかの検査(担当者など)をすべて済ませたあと・物件を作る直前に置く**。
        //   手前に置くと、わざと不正な担当者を付けて送るだけで「当たれば409・外れれば400」になり、
        //   物件を作らずに、同じ内容の物件があるかを探れてしまう(自動のセキュリティ点検 2026-11-15)。
        // ⚠査定ナンバーが無いと、上の「登録済み」の確認は働かない。同じ依頼を2回貼ると
        //   物件・所有者がもう一式できていた。住所(+地番)・建物名・部屋番号・所有者の名前が
        //   **すべて**同じ物件がすでにあるときは、画面で確認のチェックを入れた登録だけを通す。
        // ⚠止めきりにはしない。同じ方から後日あらためて届いた依頼を登録する道を残す。
        // ⚠**共通のロックの内側・このトランザクションのクライアントで・絞らずに**確かめる
        //   (2人が同時に貼っても2件目はここで止まる。担当外の物件が相手でも止まる)。
        // ⚠比べるのは**保存する値**(種別に合わない建物名・部屋番号は null に落としたあと)。
        // ⚠まとめ取込(requireNoDuplicates)は、同じ住所というだけで上で止めているので見ない。
        // ⚠文言は見つかった物件のことを言わない(担当外の物件・所有者の有無を言い当てさせない)。
        //   中身は、画面が見る人の権限の範囲で見せる。
        if (externalLinkKey === null && body.requireNoDuplicates !== true && body.confirmSameContent !== true) {
          const sameContentOwnerName =
            linkOwnerId !== null
              ? ((await tx.owner.findFirst({ where: { id: linkOwnerId }, select: { name: true } }))?.name ?? null)
              : (body.owner?.name?.trim() || null);
          const same = await findSameContentProperties(tx, {
            address: p.address.trim(),
            lotNumber: p.lotNumber?.trim() || null,
            buildingName,
            roomNo: unitOnly.roomNo,
            ownerName: sameContentOwnerName,
          });
          // 取りきれなかったとき(同じ名前の人の物件が同じ町に上限以上)も、確かめてもらう側に倒す。
          if (same.matches.length > 0 || same.truncated) {
            throw new ApiError(409, SAME_CONTENT_MESSAGE, "SAME_CONTENT");
          }
        }

        const property = await tx.property.create({
          data: {
            ...(pregenPropertyId ? { id: pregenPropertyId } : {}),
            address: p.address.trim(),
            lotNumber: p.lotNumber?.trim() || null,
            buildingName,
            propertyType,
            // 区分専用の欄(部屋番号・専有面積・間取り・現況)。種別に合わなければ
            // すべて null になっている。⚠**この展開より後に同じ欄を書かない**
            // (書くと正規化を上書きしてしまう)。
            ...unitOnly,
            externalLinkKey,
            builtYear,
            note: [p.note?.trim(), ...customerAreaLines].filter((v): v is string => !!v).join("\n") || null,
            inquirerName,
            introductionRoute: introductionRouteForLeadSource(body.leadSource),
            // 一括査定の会社(送り元の見分けで分かったときだけ・分からなければ null=2026-11-30 発注者)。
            bulkAssessmentSite: bulkAssessmentSiteForLeadSource(body.leadSource, body.leadSourceProfile),
            // 所有者からの反響(査定サイト・問い合わせ)で作る物件=最初から「所有者とやりとり中」
            // (案件ステータスの自動の切り替え・発注者決定 2026-10-20)。
            caseStatus: "contacting_owner",
            registryStatus: "unconfirmed",
            dmStatus: "hold",
            createdBy: session.id,
            assignedTo: assignedToRequested,
          },
        });

        let ownerId: string | null = linkOwnerId;
        let ownerCreated = false;
        if (ownerId === null && body.owner?.name) {
          const owner = await tx.owner.create({
            data: {
              name: body.owner.name.trim(),
              nameKana: body.owner.nameKana?.trim() || null,
              // 画面と同じ規則でそろえる(数字だけならハイフンを入れる・手の区切りは残す)。
              phone: phoneForStore(body.owner.phone),
              email: body.owner.email?.trim() || null,
              // ⚠反響フォームの住所は本人の連絡先住所であり、登記上の住所とは
              //   限らない。address(登記上住所)は空のままにする(設計書 §7・
              //   発注者承認 2026-08-26)。address キー自体を書かない。
              currentAddress: body.owner.currentAddress?.trim() || null,
              // 手で送られた備考(Excel)と、自動で組み立てた備考(貼り付け)を1つの欄にまとめる。
              note: [body.owner.note?.trim(), importOwnerNote].filter((v): v is string => !!v).join("\n") || null,
            },
          });
          ownerId = owner.id;
          ownerCreated = true;
        }

        if (ownerId !== null) {
          await tx.propertyOwner.create({
            data: { propertyId: property.id, ownerId },
          });
        }

        let attachmentId: string | null = null;
        if (pdfBuffer && uploadedUrl) {
          // ⚠添付は親の物件行を FOR UPDATE した同一tx内で作る(リポジトリ全体の
          //   規約。src/lib/__tests__/attachment-create-parent-lock.test.ts が
          //   走査で固定している)。この行は同じ tx で今作ったばかりで他 tx から
          //   はまだ見えないが、経路の型を全箇所で揃えるためロックは省略しない。
          await lockPropertyRow(tx, property.id);
          const attachment = await tx.attachment.create({
            data: {
              targetType: "property",
              targetId: property.id,
              propertyId: property.id,
              // ⚠**"general" にしない**(@codex PR#414 16巡目 ①)。反響PDFには
              //   所有者の氏名・住所・電話・メールが入っている。general のままだと
              //   **物件を読めるだけの利用者全員が原本を開ける**＝所有者マスクの
              //   迂回路になる。referral は uploads-authorization で owner:read を
              //   AND で要求する(謄本 registry と同じ構造)。
              type: REFERRAL_ATTACHMENT_TYPE,
              // ⚠元のファイル名を使わない。「佐藤花子様査定依頼.pdf」のように
              //   名前自体が個人情報を含み得る(添付一覧・検索・ゴミ箱に出る)。
              fileName: referralDisplayName(new Date()),
              fileUrl: uploadedUrl,
              fileSize: pdfBuffer.length,
              originalSize: pdfOriginalSize,
              mimeType: "application/pdf",
              uploadedBy: session.id,
            },
            select: { id: true },
          });
          attachmentId = attachment.id;
        }

        // 棟へのつなぎは**最後**に行う(ロック順: この口のロック → 外部キー → 所有者 → 物件 → 棟の順番待ち)。
        const buildingLink = await applyBuildingLink(tx, {
          propertyId: property.id,
          propertyType,
          buildingName,
          address: p.address.trim(),
          buildingNumber: null,
          choice: buildingChoice,
          currentBuildingId: null,
          userId: session.id,
        });

        return { propertyId: property.id, ownerId, ownerCreated, attachmentId, buildingLink };
      });
    } catch (txError) {
      if (uploadedKey !== null) {
        try {
          await getStorage().delete(uploadedKey);
        } catch {
          // 消せなくても、登録が失敗したことのほうを利用者に返す。
        }
      }
      throw txError;
    }

    // ⚠監査ログに原文・氏名・電話・メール・住所を入れない。出してよいのは
    //   固定文字列と id・件数のみ(社内の恒久ルール「ログに外部由来の文字を
    //   出すときは許可リスト」)。
    await writeAuditLog({
      userId: session.id,
      action: "paste_import_property_create",
      // ⚠**"properties"（複数形）**。本番の audit_logs は properties が1,334件・
      //   property は0件で、単数形にすると管理画面で「物件」を絞ったときに
      //   **この機能の記録だけが漏れる**(@codex PR#414 4巡目)。
      targetTable: "properties",
      targetId: result.propertyId,
      detail: {
        ownerCreated: result.ownerCreated,
        ownerLinked: result.ownerId !== null,
        attachmentCreated: result.attachmentId !== null,
        hasExternalKey: externalLinkKey !== null,
        // 問い合わせ者を残したか(有無だけ・氏名は入れない)。
        inquirerSaved: inquirerName !== null,
        // 自由記述を所有者の備考に残したか(有無だけ・中身は入れない)。
        commentNoteSaved: result.ownerCreated && importOwnerNote !== null,
        // 担当者を付けたか(有無だけ)。
        assigneeSet: assignedToRequested !== null,
      },
    });

    await writeBuildingLinkAudit(session.id, result.propertyId, result.buildingLink);

    return apiResponse({
      propertyId: result.propertyId,
      ownerId: result.ownerId,
      buildingLink: result.buildingLink,
    });
  } catch (error) {
    return handleApiError(error);
  } finally {
    releaseSlot();
  }
}
