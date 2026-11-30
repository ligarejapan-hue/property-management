/**
 * 書類の「段階」と「種類」の自動判別(純関数・DB も外部も触らない)。
 *
 * 発注者の要望(2026-10-23)「契約関係書類と決済関係書類の自動整理」。
 * 設計: docs/superpowers/specs/2026-10-23-doc-auto-organize-design.md
 *
 * 判別の順: ①ファイル名 → ②本文(PDF の抽出文字)の先頭 3,000 文字。
 * 見出し域(先頭 400 文字)で見つかれば high、それより後ろなら low。
 * ⚠「推測で埋めない」= どれにも当たらなければ null(=その他)。人が直せる。
 */

/**
 * 段階(フォルダ)。並びは発注者決定(2026-10-23 夜): ①調査資料等 ②管理関係 ③契約関係 ④決済関係
 * ⑤賃貸関係(現況が賃貸中のときだけ出す)・本人確認は番号なしで最後。
 * ⚠`pre_contract` の code は最初の版(「契約前」)のまま=DB の doc_stage に入っている値を変えないため。
 */
export const DOC_STAGES = [
  { code: "pre_contract", label: "調査資料等", short: "①" },
  { code: "management", label: "管理関係", short: "②" },
  { code: "contract", label: "契約関係", short: "③" },
  { code: "settlement", label: "決済関係", short: "④" },
  { code: "rental", label: "賃貸関係", short: "⑤" },
  { code: "identity", label: "本人確認", short: "" },
] as const;

/** 現況が賃貸中(occupancyStatus="rented")のときだけ、空でも出す段階。 */
export const RENTAL_STAGE: DocStageCode = "rental";

export type DocStageCode = (typeof DOC_STAGES)[number]["code"];

export interface DocKind {
  code: string;
  label: string;
  stage: DocStageCode;
  /** 比べる形(normalizeForMatch 済み)の語。1つでも含めば候補。 */
  keywords: readonly string[];
}

/**
 * 種類の表。語はドライブに今あるファイル名(売買契約書・重要事項説明書・媒介契約書・
 * 付帯設備表・物件状況告知書・重要事項調査報告書・決済ご案内・精算金・取引完了確認書・
 * 領収書・区分所有者変更届・口座振替依頼書)を下敷きにしている。
 * ⚠「重要事項調査報告書」と「重要事項説明書」は別の種類。語は必ず全体で持つ。
 * ⚠領収書は表に入れず、下の RECEIPT_* で手付/残代金に振り分ける。
 */
