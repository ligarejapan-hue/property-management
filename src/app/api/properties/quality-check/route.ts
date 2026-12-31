import prisma from "@/lib/prisma";
import {
  getApiSession,
  getUserPermissions,
  ApiError,
  handleApiError,
  apiResponse,
} from "@/lib/api-helpers";
import { hasPermission } from "@/lib/permissions";
import { propertyVisibilityScopeWhere } from "@/lib/property-list-query";
import { qualityRules, qualityWarningWhere, type QualityRule } from "@/lib/quality-check-rules";
import { loadQualityContext } from "@/lib/quality-check-context";
import { findMissingRegistryOwnerReviewPerm } from "@/lib/registry-owner-check/permissions";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma";

interface QualityIssue {
  propertyId: string;
  address: string;
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
}

interface RuleMeta {
  rule: string;
  severity: QualityIssue["severity"];
  totalCount: number; // そのルールに該当する全体件数（DB count）
  returnedCount: number; // 今回 data に含めた件数
  offset: number; // 今回の取得開始位置
  hasMore: boolean; // offset+returnedCount < totalCount
  nextOffset: number | null; // 続きを取得する際の offset（無ければ null）
}

// ---------- GET /api/properties/quality-check ----------
//
// 物件一覧ロード時に毎回呼ばれる。全件 findMany + JS 全件判定はせず、各品質ルールを Prisma の
// where 条件に落とし込み「その問題を持つ物件だけ」を DB 側で扱う。
//
// 3 モード:
//  (1) 既定（rule / propertyIds 未指定）: summary(全体実件数=count) + 各ルール先頭 QUALITY_CHECK_ISSUE_LIMIT 件の
//      data(表示用・propertyId 単位マージ) + rules(各ルールの totalCount/hasMore/nextOffset 等)。
//  (2) ページング（?rule=CODE&offset=&limit=）: 当該ルールのみ skip/take で DB から1ページ取得。
//      これにより上限を超えた残り issue を UI から追加取得できる（到達不能を解消）。
//  (3) scoped（?propertyIds=id1,id2,…）: 一覧バッジ用。指定物件だけを各ルールで判定し（PK IN・
//      結果は ids 件数で有界）、チップ用の warningPropertiesTotal（全体実数）を追加で返す（17-C F2）。
//
//  - summary.errors/warnings/info/total は count(全体件数) を severity 合算（truncate 後 data からは数えない）。
//  - data 取得列は id/address のみ。所有者は relation filter のみで Owner PII 列は取得しない。
//  - 全件 findMany には戻さない / 5000件超でも hard fail しない（常に 200。rule 不正のみ 400）。
//  - 全モードで一覧API（propertyVisibilityScopeWhere）と同一のロール別可視範囲を適用する:
//    field_staff は自分が作成/担当する物件のみが count / data の対象（不可視物件の
//    id/address/件数が漏れない）。admin / office_staff は従来どおり全体が対象。

// 1ルールあたりに data へ載せる issue 件数の既定値かつ最大値（表示用ページサイズ）。
const QUALITY_CHECK_ISSUE_LIMIT = 1000;

// scoped モード（?propertyIds=）で受け付ける物件IDの最大数（一覧1ページ=50 の余裕枠）。
const PROPERTY_IDS_SCOPE_MAX = 200;

// Property.id は PostgreSQL の uuid 列。不正な形式を Prisma の id:{in} に渡すと
// Postgres 側で invalid uuid syntax → 意図しない 500 になるため、クエリ前に
// UUID 形式（大文字小文字許容）を検証して 400 で弾く（Codex review対応）。
// bulk-update API の propertyIds（z.array(z.string().uuid())・validators.ts）と同じ zod 判定。
const propertyIdSchema = z.string().uuid();

const NOT_ARCHIVED: Prisma.PropertyWhereInput = { isArchived: false };

// 各品質ルール。where は NOT_ARCHIVED と AND して「その問題を持つ物件」を抽出する。
// ⚠決まりの表は 1か所(`@/lib/quality-check-rules`)。一覧の「警告ありのみ」も同じ表を見る。

function findRule(rules: readonly QualityRule[], code: string): QualityRule | undefined {
  return rules.find((r) => r.code === code);
}

