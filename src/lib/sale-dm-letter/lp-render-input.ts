/**
 * 公開LP(設計 2026-09-08 §2.4)の描画入力。DB 行 → 純粋な描画入力への変換だけを担う。
 *  - 差し込みは町名までの所在と物件種別の2つだけ(expandLetterTags を共用)。解決できなければ一般語に置換し、
 *    波括弧を所有者の画面に出さない。
 *  - LpRenderInput には氏名・番地・所有者住所を**持たせない**(キー集合をテストで固定)。
 */
import { expandLetterTags, hasUnresolvedTag, coarsePropertyLocation, propertyTypeLabel } from "./tags";
import type { LpFormStamp } from "./lp-form-stamp";
import type { LpFaqItem } from "./lp-template";
import { isFigureKind, type FigureKind } from "./lp-figures";
import type { AdParams, GoogleTagConfig } from "./lp-public";
import { taglineForAutoKey } from "./scenario-tagline";

/** live=送付済みの宛先 / preview=送付前・社内確認 / public=広告用の公開ページ(宛先なし・設計 2026-10-20) */
export type LpMode = "live" | "preview" | "public";
export interface LpImage { publicId: string; width: number; height: number }
export type LpSectionMedia = { kind: "asset"; image: LpImage } | { kind: "figure"; figureKind: FigureKind } | null;
/** 申込フォームの描画入力。action=送信先(/t/<token>/inquiry・社内プレビューは "#"・公開ページは /lp/<公開名>/inquiry)。disabled=送付前(送信不可)。 */
export interface LpFormInput { action: string; privacyText: string; disabled: boolean }
/** 広告用の公開ページだけが持つ描画入力(mode=public のときだけ)。 */
export interface LpPublicInput {
  /** ページを開いた URL の広告の印(フォームの隠し欄に写す)。 */
  adParams: AdParams;
  /** Google のタグに渡す page_location の query(許可リストを通った印だけ・先頭 "?"・無ければ ""。lp-public.ts safeAdQuery)。 */
  safeQuery: string;
  /** Google のタグ(設定があるときだけ読み込む)。 */
  google: GoogleTagConfig | null;
  /** 見出し情報(OGP)。url=このページの絶対URL(追跡用URL未設定なら相対)・imageUrl=一番上の写真の絶対URL(無ければ null)。 */
  og: { url: string; imageUrl: string | null };
  /** フォームのボット対策の印(表示の時刻と署名・lp-form-stamp.ts)。鍵が無いときは null=隠し欄 lp_t・lp_ts を出さない。 */
  formStamp?: LpFormStamp | null;
  /**
   * 検索に載せる公開LP(DMの種類でリンクの名前が入っているもの・lp-search-index.ts)だけ。無い・null=今までどおり noindex・リンクの節なし。
   * canonicalUrl=印なしの絶対URL(追跡用URL未設定なら null=出さない)・related=「ほかの物件のご相談」のリンク(公開中のものだけ)。
   */
  search?: { canonicalUrl: string | null; related: ReadonlyArray<{ href: string; label: string }> } | null;
  /**
   * reCAPTCHA v3 のサイトキー(env の RECAPTCHA_SITE_KEY と RECAPTCHA_SECRET_KEY が両方あるときだけ・lp-recaptcha.ts)。
   * 無い・null=読み込み・規約の一文を出さない(お断り文だけ出す)。
   */
  recaptchaSiteKey?: string | null;
}
export interface LpRenderInput {
  mode: LpMode;
  headline: string;
  lead: string | null;
  intro: string[];
  sections: Array<{ heading: string; paragraphs: string[]; media: LpSectionMedia }>;
  faq: LpFaqItem[];
  hero: LpImage | null;
  company: { name: string | null; contact: string | null; phone: string | null };
  unsubscribeUrl: string | null;
  phoneTapToken: string | null;
  form: LpFormInput | null;
  /** 広告用の公開ページの入力(mode=public のときだけ)。省略・null=DM 用。 */
  public?: LpPublicInput | null;
  /** ヘッダーの社名の横の添え書き。DMの種類ごと(手紙と同じ字・scenario-tagline.ts・2026-11-08)。 */
  tagline: string;
}
export const LP_RENDER_INPUT_KEYS = ["mode", "headline", "lead", "intro", "sections", "faq", "hero", "company", "unsubscribeUrl", "phoneTapToken", "form", "public", "tagline"] as const satisfies readonly (keyof LpRenderInput)[];

/**
 * LP型が実際にフォームを描画できるか(見出し・本文の両方が空白以外)の唯一の判定。
 * 「フォームを出す判断」と「申込を受け付ける判断」を同じ規則にするため、
 * lp-page-loader.ts(GET /t/[token])と inquiry-record.ts(POST .../inquiry のロック下再読取)の
 * 両方がこの関数を呼ぶ。片方だけを見て判定すると、ページには出ない draft への直接 POST が
 * 通ってしまう(見出し/本文が空でも status だけで受理してしまう抜け穴)。
 */