export const DOC_KINDS: readonly DocKind[] = [
  // ① 調査資料等
  { code: "brokerage_agreement", label: "媒介契約書", stage: "pre_contract", keywords: ["媒介契約", "専任媒介", "一般媒介"] },
  { code: "appraisal_report", label: "査定書・査定報告書", stage: "pre_contract", keywords: ["査定報告", "査定書"] },
  // 測量図は「測量関係資料」へ分けた(2026-11-25 発注者)。code は今のまま(DB の値を変えない)。
  { code: "drawings", label: "公図・建物図面", stage: "pre_contract", keywords: ["公図", "建物図面", "各階平面図", "間取図", "間取り図"] },
  // ↓ 2026-11-25 発注者「添付ファイルの種類が足りていない」で足した種類。
  { code: "survey_docs", label: "測量関係資料", stage: "pre_contract", keywords: ["測量図", "地積測量", "確定測量", "現況測量", "境界確認", "境界確定", "筆界確認"] },
  // ⚠「建築確認台帳記載事項証明」は台帳記載事項証明=素の「建築確認」は語にしない。
  { code: "building_permit", label: "建築確認・検査済証", stage: "pre_contract", keywords: ["確認済証", "検査済証", "建築確認申請", "建築計画概要書"] },
  { code: "building_plan", label: "建築プラン(土地)", stage: "pre_contract", keywords: ["建築プラン", "参考プラン", "プラン図"] },
  { code: "sales_sheet", label: "販売図面", stage: "pre_contract", keywords: ["販売図面", "マイソク"] },
  { code: "estimate", label: "各種見積もり", stage: "pre_contract", keywords: ["見積書", "御見積", "お見積", "見積り", "見積もり"] },
  // ⚠「固定資産(土地・家屋)関係証明書」(評価証明の東京都の書式)は「評価証明」の語を持たない。
  { code: "tax_certificate", label: "評価証明・公課証明", stage: "pre_contract", keywords: ["評価証明", "公課証明", "固定資産評価", "名寄帳", "固定資産(土地", "家屋)関係証明"] },
  // まとめてある PDF の中身として届く書類(2026-10-28 発注者依頼・物件概要書 藤和氷川台コープ710)。
  { code: "property_summary", label: "物件概要書", stage: "pre_contract", keywords: ["物件概要書"] },
  { code: "map_zoning", label: "地図・用途地域", stage: "pre_contract", keywords: ["用途地域図", "住宅地図", "案内図", "地図データ", "zenrin"] },
  { code: "brochure", label: "パンフレット", stage: "pre_contract", keywords: ["パンフレット", "分譲時のカタログ", "仕上表"] },
  // ⚠1枚目は題が読めないことがある(建築敷地の地名地番の欄が先頭)。
  { code: "ledger_certificate", label: "台帳記載事項証明", stage: "pre_contract", keywords: ["台帳記載事項証明", "記載事項証明", "建築敷地地名地番"] },
  // 分ける前の1冊(元のファイル)。語は持たない=自動では当てない(分けて保存したときだけ付く)。
  { code: "bundle_original", label: "まとめてあるPDF(元のファイル)", stage: "pre_contract", keywords: [] },
  // 請求書・領収書(2026-11-30 発注者)。語は持たない=人が選ぶだけ(今の自動の振り分けを変えない)。
  { code: "invoice_pre_contract", label: "請求書", stage: "pre_contract", keywords: [] },
  { code: "receipt_pre_contract", label: "領収書", stage: "pre_contract", keywords: [] },
  // ② 管理関係(区分マンションの管理組合・管理会社の書類)
  { code: "mgmt_report", label: "重要事項調査報告書", stage: "management", keywords: ["重要事項調査報告書", "管理に係る重要事項"] },
  { code: "bylaws", label: "管理規約・使用細則", stage: "management", keywords: ["管理規約", "使用細則"] },
  { code: "repair_plan", label: "長期修繕計画", stage: "management", keywords: ["長期修繕計画", "修繕計画"] },
  { code: "assembly_minutes", label: "総会・理事会の議事録", stage: "management", keywords: ["総会議事録", "理事会議事録", "議事録"] },
  { code: "mgmt_fees", label: "管理費・修繕積立金の通知", stage: "management", keywords: ["管理費等", "管理費・修繕積立金", "修繕積立金"] },
  // 請求書・領収書(2026-11-30 発注者)。語は持たない=人が選ぶだけ(今の自動の振り分けを変えない)。
  { code: "invoice_management", label: "請求書", stage: "management", keywords: [] },
  { code: "receipt_management", label: "領収書", stage: "management", keywords: [] },
  // ③ 契約関係
  { code: "sales_contract", label: "売買契約書", stage: "contract", keywords: ["売買契約書", "不動産売買契約"] },
  { code: "disclosure", label: "重要事項説明書", stage: "contract", keywords: ["重要事項説明書", "重説"] },
  { code: "fixtures_list", label: "付帯設備表", stage: "contract", keywords: ["付帯設備表", "設備表"] },
  { code: "condition_report", label: "物件状況告知書", stage: "contract", keywords: ["物件状況告知書", "物件状況報告書", "告知書"] },
  { code: "deposit_receipt", label: "手付金 領収書・預り証", stage: "contract", keywords: [] },
  { code: "purchase_application", label: "購入申込書", stage: "contract", keywords: ["購入申込", "買付証明", "買付申込", "購入申し込み"] },
  // 「更新の覚書」(賃貸)は語が先に当たる・refineHit で直す。ここは売買などのそのほかの覚書。
  { code: "memorandum", label: "覚書", stage: "contract", keywords: ["覚書"] },
  { code: "construction_docs", label: "工事関係書類", stage: "contract", keywords: ["工事請負契約", "工事契約書", "工事完了", "工事内容", "施工図", "工事工程"] },
  // 請求書・領収書(2026-11-30 発注者)。語は持たない=人が選ぶだけ(今の自動の振り分けを変えない)。
  { code: "invoice_contract", label: "請求書", stage: "contract", keywords: [] },
  // ④ 決済関係
  { code: "settlement_notice", label: "決済のご案内", stage: "settlement", keywords: ["決済ご案内", "決済のご案内", "決済案内"] },
  { code: "settlement_statement", label: "精算書", stage: "settlement", keywords: ["精算書", "精算金", "残金精算", "固定資産税精算"] },
  { code: "settlement_receipt", label: "領収書(残代金・仲介手数料)", stage: "settlement", keywords: [] },
  { code: "completion_confirmation", label: "取引完了確認書", stage: "settlement", keywords: ["取引完了確認"] },
  // 区分マンション以外の「所有者変更届」も入れる(2026-11-25 発注者)。
  { code: "owner_change_forms", label: "所有者変更届・口座振替依頼書", stage: "settlement", keywords: ["区分所有者変更", "所有者変更届", "口座振替", "自動振込"] },
  { code: "key_handover", label: "鍵・引渡し関係", stage: "settlement", keywords: ["鍵引渡", "引渡確認", "引き渡し確認", "鍵の引"] },
  { code: "registration_docs", label: "登記関係書類", stage: "settlement", keywords: ["登記識別情報", "権利証", "登記済証", "登記申請", "登記原因証明", "抵当権抹消", "抹消書類", "登記委任状"] },
  // 手付・残代金・仲介手数料のどれでもない領収書(人が選ぶ・語では当てない=今の振り分けを変えない)。
  { code: "receipt_other", label: "領収書(その他)", stage: "settlement", keywords: [] },
  // 請求書・領収書(2026-11-30 発注者)。語は持たない=人が選ぶだけ(今の自動の振り分けを変えない)。
  { code: "invoice_settlement", label: "請求書", stage: "settlement", keywords: [] },
  // ⑤ 賃貸関係(現況が賃貸中の物件)
  { code: "lease_contract", label: "賃貸借契約書", stage: "rental", keywords: ["賃貸借契約", "賃貸契約", "定期借家契約"] },
  { code: "rent_roll", label: "レントロール", stage: "rental", keywords: ["レントロール", "賃料一覧", "家賃一覧", "rentroll"] },
  { code: "pm_agreement", label: "管理委託契約書(賃貸)", stage: "rental", keywords: ["管理委託契約", "賃貸管理契約", "サブリース契約"] },
  { code: "tenant_info", label: "入居者(賃借人)の情報", stage: "rental", keywords: ["入居者情報", "賃借人情報", "入居者一覧", "入居者"] },
  { code: "security_deposit", label: "敷金・保証金", stage: "rental", keywords: ["敷金", "保証金"] },
  { code: "renewal_memo", label: "更新の覚書", stage: "rental", keywords: ["更新に関する覚書", "更新覚書", "契約更新"] },
  { code: "termination_notice", label: "解約通知", stage: "rental", keywords: ["解約通知", "解約予告", "退去届", "退去通知"] },
  { code: "owner_change_notice", label: "所有者変更通知(入居者あて)", stage: "rental", keywords: ["所有者変更通知", "所有者変更のお知らせ", "オーナー変更", "貸主変更", "賃貸人変更"] },
  // 請求書・領収書(2026-11-30 発注者)。語は持たない=人が選ぶだけ(今の自動の振り分けを変えない)。
  { code: "invoice_rental", label: "請求書", stage: "rental", keywords: [] },
  { code: "receipt_rental", label: "領収書", stage: "rental", keywords: [] },
  // 本人確認(番号なし・最後)
  // 印鑑証明・住民票も同じ種類(所有者の個人情報=同じ守り。お客様の提出でも同じ種類で受けている・2026-11-25)。
  { code: "identity_document", label: "本人確認書類・印鑑証明・住民票", stage: "identity", keywords: ["運転免許", "マイナンバー", "在留カード", "本人確認", "パスポート", "健康保険証", "印鑑証明", "印鑑登録証明", "住民票"] },
];