function buildIssue(
  rule: QualityRule,
  p: { id: string; address: string },
): QualityIssue {
  return {
    propertyId: p.id,
    address: p.address,
    severity: rule.severity,
    code: rule.code,
    message: rule.message,
  };
}

// offset は 0 以上の整数に正規化（不正・負値は 0）。
function parseOffset(raw: string | null): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// limit は [1, QUALITY_CHECK_ISSUE_LIMIT] に丸める（不正は既定値、超過は最大値）。
function parseLimit(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return QUALITY_CHECK_ISSUE_LIMIT;
  return Math.min(Math.floor(n), QUALITY_CHECK_ISSUE_LIMIT);
}

export async function GET(request: Request) {
  try {
    const session = await getApiSession();
    const perms = await getUserPermissions(session.id);

    if (!hasPermission(perms, "property", "read")) {
      throw new ApiError(403, "権限がありません", "FORBIDDEN");
    }

    const { searchParams } = new URL(request.url);
    const ruleParam = searchParams.get("rule");

    // 一覧API（buildPropertyListWhere）と同一のロール別可視範囲スコープを全モードに適用する。
    // field_staff は createdBy/assignedTo の自分担当分のみ・他ロール（admin/office_staff）は
    // 追加条件なし。条件は property-list-query.ts の単一定義元を再利用＝一覧とズレない。
    // これにより count / 件数 / id / address のいずれにも一覧で見えない物件が漏れない。
    const visibilityScope = propertyVisibilityScopeWhere(session);
    // 警告は品質チェックを見られる人全員に出す(名前は出ない)。確認の画面へのリンクは開ける人にだけ(2026-11-08 発注者決定)。
    const canOpenRegistryOwnerReview = findMissingRegistryOwnerReviewPerm(perms, "view") === null;
    const scopeAnd: Pick<Prisma.PropertyWhereInput, "AND"> = visibilityScope
      ? { AND: [visibilityScope] }
      : {};
    // 決まりの全部(固定の表 + 外字の所有者がいる物件=毎回 DB から読む・2026-11-13)。
    const qualityCtx = await loadQualityContext();
    const allRules = qualityRules(qualityCtx);

    // ---- (2) ページングモード: 指定ルールのみ skip/take で1ページ取得 ----
    if (ruleParam !== null) {
      const rule = findRule(allRules, ruleParam);
      if (!rule) {
        throw new ApiError(400, "不明な品質チェックルールです", "INVALID_RULE");
      }
      const offset = parseOffset(searchParams.get("offset"));
      const limit = parseLimit(searchParams.get("limit"));
      const where: Prisma.PropertyWhereInput = {
        ...NOT_ARCHIVED,
        ...rule.where,
        ...scopeAnd,
      };
      const [totalCount, page] = await Promise.all([
        prisma.property.count({ where }),
        prisma.property.findMany({
          where,
          select: { id: true, address: true },
          orderBy: { id: "asc" }, // 安定ページング（PK 昇順）
          skip: offset,
          take: limit,
        }),
      ]);
      const data = page.map((p) => buildIssue(rule, p));
      const returnedCount = data.length;
      const hasMore = offset + returnedCount < totalCount;
      const meta: RuleMeta = {
        rule: rule.code,
        severity: rule.severity,
        totalCount,
        returnedCount,
        offset,
        hasMore,
        nextOffset: hasMore ? offset + returnedCount : null,
      };
      return apiResponse({ data, rules: [meta] });
    }

    // ---- (3) scoped モード（?propertyIds=）: 一覧バッジ用に「表示中の物件」だけ判定 ----
    // 既定モードの DB 全域取得（各ルール先頭 1000 件 + 全域 count）を発行せず、指定
    // propertyIds に AND（PK IN）で絞った各ルール findMany のみで判定する。
    // 「警告ありのみ」チップ用に warningPropertiesTotal（error/warning ルールのいずれかに
    // 該当する非アーカイブ物件の distinct 実数・truncate なし）を追加で返す。
    // ?rule= ページングモードが先に評価されるため、rule 指定時の propertyIds は無視される。
    const propertyIdsParam = searchParams.get("propertyIds");
    if (propertyIdsParam !== null) {
      const ids = Array.from(
        new Set(
          propertyIdsParam
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length > 0),
        ),
      );
      if (ids.length > PROPERTY_IDS_SCOPE_MAX) {
        throw new ApiError(
          400,
          `propertyIds は最大 ${PROPERTY_IDS_SCOPE_MAX} 件までです`,
          "INVALID_PROPERTY_IDS",
        );
      }
      // 1件でも UUID 形式でない ID があれば DB へ渡さず 400（上限超過と同じエラーコード）。
      if (!ids.every((id) => propertyIdSchema.safeParse(id).success)) {
        throw new ApiError(
          400,
          "propertyIds に不正な形式のIDが含まれています",
          "INVALID_PROPERTY_IDS",
        );
      }

      // 可視範囲スコープ（scopeAnd・handler 冒頭で算出）は件数（warningPropertiesTotal）と
      // 警告結果（任意 propertyIds 指定）の両方に適用される（Codex P1 対応）。
      // hasWarning 一覧フィルタ（property-list-query.ts）と同じ「error/warning ルールの OR」
      // (1か所の定義 qualityWarningWhere)。info ルールはバッジ・チップの対象外なので含めない。
      const warningWhere: Prisma.PropertyWhereInput = {
        ...NOT_ARCHIVED,
        ...qualityWarningWhere(qualityCtx),
        ...scopeAnd,
      };

      const [warningPropertiesTotal, scopedResults] = await Promise.all([
        prisma.property.count({ where: warningWhere }),
        ids.length === 0
          ? Promise.resolve(
              [] as Array<{
                rule: QualityRule;
                sample: { id: string; address: string }[];
              }>,
            )
          : Promise.all(
              allRules.map(async (rule) => ({
                rule,
                sample: await prisma.property.findMany({
                  where: {
                    ...NOT_ARCHIVED,
                    ...rule.where,
                    id: { in: ids },
                    ...scopeAnd,
                  },
                  select: { id: true, address: true },
                  orderBy: { id: "asc" },
                }),
              })),
            ),
      ]);

      const severityTotals: Record<QualityIssue["severity"], number> = {
        error: 0,
        warning: 0,
        info: 0,
      };
      const rules: RuleMeta[] = [];
      const byProperty = new Map<string, QualityIssue[]>();
      for (const { rule, sample } of scopedResults) {
        severityTotals[rule.severity] += sample.length;
        rules.push({
          rule: rule.code,
          severity: rule.severity,
          // ids（PK IN）で有界のため count クエリ不要＝sample 全件が当該 scope の実数。
          totalCount: sample.length,
          returnedCount: sample.length,
          offset: 0,
          hasMore: false,
          nextOffset: null,
        });
        for (const p of sample) {
          const issue = buildIssue(rule, p);
          const existing = byProperty.get(p.id);
          if (existing) {
            existing.push(issue);
          } else {
            byProperty.set(p.id, [issue]);
          }
        }
      }
      const severityOrder = { error: 0, warning: 1, info: 2 };
      const issues: QualityIssue[] = [];
      for (const list of byProperty.values()) {
        for (const issue of list) issues.push(issue);
      }
      issues.sort(
        (a, b) => severityOrder[a.severity] - severityOrder[b.severity],
      );

      return apiResponse({
        data: issues,
        summary: {
          total:
            severityTotals.error + severityTotals.warning + severityTotals.info,
          errors: severityTotals.error,
          warnings: severityTotals.warning,
          info: severityTotals.info,
          // scoped モードでは「チェック対象 = 指定 propertyIds 件数」（DB 全域 count はしない）。
          propertiesChecked: ids.length,
          issuesReturned: issues.length,
          issuesLimited: false,
          issueLimit: QUALITY_CHECK_ISSUE_LIMIT,
        },
        rules,
        // additive（非PII）: scoped モード識別子と「警告あり物件の全体実数」。
        scope: { propertyIds: ids.length },
        warningPropertiesTotal,
        canOpenRegistryOwnerReview,
      });
    }

    // ---- (1) 既定モード: 非アーカイブ件数(count) と 各ルールの count + 先頭ページ ----
    // いずれも可視範囲スコープ込み（field_staff は自分の担当分のみが対象になる）。
    const [propertiesChecked, registryOwnerCheckPending, ruleResults] = await Promise.all([
      prisma.property.count({ where: { ...NOT_ARCHIVED, ...scopeAnd } }),
      // 謄本の名義を比べ直し待ち(まだ比べていない物件も含む)の件数。警告ではなく情報(2026-11-08)。
      // 見える範囲は他の件数と同じ。所有者事項か全部事項の謄本がある物件だけ(比べる対象と同じ条件・2026-12-31 から全部事項も)。
      prisma.property.count({
        where: {
          ...NOT_ARCHIVED,
          ...scopeAnd,
          attachments: {
            some: { type: "registry", isDeleted: false, registryCertificateType: { in: ["owner", "all"] } },
          },
          OR: [{ registryOwnerCheck: null }, { registryOwnerCheck: { is: { stale: true } } }],
        },
      }),
      Promise.all(
        allRules.map(async (rule) => {
          const where: Prisma.PropertyWhereInput = {
            ...NOT_ARCHIVED,
            ...rule.where,
            ...scopeAnd,
          };
          const [count, sample] = await Promise.all([
            prisma.property.count({ where }),
            prisma.property.findMany({
              where,
              select: { id: true, address: true },
              orderBy: { id: "asc" },
              take: QUALITY_CHECK_ISSUE_LIMIT,
            }),
          ]);
          return { rule, count, sample };
        }),
      ),
    ]);

    // summary は count(全体実件数) を severity ごとに合算（truncate 後 data からは数えない）。
    const severityTotals: Record<QualityIssue["severity"], number> = {
      error: 0,
      warning: 0,
      info: 0,
    };
    let issuesLimited = false;
    const rules: RuleMeta[] = [];

    // data(表示用) は propertyId 単位でマージ（同一物件が複数ルールに該当しても取りこぼさない）。
    const byProperty = new Map<string, QualityIssue[]>();

    for (const { rule, count, sample } of ruleResults) {
      severityTotals[rule.severity] += count;
      const returnedCount = sample.length;
      const hasMore = count > returnedCount;
      if (hasMore) issuesLimited = true;
      rules.push({
        rule: rule.code,
        severity: rule.severity,
        totalCount: count,
        returnedCount,
        offset: 0,
        hasMore,
        nextOffset: hasMore ? returnedCount : null,
      });
      for (const p of sample) {
        const issue = buildIssue(rule, p);
        const existing = byProperty.get(p.id);
        if (existing) {
          existing.push(issue);
        } else {
          byProperty.set(p.id, [issue]);
        }
      }
    }

    // 表示用 issues をフラット化し、error > warning > info の順に並べる（従来レスポンス互換）。
    const severityOrder = { error: 0, warning: 1, info: 2 };
    const issues: QualityIssue[] = [];
    for (const list of byProperty.values()) {
      for (const issue of list) issues.push(issue);
    }
    issues.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

    const total =
      severityTotals.error + severityTotals.warning + severityTotals.info;

    return apiResponse({
      data: issues,
      summary: {
        // 全体実件数（count ベース）。表示用 data の truncate には影響されない。
        total,
        errors: severityTotals.error,
        warnings: severityTotals.warning,
        info: severityTotals.info,
        propertiesChecked,
        // data に実際に含まれる issue 行数。truncate 時は total > issuesReturned。
        issuesReturned: issues.length,
        // いずれかのルールで data を丸めたか（非PII・常に 200）。詳細は rules[].hasMore 参照。
        issuesLimited,
        // 1ルールあたりの表示ページサイズ（非PII）。
        issueLimit: QUALITY_CHECK_ISSUE_LIMIT,
      },
      // 各ルールの全体件数・続き取得情報（非PII）。hasMore のルールは ?rule=CODE&offset=nextOffset で追加取得可。
      rules,
      // additive（非PII・件数だけ）: 謄本の名義の比べ直し待ち(情報)・確認の画面を開けるか。
      registryOwnerCheckPending,
      canOpenRegistryOwnerReview,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
