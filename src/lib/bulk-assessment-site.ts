/**
 * 一括査定の会社(どの査定サイトから入った反響か・2026-11-30 発注者)。純関数のみ。
 *
 * - 取り込みのとき: 送り元の見分け(detectSourceProfile)の結果 → 会社。見分けられなかったものは null。
 * - 物件の編集のとき: 導入ルートが「一括査定」の物件にだけ入る。一括査定以外に変えたら空にする。
 * - 既にある物件に入れるとき(scripts/bulk-assessment-site-backfill.ts): 取り込みで物件に残した
 *   見出しの行・査定ナンバーから、**確実に分かるものだけ**。
 *
 * ⚠推測で埋めない。分からないものは null のまま(人が物件の詳細で選ぶ)。
 * ⚠ Prisma / next を import しない(純関数)。
 */
import {
  BULK_ASSESSMENT_SITES,
  BULK_ASSESSMENT_SITE_VALUES,
  type BulkAssessmentSiteValue,
} from "@/lib/property-types";
import { introductionRouteForLeadSource } from "@/lib/paste-import/lead-source-route";
import type { SourceProfileId } from "@/lib/paste-import/source-profiles";

/** 導入ルート「一括査定」の値。 */
export const BULK_ASSESSMENT_ROUTE = "bulk_assessment";

export function isBulkAssessmentSiteValue(v: unknown): v is BulkAssessmentSiteValue {
  return typeof v === "string" && (BULK_ASSESSMENT_SITE_VALUES as readonly string[]).includes(v);
}

/** 送り元の書式 → 会社。ここに無い書式(generic など)は null。 */
const SITE_BY_PROFILE: Partial<Record<SourceProfileId, BulkAssessmentSiteValue>> = {
  home4u_assessment: "home4u",
  home4u_vacant_house: "home4u",
  takauru_assessment: "takauru",
  ieyi_assessment: "ieyi",
};

/**
 * 取り込み(貼り付けて物件化・Excel まとめ取込)で物件に入れる会社。
 *
 * @param leadSource        登録APIの leadSource(貼り付け=読み取った書式・Excel="excel_lead")
 * @param leadSourceProfile Excel の行を読み取った書式(URL 列の反響メール本文から見分けたもの)。
 *                          Excel のときだけ見る。貼り付けは leadSource そのものが書式。
 *
 * ⚠導入ルートが一括査定にならない取り込みには入れない(generic=Web問い合わせ)。
 * ⚠Excel はシート名を見ない(人が付けた名前=推測になる)。本文の見出しで分からない行は null。
 */
export function bulkAssessmentSiteForLeadSource(
  leadSource: unknown,
  leadSourceProfile?: unknown,
): BulkAssessmentSiteValue | null {
  if (introductionRouteForLeadSource(leadSource) !== BULK_ASSESSMENT_ROUTE) return null;
  const profile = leadSource === "excel_lead" ? leadSourceProfile : leadSource;
  if (typeof profile !== "string" || !Object.prototype.hasOwnProperty.call(SITE_BY_PROFILE, profile)) {
    return null;
  }
  return SITE_BY_PROFILE[profile as SourceProfileId] ?? null;
}

export type BulkAssessmentSitePatchResult =
  | { ok: true; /** undefined=この欄は書かない */ value: BulkAssessmentSiteValue | null | undefined }
  | { ok: false; message: string };

export const SITE_NEEDS_BULK_ROUTE_MESSAGE =
  "一括査定の会社は、導入ルートが「一括査定」のときだけ選べます";

/**
 * 物件の更新で、一括査定の会社の欄をどう書くか。
 *
 * - 送られた会社は、更新後の導入ルートが一括査定のときだけ受け付ける(それ以外は断る)。
 * - 導入ルートが一括査定以外になったら(会社が送られていなくても)空にする。
 * - どちらも送られていなければ書かない。
 *
 * @param current 今の物件の値(ロックした行から読んだもの)
 * @param patch   送られた値。キーが無い(undefined)=変えない
 */
export function planBulkAssessmentSitePatch(
  current: { introductionRoute: string | null; bulkAssessmentSite: string | null },
  patch: { introductionRoute?: string | null; bulkAssessmentSite?: string | null },
): BulkAssessmentSitePatchResult {
  const nextRoute = patch.introductionRoute !== undefined ? patch.introductionRoute : current.introductionRoute;
  const isBulk = nextRoute === BULK_ASSESSMENT_ROUTE;
  if (patch.bulkAssessmentSite !== undefined && patch.bulkAssessmentSite !== null) {
    if (!isBulk) return { ok: false, message: SITE_NEEDS_BULK_ROUTE_MESSAGE };
    if (!isBulkAssessmentSiteValue(patch.bulkAssessmentSite)) {
      return { ok: false, message: "一括査定の会社の値が正しくありません" };
    }
    return { ok: true, value: patch.bulkAssessmentSite };
  }
  if (patch.bulkAssessmentSite === null) return { ok: true, value: null };
  if (!isBulk && current.bulkAssessmentSite !== null) return { ok: true, value: null };
  return { ok: true, value: undefined };
}