/** 本人確認書類(開ける人を絞る種類・uploads-authorization の OWNER_PII_DOC_KINDS と同じ値)。 */
const IDENTITY_KIND = "identity_document";

/** 領収書・預り証のしるし。見つかったら手付/残代金の文脈で振り分ける。 */
const RECEIPT_MARKERS = ["領収書", "領収証", "預り証"] as const;
const DEPOSIT_CONTEXT = ["手付"] as const;
/** 敷金・保証金の預り証は売買の領収書ではない(⑤賃貸関係の「敷金・保証金」に回す)。 */
const RENTAL_DEPOSIT_CONTEXT = ["敷金", "保証金"] as const;
const SETTLEMENT_CONTEXT = ["残代金", "残金", "仲介手数料", "精算"] as const;

/** 本文はここまでしか見ない(1ページ目相当)。 */
export const TEXT_SCAN_LIMIT = 3000;
/** 見出し域。ここで見つかれば high。 */
export const HEADING_ZONE = 400;

export type DocConfidence = "high" | "low" | "manual";

export interface DocClassification {
  kind: string;
  stage: DocStageCode;
  confidence: Exclude<DocConfidence, "manual">;
}

/** 比べる形: NFKC → 空白除去 → 小文字。保存には使わない。 */
export function normalizeForMatch(s: string): string {
  return s.normalize("NFKC").replace(/[\s　]/g, "").toLowerCase();
}