export function hasRenderableLpVariant<V extends { headline: string | null; bodyText: string | null }>(
  v: V | null | undefined,
): v is V {
  if (!v) return false;
  return !!v.headline?.trim() && !!v.bodyText?.trim();
}

const FALLBACK_LOCATION = "ご所有の物件の周辺";
const FALLBACK_TYPE = "不動産";

export function expandLpText(text: string, values: { location: string | null; propertyType: string | null }): string {
  const expanded = expandLetterTags(text, values);
  if (!hasUnresolvedTag(expanded)) return expanded;
  return expanded.split("{{物件所在}}").join(FALLBACK_LOCATION).split("{{物件種別}}").join(FALLBACK_TYPE);
}

export function extractPhone(contact: string | null): string | null {
  if (!contact) return null;
  const m = contact.match(/0\d{1,4}[-\s]?\d{1,4}[-\s]?\d{3,4}/);
  if (!m) return null;
  const digits = m[0].replace(/[-\s]/g, "");
  return digits.length >= 10 && digits.length <= 11 ? digits : null;
}

export function splitBodyIntoSections(body: string): { intro: string[]; sections: Array<{ heading: string; paragraphs: string[] }> } {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const intro: string[] = [];
  const sections: Array<{ heading: string; paragraphs: string[] }> = [];
  let cur: string[] = [];
  let target: string[] = intro;
  const flush = () => { const t = cur.join("\n").trim(); if (t) target.push(t); cur = []; };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("■")) {
      flush();
      const heading = line.slice(1).trim();
      // 見出しが空("■"だけの行)のときは新しい節を作らない(直前の target に積み続ける)。
      // ここで空見出しの節を作ると、以前は後段の filter で節ごと落ちて配下の段落が消えてしまっていた。
      if (heading.length > 0) {
        sections.push({ heading, paragraphs: [] });
        target = sections[sections.length - 1].paragraphs;
      }
      continue;
    }
    if (line === "") { flush(); continue; }
    cur.push(line);
  }
  flush();
  return { intro, sections };
}

export interface LpSourceRows {
  variant: { headline: string; lead: string | null; bodyText: string; faqJson: unknown };
  media: Array<{ slot: string; heading: string | null; figureKind: string | null; asset: { publicId: string; width: number; height: number; deletedAt: Date | null } | null }>;
  property: { address: string | null; propertyType: string | null };
  company: { senderName: string | null; senderContact: string | null };
  /** どの種類のページか(添え書きを決める)。種類なし=null。 */
  scenario: { autoKey: string | null } | null;
}

function parseFaq(v: unknown): LpFaqItem[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => (x && typeof x === "object" && typeof (x as LpFaqItem).q === "string" && typeof (x as LpFaqItem).a === "string" ? [{ q: (x as LpFaqItem).q, a: (x as LpFaqItem).a }] : []));
}

function toImage(asset: LpSourceRows["media"][number]["asset"]): LpImage | null {
  if (!asset || asset.deletedAt) return null;
  return { publicId: asset.publicId, width: asset.width, height: asset.height };
}

export function buildLpRenderInput(rows: LpSourceRows, opts: { mode: LpMode; unsubscribeUrl: string | null; phoneTapToken: string | null; form: LpFormInput | null; public?: LpPublicInput | null }): LpRenderInput {
  const values = { location: coarsePropertyLocation(rows.property.address), propertyType: propertyTypeLabel(rows.property.propertyType) };
  const { intro, sections } = splitBodyIntoSections(rows.variant.bodyText);
  const heroRow = rows.media.find((m) => m.slot === "hero");
  const byHeading = new Map<string, LpSourceRows["media"][number]>();
  for (const m of rows.media) if (m.slot === "section" && m.heading) byHeading.set(m.heading, m);
  const mediaFor = (heading: string): LpSectionMedia => {
    const m = byHeading.get(heading);
    if (!m) return null;
    const image = toImage(m.asset);
    if (image) return { kind: "asset", image };
    if (m.figureKind && isFigureKind(m.figureKind)) return { kind: "figure", figureKind: m.figureKind };
    return null;
  };
  return {
    mode: opts.mode,
    headline: expandLpText(rows.variant.headline, values),
    lead: rows.variant.lead ? expandLpText(rows.variant.lead, values) : null,
    intro: intro.map((p) => expandLpText(p, values)),
    sections: sections.map((s) => ({ heading: expandLpText(s.heading, values), paragraphs: s.paragraphs.map((p) => expandLpText(p, values)), media: mediaFor(s.heading) })),
    faq: parseFaq(rows.variant.faqJson).map((f) => ({ q: expandLpText(f.q, values), a: expandLpText(f.a, values) })),
    hero: heroRow ? toImage(heroRow.asset) : null,
    company: { name: rows.company.senderName, contact: rows.company.senderContact, phone: extractPhone(rows.company.senderContact) },
    unsubscribeUrl: opts.unsubscribeUrl,
    phoneTapToken: opts.phoneTapToken,
    form: opts.form,
    public: opts.public ?? null,
    tagline: taglineForAutoKey(rows.scenario?.autoKey),
  };
}