// ---------------------------------------------------------------------------
// 物件一覧の絞り込み
// ---------------------------------------------------------------------------

/** 絞り込みの値: 会社の値 + none(不明=空)。 */
export const BULK_ASSESSMENT_SITE_FILTER_VALUES = [...BULK_ASSESSMENT_SITE_VALUES, "none"] as const;
export type BulkAssessmentSiteFilter = (typeof BULK_ASSESSMENT_SITE_FILTER_VALUES)[number];

export const BULK_ASSESSMENT_SITE_NONE_LABEL = "不明";

/** 物件一覧の絞り込みの選択肢(会社 + 不明)。 */
export const BULK_ASSESSMENT_SITE_FILTER_OPTIONS: { value: BulkAssessmentSiteFilter; label: string }[] = [
  ...BULK_ASSESSMENT_SITES.map((s) => ({ value: s.value as BulkAssessmentSiteFilter, label: s.label })),
  { value: "none", label: BULK_ASSESSMENT_SITE_NONE_LABEL },
];

/**
 * 絞り込みの条件。会社=その値。不明(none)=**導入ルートが一括査定で**会社が空の物件
 * (空だけで絞ると一括査定でない物件まで「不明」に出てしまう)。
 */
export function bulkAssessmentSiteWhere(
  filter: BulkAssessmentSiteFilter,
): { bulkAssessmentSite: string | null; introductionRoute?: string } {
  return filter === "none"
    ? { introductionRoute: BULK_ASSESSMENT_ROUTE, bulkAssessmentSite: null }
    : { bulkAssessmentSite: filter };
}

// ---------------------------------------------------------------------------
// 既にある物件の判定(scripts/bulk-assessment-site-backfill.ts)
// ---------------------------------------------------------------------------

/** 見出しの比較用(全角→半角・空白を落とす)。 */
function compact(s: string): string {
  return s.normalize("NFKC").replace(/\s/g, "");
}

/** 備考の行のうち、「見出し:」で始まる行の見出し(空白を落としたもの)。 */
function noteLabels(note: string): Set<string> {
  const out = new Set<string>();
  for (const raw of note.split(/\r\n|\r|\n/)) {
    const line = compact(raw);
    const i = line.indexOf(":");
    if (i > 0) out.add(line.slice(0, i));
  }
  return out;
}

/**
 * HOME4U の査定ナンバーの形(反響番号の欄に入る・実物の書式2つ=メールと表で確認)。
 * `SA` + 年月4桁 + `-` + 数字。⚠他社: タカウル・イエイは番号なし、Excel の補いの鍵は `xlsx-…`。
 */
const HOME4U_ASSESSMENT_NUMBER = /^SA\d{4}-\d{5,}$/;

/** イエイに固有の見出し(取り込みで物件の備考に「見出し: 値」で残る)。2つ以上あるときだけ。 */
const IEYI_NOTE_LABELS = ["査定種別", "ご名義", "ご依頼理由"];
/** タカウルに固有の見出し。 */
const TAKAURU_NOTE_LABELS = ["マンションレビューを見る", "不動産会社からのご希望連絡先"];

/**
 * 取り込みで物件に残した内容から、一括査定の会社を見分ける。確実に分かるものだけ。
 * 2社以上に当たる・どれにも当たらないときは null。
 */
export function detectBulkAssessmentSiteFromStored(stored: {
  note: string | null;
  externalLinkKey: string | null;
}): BulkAssessmentSiteValue | null {
  const note = stored.note ?? "";
  const labels = noteLabels(note);
  const hits = new Set<BulkAssessmentSiteValue>();

  const key = stored.externalLinkKey ? compact(stored.externalLinkKey) : "";
  if (HOME4U_ASSESSMENT_NUMBER.test(key) || labels.has("査定ナンバー") || labels.has("空き家所有者との関係性")) {
    hits.add("home4u");
  }
  if (TAKAURU_NOTE_LABELS.some((l) => labels.has(l)) || compact(note).toLowerCase().includes("mansion-review.jp")) {
    hits.add("takauru");
  }
  if (IEYI_NOTE_LABELS.filter((l) => labels.has(l)).length >= 2) hits.add("ieyi");

  return hits.size === 1 ? [...hits][0] : null;
}