export function docKindByCode(code: string | null | undefined): DocKind | null {
  if (!code) return null;
  return DOC_KINDS.find((k) => k.code === code) ?? null;
}

export function docStageOfKind(code: string | null | undefined): DocStageCode | null {
  return docKindByCode(code)?.stage ?? null;
}

export function docStageLabel(stage: string | null | undefined): string {
  return DOC_STAGES.find((s) => s.code === stage)?.label ?? "その他";
}

interface Hit {
  kind: string;
  position: number;
  /** 名前だけの「領収書」のように、文脈が無くて仮に決めたもの。 */
  tentative: boolean;
}

/** 見出しの語の前後と見なす幅(文字)。「賃貸借契約の更新に関する覚書」「管理費等精算書」が収まる長さ。 */
const NEAR_RADIUS = 14;

/** 「敷金預り証」「保証金領収書」「預り証（敷金）」のように語が隣り合うと見なす幅(文字)。 */
const ADJACENT_RADIUS = 5;

/** 見出しの語そのものの長さの上限(「賃貸借契約」「管理費等」「預り証」…)。窓の後ろ側はこの分だけ延ばす。 */
const MATCHED_WORD_MAX = 5;

/** `position` から始まる語の前後 `radius` 文字の中に `words` のどれかがあるか(複合語の判定に使う)。 */
function anyNear(haystack: string, position: number, words: readonly string[], radius = NEAR_RADIUS): boolean {
  const start = Math.max(0, position - radius);
  const window = haystack.slice(start, position + MATCHED_WORD_MAX + radius);
  return words.some((w) => window.includes(w));
}

function firstIndexOf(haystack: string, words: readonly string[]): number {
  let best = -1;
  for (const w of words) {
    const i = haystack.indexOf(w);
    if (i >= 0 && (best < 0 || i < best)) best = i;
  }
  return best;
}

/** 領収書・預り証の語があれば、手付/残代金の文脈で種類を決める。無ければ null。 */
function receiptHit(normalized: string): Hit | null {
  const receiptAt = firstIndexOf(normalized, RECEIPT_MARKERS);
  if (receiptAt < 0) return null;
  // 「敷金預り証」「保証金領収書」のように**語のすぐ近く**に敷金/保証金があるときだけ賃貸の預り証。
  // 本文のどこかに「敷金の承継」とあるだけの残代金領収書は、領収書のまま(@codex #560 P2)。
  if (anyNear(normalized, receiptAt, RENTAL_DEPOSIT_CONTEXT, ADJACENT_RADIUS)) return null;
  const depositAt = firstIndexOf(normalized, DEPOSIT_CONTEXT);
  const settlementAt = firstIndexOf(normalized, SETTLEMENT_CONTEXT);
  if (depositAt >= 0 && (settlementAt < 0 || depositAt <= settlementAt)) {
    return { kind: "deposit_receipt", position: receiptAt, tentative: false };
  }
  if (settlementAt >= 0) return { kind: "settlement_receipt", position: receiptAt, tentative: false };
  return { kind: "settlement_receipt", position: receiptAt, tentative: true };
}

