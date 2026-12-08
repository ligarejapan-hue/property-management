import { z } from "zod";
import { LP_LIMITS, LP_MAX_SECTIONS } from "@/lib/sale-dm-letter/lp-template";
import {
  DESIGN_OPTIONS,
  TONE_OPTIONS,
  LENGTH_OPTIONS,
  APPEAL_OPTIONS,
  STRENGTH_OPTIONS,
} from "@/lib/sale-dm-letter/adjust-model";

/** 検索に載せるときのリンクの名前の上限(DMの種類の画面の入力欄と同じ値)。 */
export const SEARCH_LINK_LABEL_MAX = 30;

export const saleDmOptionsSchema = z.object({
  designTemplate: z.enum(["formal", "soft", "impact"]),
  tone: z.enum(["formal", "standard", "soft"]),
  length: z.enum(["short", "medium", "long"]),
  appeal: z.enum(["price", "inheritance", "vacant", "buyer", "inheritance_unit"]),
  strength: z.enum(["low", "medium", "high"]),
  // 差出人は env 既定(SALE_DM_SENDER_NAME/CONTACT)を route が補完するため任意。
  // 指定された場合のみ 1 文字以上を要求(空文字は不可)。
  // 各自由記述は最大長で上限する: これらは宛先ごとの prompt に展開され、1キャンペーンで最大50通の
  // 有料AI呼び出しに fan-out するため、巨大入力でのトークン浪費/タイムアウト/生成失敗を防ぐ(送信前に弾く)。
  senderName: z.string().min(1).max(100).optional(),
  senderContact: z.string().min(1).max(200).optional(),
  extraInstruction: z.string().max(1000).optional(),
});

// 個別上書き(overrideJson)用: options の部分集合のみ許可する。
// designTemplate/tone/length/appeal/strength/extraInstruction を任意指定可能。
// senderName/senderContact は上書き対象外なので omit する(余剰キーは無視)。
export const saleDmOptionsOverrideSchema = saleDmOptionsSchema
  .omit({ senderName: true, senderContact: true })
  .partial();

export type SaleDmOptionsOverride = z.infer<typeof saleDmOptionsOverrideSchema>;

export const saleDmCampaignBodySchema = z.object({
  name: z.string().min(1).max(100), // 他の自由記述(sender/label等)同様に上限。巨大DB書込/印刷title肥大を防ぐ。
  options: saleDmOptionsSchema,
  filters: z.record(z.string(), z.string()).optional(), // 物件一覧と同じ検索条件(propertyIds 未指定時のフォールバック)
  // チェックで選んだ物件IDから作成する(指定時は filters より優先=対象=選択物件)。1回の生成は最大50物件
  // (= sale-dm-letter の MAX_GENERATE_ITEMS・同期生成の安全上限)。選んだ物件の宛先は共有者ぶんも含め全て生成する。
  propertyIds: z.array(z.string().uuid()).min(1).max(50, { message: "一度に選べる物件は50件までです" }).optional(),
  // 課金確認(最大50通の有料AI呼び出し+オーナーPII外部送信)。route が === true を要求する。
  confirmed: z.boolean().optional(),
  // 二重作成(再送信/別タブ/連打)防止の冪等性キー。client が作成試行ごとに安定生成し、成功で更新する。
  // route は生成の前にこのキーで campaign をクレームし、同キーの再実行は既存を返す(有料生成を二重に走らせない)。
  idempotencyKey: z.string().min(1).max(100).optional(),
  // DMの種類(台帳)を使う発送だけ指定する。作成時に一度だけ立ち、後から変わらない(設計 §3.3.0)。
  // null/未指定=種類を使わない発送(今までの作り方)。
  defaultScenarioId: z
    .string()
    .uuid()
    .transform((s) => s.toLowerCase())
    .nullable()
    .optional(),
});

export type SaleDmCampaignBody = z.infer<typeof saleDmCampaignBodySchema>;

// 「種類を変える」(物件単位・設計 §3.4)。id は小文字にそろえる(履歴・監査・比較で大小文字の食い違いを出さない)。
export const saleDmScenarioChangeSchema = z.object({
  scenarioId: z.string().uuid().transform((s) => s.toLowerCase()),
});

// 型(DmVariant)= 設定一式。sender は型に持たせない(差出人はキャンペーン/env 既定)。
const variantOptionsSchema = saleDmOptionsSchema.omit({ senderName: true, senderContact: true });

// 型ごとの LP(印刷QR /t/<token> の遷移先)。郵送先で機能するには絶対 http(s) URL が必須。
// 空/相対/非http は弾く(resolveAbsoluteHttpEnv / isAbsoluteHttpUrl と同じ判定=保存時と redirect 時で一貫)。
export const saleDmLpUrlSchema = z
  .string()
  .trim()
  .max(2000)
  .refine(
    (u) => {
      try {
        const x = new URL(u);
        return x.protocol === "http:" || x.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "LP は http(s) の絶対URLを指定してください" },
  );

export const saleDmVariantCreateSchema = z.object({
  label: z.string().min(1).max(40),
  options: variantOptionsSchema,
  // 型ごとLP(任意)。未指定の型は SALE_DM_LP_URL(既定)へ。
  lpUrl: saleDmLpUrlSchema.optional(),
});

// 更新は label・options・lpUrl をそれぞれ任意指定(部分更新)。lpUrl は null で「既定LPへ戻す(クリア)」。
export const saleDmVariantUpdateSchema = z.object({
  label: z.string().min(1).max(40).optional(),
  options: variantOptionsSchema.partial().optional(),
  lpUrl: saleDmLpUrlSchema.nullable().optional(),
});

export type SaleDmVariantCreate = z.infer<typeof saleDmVariantCreateSchema>;
export type SaleDmVariantUpdate = z.infer<typeof saleDmVariantUpdateSchema>;

export const saleDmAssignSchema = z.object({
  mode: z.enum(["auto", "manual"]),
  order: z.enum(["sequential", "random"]).optional(),
  assignments: z
    .array(z.object({ recipientId: z.string(), variantId: z.string() }))
    .optional(),
  // LP型の手動割当(設計 2026-09-08 §2.1)。DM型の assignments と独立に指定する。
  lpAssignments: z
    .array(z.object({ recipientId: z.string(), lpVariantId: z.string().nullable() }))
    .optional(),
});

export type SaleDmAssign = z.infer<typeof saleDmAssignSchema>;

// ---- LP型(設計 2026-09-08 §2.1/§2.2)。文体4項目は DM型と同じ列挙。印刷デザイン・追加の指示は持たない。
export const saleDmLpVariantOptionsSchema = z.object({
  tone: z.enum(["formal", "standard", "soft"]),
  length: z.enum(["short", "medium", "long"]),
  appeal: z.enum(["price", "inheritance", "vacant", "buyer", "inheritance_unit"]),
  strength: z.enum(["low", "medium", "high"]),
});
export type SaleDmLpVariantOptions = z.infer<typeof saleDmLpVariantOptionsSchema>;

export const saleDmLpVariantCreateSchema = z.object({
  label: z.string().min(1).max(40),
  options: saleDmLpVariantOptionsSchema,
});
export const saleDmLpVariantUpdateSchema = z.object({
  label: z.string().min(1).max(40).optional(),
  options: saleDmLpVariantOptionsSchema.partial().optional(),
});
export const saleDmLpTemplatePutSchema = z.object({
  body: z.string(),
  promptDigest: z.string().length(64),
  baseBodyDigest: z.string().length(64),
});

// ---- LP型の写真と図(設計 2026-09-08 §2.3)
const lpMediaRefSchema = z.union([
  z.object({ kind: z.literal("asset"), assetId: z.string().uuid() }),
  z.object({ kind: z.literal("figure"), figureKind: z.string().min(1).max(40) }),
]);
export const saleDmLpMediaPutSchema = z.object({
  hero: z.object({ assetId: z.string().uuid() }).nullable(),
  // 保存済みの本文(前回反映分)には 60字超/30個超の小見出しがあり得るので、ここでは本文に入り得る
  // 形なら通し、実在するかどうかは media route が validateMediaPlan で本文の小見出しと照合して決める
  // (新しい文章の保存時の上限は splitLpTemplate 側)。
  sections: z
    .array(z.object({ heading: z.string().min(1).max(LP_LIMITS.body), media: lpMediaRefSchema.nullable() }))
    .max(LP_MAX_SECTIONS), // 本文に入り得る■行数の理論上限(LP_MAX_SECTIONS = Math.ceil(body / 3)、@codex P2)
});
export type SaleDmLpMediaPut = z.infer<typeof saleDmLpMediaPutSchema>;

export const saleDmLpImagePromptQuerySchema = z.object({
  slot: z.enum(["hero", "section"]),
  heading: z.string().max(LP_LIMITS.body).optional(),
  style: z.enum(["photo", "illustration", "flat"]).default("photo"),
});

export const saleDmLpAssetLabelSchema = z.string().trim().max(80);

// ---- DMの種類(台帳)。設計 §3.6/§4。中身(文面・指示文)の読み書きは管理者だけ。
const scenarioOptionValues = <T extends readonly { value: string }[]>(o: T) =>
  o.map((x) => x.value) as [T[number]["value"], ...T[number]["value"][]];

export const saleDmScenarioCreateSchema = z.object({
  name: z.string().trim().min(1).max(40),
});
export type SaleDmScenarioCreate = z.infer<typeof saleDmScenarioCreateSchema>;

// 部分更新: 指定された項目だけを変える。手紙/LPそれぞれの設定(語調等)を変えたら、
// route 側が古いプロンプトで作った文面・指示文を消す(設計 §3.3)。
// extraInstruction の上限(1000)は既存の DmVariant/campaign options と同じ値に揃える。
export const saleDmScenarioPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(40).optional(),
    sortOrder: z.number().int().min(0).max(9999).optional(),
    active: z.boolean().optional(),
    designTemplate: z.enum(scenarioOptionValues(DESIGN_OPTIONS)).optional(),
    tone: z.enum(scenarioOptionValues(TONE_OPTIONS)).optional(),
    length: z.enum(scenarioOptionValues(LENGTH_OPTIONS)).optional(),
    appeal: z.enum(scenarioOptionValues(APPEAL_OPTIONS)).optional(),
    strength: z.enum(scenarioOptionValues(STRENGTH_OPTIONS)).optional(),
    // 空文字("" や空白のみ)は DB の NULL と同義に正規化する(trim 後)。正規化しないと
    // 保存済み null(初期値・DB seed 行)と送られてきた "" が「変わった」と誤判定され、
    // 手紙の指示文・本文を不要に消してしまう(レビュー指摘)。
    extraInstruction: z
      .string()
      .trim()
      .max(1000)
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : v)),
    lpTone: z.enum(scenarioOptionValues(TONE_OPTIONS)).optional(),
    lpLength: z.enum(scenarioOptionValues(LENGTH_OPTIONS)).optional(),
    lpAppeal: z.enum(scenarioOptionValues(APPEAL_OPTIONS)).optional(),
    lpStrength: z.enum(scenarioOptionValues(STRENGTH_OPTIONS)).optional(),
    // 広告用の公開ページの公開名(/lp/<公開名>・設計 2026-10-20)。空=公開しない(null)。
    // 規則は lp-public.ts の normalizePublicSlug と同じ(半角小文字英数字とハイフン 2〜40 字・大文字は小文字に)。
    publicSlug: z
      .string()
      .trim()
      .max(40)
      .nullable()
      .optional()
      .transform((v) => (v === "" || v === null || v === undefined ? (v === undefined ? undefined : null) : v.toLowerCase()))
      .refine((v) => v === undefined || v === null || /^[a-z0-9-]{2,40}$/.test(v), {
        message: "公開名は半角の小文字英数字とハイフンで 2〜40 文字にしてください",
      }),
    // 検索に載せるときのリンクの名前(2026-12-09)。空=検索に載せない(null)。お客さまに見えるリンクの文なので1行だけ。
    searchLinkLabel: z
      .string()
      .trim()
      .max(SEARCH_LINK_LABEL_MAX, { message: `リンクの名前は ${SEARCH_LINK_LABEL_MAX} 文字までにしてください` })
      .refine((v) => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(v), { message: "リンクの名前に改行などは入れられません" })
      .nullable()
      .optional()
      .transform((v) => (v === "" ? null : v)),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "更新する項目がありません" });
export type SaleDmScenarioPatch = z.infer<typeof saleDmScenarioPatchSchema>;