/**
 * 1つの出どころの中で、最も前に出た種類を返す。
 * - 名前(`receiptFirst`=true): 領収書・預り証の語があればそれを優先
 *   (「媒介契約に基づく仲介手数料として_領収書」は領収書)。
 * - 本文(`receiptFirst`=false): 領収書もほかの語と同じく「最も前に出た語」で競わせる
 *   (決済のご案内の持ち物欄に「領収書」とあっても、ご案内のまま)。
 */
function bestHit(normalized: string, receiptFirst: boolean): Hit | null {
  const receipt = receiptHit(normalized);
  if (receipt && receiptFirst) return receipt;
  let best: Hit | null = receipt;
  for (const k of DOC_KINDS) {
    const at = firstIndexOf(normalized, k.keywords);
    if (at < 0) continue;
    if (best === null || at < best.position) best = { kind: k.code, position: at, tentative: false };
  }
  return best ? refineHit(normalized, best) : null;
}

/**
 * 「最も前の語」だけでは取り違える複合語の手直し。**見出しの語のすぐ近く**にあるときだけ
 * (本文のどこかに「覚書」「精算」とあるだけでは変えない・@codex #560 P2)。
 * - 「賃貸借契約の更新に関する覚書」: 賃貸借契約(先)に負けて賃貸借契約書になる → 近くに更新の覚書の語があれば更新の覚書
 * - 「管理費等精算書」: 管理費等(先)に負けて管理費の通知になる → 近くに精算書の語があれば精算書
 */
function refineHit(normalized: string, hit: Hit): Hit {
  if (hit.kind === "lease_contract" && anyNear(normalized, hit.position, keywordsOf("renewal_memo"))) {
    return { ...hit, kind: "renewal_memo" };
  }
  if (hit.kind === "mgmt_fees" && anyNear(normalized, hit.position, keywordsOf("settlement_statement"))) {
    return { ...hit, kind: "settlement_statement" };
  }
  return hit;
}

function keywordsOf(code: string): readonly string[] {
  return docKindByCode(code)?.keywords ?? [];
}

/**
 * ファイル名と本文から種類を決める。どれにも当たらなければ null。
 * - 名前で当たれば high(名前だけの「領収書」は low)
 * - 本文で当たれば、見出し域なら high・後ろなら low
 */
export function classifyDocument(input: { fileName: string; text?: string | null }): DocClassification | null {
  const name = normalizeForMatch(input.fileName);
  // 本人確認書類(開ける人を絞る種類)は語が1つでもあれば先に決める=守りの側に倒す(2026-11-25)。
  // 「覚書_運転免許証写し」のように別の種類の語が前にあっても、本人確認書類として守る。
  if (firstIndexOf(name, keywordsOf(IDENTITY_KIND)) >= 0) {
    return { kind: IDENTITY_KIND, stage: "identity", confidence: "high" };
  }
  const byName = bestHit(name, true);
  if (byName) {
    return {
      kind: byName.kind,
      stage: docStageOfKind(byName.kind) as DocStageCode,
      confidence: byName.tentative ? "low" : "high",
    };
  }
  const raw = input.text ?? "";
  if (raw === "") return null;
  const body = normalizeForMatch(raw.slice(0, TEXT_SCAN_LIMIT));
  // 本文は見出し域に本人確認の語があるときだけ先に決める(決済のご案内の持ち物欄の「本人確認書類」
  // のような本文の後ろの語では決めない=今までどおり最も前の語で競わせる)。
  const idAt = firstIndexOf(body, keywordsOf(IDENTITY_KIND));
  if (idAt >= 0 && idAt < HEADING_ZONE) return { kind: IDENTITY_KIND, stage: "identity", confidence: "high" };
  const byText = bestHit(body, false);
  if (!byText) return null;
  return {
    kind: byText.kind,
    stage: docStageOfKind(byText.kind) as DocStageCode,
    confidence: byText.tentative || byText.position >= HEADING_ZONE ? "low" : "high",
  };
}
