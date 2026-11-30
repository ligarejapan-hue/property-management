import { NextRequest } from "next/server";
import { randomUUID } from "crypto";
import { z } from "zod";
import prisma from "@/lib/prisma";
import {
  getApiSession,
  getUserPermissions,
  getOwnerDisplayConfig,
  handleApiError,
  apiResponse,
  ApiError,
} from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { hasPermission } from "@/lib/permissions";
import { propertyListQuerySchema } from "@/lib/validators";
import {
  buildPropertyListWhere,
  buildPropertyListOrderBy,
} from "@/lib/property-list-query";
import {
  MAX_DM_EXPORT_ROWS,
  isPlainOwnerLevel,
  groupPropertyOwnersByAddress,
  selectGroupRepresentative,
  type DmRowPropertyOwner,
} from "@/lib/dm-export";
import {
  lockOwnersForShare,
  lockPropertiesForShare,
  type RawTx,
} from "@/lib/dm-batch/locks";
import {
  findTerminalExclusions,
  dmExclusionReason,
  type TerminalExclusionTx,
} from "@/lib/dm-batch/terminal-exclusion";
import {
  resolveSecondLetters,
  propertiesToDemote,
  demoteSecondLetterProperties,
  type ResolveSecondLetterTx,
} from "@/lib/dm-batch/second-letter";
import { loadSaleDmPublicPageConfig } from "@/lib/sale-dm-letter/config-store";

/**
 * CSVの「配信停止URL」の頭(売却DM設定の追跡URL)があるか(設計 2026-10-03 §2-6)。
 * 無ければ列は空で配られる=画面で黙って配らないよう、応答で知らせる。読めなければ「無い」扱い。
 */
async function isUnsubscribeUrlAvailable(): Promise<boolean> {
  try {
    return !!(await loadSaleDmPublicPageConfig()).trackingBaseUrl;
  } catch {
    return false;
  }
}

// ---------- POST /api/properties/dm-batches ----------
//
// 宛名CSV出力の第1段「控えの作成」(設計書 2026-08-08-dm-sending-management-design.md §2.1)。
// 旧 GET /api/properties/dm-export(検索条件から直接CSV)を置き換える2段階フローの POST 側:
//   POST(本 route)= 検索条件を評価して「出力時点の宛先集合」をバッチ+items として保存
//   GET /api/properties/dm-batches/[id]/csv = 保存済み items から CSV を生成して返す
// 副作用(控えの作成)を POST に置くのは CSRF 境界のため(SameSite=Lax のトップレベル GET
// 遷移では最大1万itemの控えを他サイトから積めない)。
//
// 検索条件・強制条件(dmStatus=send / isArchived=false)・上限2段ガード(最終CSV行数=
// 送付先住所グループ数で MAX_DM_EXPORT_ROWS)・グルーピングは旧 export と同一。
// CSVの中身(氏名・住所)は保存しない=控えは propertyId/代表ownerId/共有者連関のみ。
// PropertyDmLog はどの段でも書かない(送付記録は確定 API が作る)。
//
// 冪等化: attemptKey(UIが押下ごとに発行・unique)。同キー再POSTは未確定なら再利用・
// 確定済みなら 409。別の押下は別キー=別の控え(同日2回の意図した郵送を合流させない)。

const AUDIT_FILTER_KEYS = [
  "propertyType",
  "registryStatus",
  "caseStatus",
  "introductionRoute",
  // 一括査定の会社の絞り込み(非PIIの固定値・2026-11-30)。
  "bulkAssessmentSite",
  // 取扱区分の絞り込み(非PIIの固定値・2026-11-04)。
  "businessType",
  "assignedTo",
  "updatedFrom",
  "updatedTo",
  "includeArchived",
  "hasWarning",
  "dmSentMax",
  // 再送候補で絞った出力かを監査にも残す(何で絞ったかを後から辿れるように=PR-C)。
  "resendOnly",
  "sortBy",
  "sortOrder",
] as const;

const createBatchSchema = z.object({
  filters: z.record(z.string(), z.string()),
  attemptKey: z.string().min(8).max(128),
});

// ---------- GET /api/properties/dm-batches?unconfirmed=1 ----------
//
// 確定モーダル用の一覧(§2.2)。出力日時・件数・作成者名・DL/確定状態のみ返し、宛先(PII)は返さない。
// field_staff は自分が作成した控えのみ。admin/office は全員分(スコープ外 403 で止まった
// field_staff の控えを引き継いで確定する導線)。
// ⚠固定50件の壁を作らない(@codex #364 R2): 0件バッチ(確定しても記録が生まれない)を除外し、
// page パラメータで古い控えにも到達できるようにする(hasMore で続きの有無を返す)。
export async function GET(request: NextRequest) {
  try {
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);
    if (!hasPermission(permissions, "property", "read")) {
      throw new ApiError(403, "物件一覧の閲覧権限がありません", "FORBIDDEN");
    }
    if (!hasPermission(permissions, "csv_export", "read")) {
      throw new ApiError(403, "CSV エクスポートの権限がありません", "FORBIDDEN");
    }
    const { searchParams } = new URL(request.url);
    const unconfirmedOnly = searchParams.get("unconfirmed") === "1";
    const page = Math.max(1, Number(searchParams.get("page")) || 1);
    const PAGE_SIZE = 50;
    const batches = await prisma.dmExportBatch.findMany({
      where: {
        ...(unconfirmedOnly ? { confirmedAt: null, rowCount: { gt: 0 } } : {}),
        ...(session.role === "field_staff" ? { createdBy: session.id } : {}),
      },
      select: {
        id: true,
        createdAt: true,
        rowCount: true,
        downloadedAt: true,
        confirmedAt: true,
        createdBy: true,
        // 作成者名(スタッフ名=非PII・change-logs と同方針)。admin が複数人の控えを
        // 見分けるために必須(@codex #364 R2)。
        creator: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE + 1,
    });
    const hasMore = batches.length > PAGE_SIZE;
    const data = batches.slice(0, PAGE_SIZE).map((b) => ({
      id: b.id,
      createdAt: b.createdAt,
      rowCount: b.rowCount,
      downloadedAt: b.downloadedAt,
      confirmedAt: b.confirmedAt,
      createdBy: b.createdBy,
      creatorName: b.creator?.name ?? "",
    }));
    return apiResponse({ data, page, hasMore });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);

    // 権限ゲート(旧 export と同一)。欠ける場合は DB 取得・控え作成・AuditLog を一切行わない。
    if (!hasPermission(permissions, "property", "read")) {
      throw new ApiError(403, "物件一覧の閲覧権限がありません", "FORBIDDEN");
    }
    if (!hasPermission(permissions, "csv_export", "read")) {
      throw new ApiError(403, "CSV エクスポートの権限がありません", "FORBIDDEN");
    }
    if (!hasPermission(permissions, "csv_export_personal", "read")) {
      throw new ApiError(
        403,
        "個人情報を含む CSV エクスポートの権限がありません",
        "FORBIDDEN",
      );
    }
    if (!hasPermission(permissions, "owner", "read")) {
      throw new ApiError(403, "所有者情報の閲覧権限がありません", "FORBIDDEN");
    }

    const ownerDisplayConfig = await getOwnerDisplayConfig(session.id, permissions);
    if (
      !isPlainOwnerLevel(ownerDisplayConfig.name) ||
      !isPlainOwnerLevel(ownerDisplayConfig.zip) ||
      !isPlainOwnerLevel(ownerDisplayConfig.address)
    ) {
      throw new ApiError(
        403,
        "DM差込CSV出力に必要な所有者情報（氏名・郵便番号・住所）の表示権限がありません",
        "FORBIDDEN",
      );
    }

    const body = createBatchSchema.parse(await request.json());

    // 冪等の速路: 同じ attemptKey の控えが既にあれば再利用/409(レースの最終防衛は
    // 下の tx 内 FOR UPDATE 照会と P2002 catch)。
    // ⚠冪等キーは作成者スコープ(@codex #364 R1): キーだけで引くと他ユーザーの既存キーに
    // 衝突して他人の batchId/件数を返してしまう(本人しかDLできないため出力も壊れる)。
    const preExisting = await prisma.dmExportBatch.findFirst({
      where: { attemptKey: body.attemptKey, createdBy: session.id },
      select: { id: true, rowCount: true, confirmedAt: true },
    });
    if (preExisting) {
      if (preExisting.confirmedAt) {
        throw new ApiError(
          409,
          "この出力は確定済みです。もう一度出力し直してください",
          "ALREADY_CONFIRMED",
        );
      }
      return apiResponse({
        batchId: preExisting.id,
        rowCount: preExisting.rowCount,
        skippedCount: 0,
        skippedAddressMissingCount: 0,
        reused: true,
        unsubscribeUrlAvailable: await isUnsubscribeUrlAvailable(),
      });
    }

    // page / limit は無視して全件出力するが、schema は共有のため parse はそのまま通す。
    const query = propertyListQuerySchema.parse(body.filters);
    const { where, mgmtShortCircuitEmpty, mgmtOverflowed } =
      await buildPropertyListWhere(query, session);

    // 管理IDの一致が上限超で切り捨てられているときは出力しない(宛先の取りこぼし防止・旧exportと同一)。
    if (mgmtOverflowed) {
      throw new ApiError(
        400,
        "管理IDに一致する物件が多すぎます（上限10,000件）。管理IDをより具体的に指定するか、他の条件で絞り込んでください。",
        "EXPORT_LIMIT_EXCEEDED",
      );
    }

    // サーバ側で強制: 送付可のみ・アーカイブ除外(クライアント指定は無視)。
    where.dmStatus = "send";
    where.isArchived = false;

    const orderBy = buildPropertyListOrderBy(query);

    // 上限判定は「最終CSV行数=送付先住所グループ数」で2段ガード(旧exportの方式と同一)。
    const eligibleOwnerWhere = { owner: { isArchived: false } };
    const mailableOwnerWhere = {
      // ⚠現住所があれば送れる。登記上が空でも現住所があれば対象に含める
      //   （逆に登記上だけでも送れる）。どちらも無い所有者だけを外す。
      owner: {
        isArchived: false,
        OR: [{ address: { not: "" } }, { currentAddress: { not: "" } }],
      },
    };
    const whereWithMailableOwners = {
      ...where,
      AND: [
        ...(where.AND ?? []),
        { propertyOwners: { some: mailableOwnerWhere } },
      ],
    };

    const properties = mgmtShortCircuitEmpty
      ? []
      : await prisma.property.findMany({
          where: whereWithMailableOwners,
          select: {
            id: true,
            address: true,
            propertyType: true,
            propertyOwners: {
              where: { owner: { isArchived: false } },
              select: {
                isPrimary: true,
                relationship: true,
                owner: {
                  select: {
                    // 控えは owner の id だけを保存する(氏名・住所はCSV生成時に現在値を読む)。
                    id: true,
                    name: true,
                    nameKana: true,
                    zip: true,
                    address: true,
                    // ⚠宛先は現住所を優先して解決するため両方を取る（select 漏れは無言の劣化＝
                    //   型は optional で通るのに現住所が常に undefined になり登記上へ戻り続ける）。
                    currentZip: true,
                    currentAddress: true,
                    corporateNumber: true,
                  },
                },
              },
              orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
            },
          },
          orderBy,
          take: MAX_DM_EXPORT_ROWS + 1,
        });

    if (properties.length > MAX_DM_EXPORT_ROWS) {
      throw new ApiError(
        400,
        "出力対象が上限（10,000件）を超えています。検索条件で絞り込んでください。",
        "EXPORT_LIMIT_EXCEEDED",
      );
    }

    type OwnerWithId = DmRowPropertyOwner & { owner: { id: string } };
    const grouped = properties.map((p) => ({
      property: p,
      ...groupPropertyOwnersByAddress(p.propertyOwners as OwnerWithId[]),
    }));

    let mailablePropertyCount = 0;
    let skippedCount = 0;
    let totalRows = 0;
    for (const g of grouped) {
      if (g.property.propertyOwners.length === 0) {
        skippedCount += 1;
        continue;
      }
      if (g.groups.length === 0) continue;
      mailablePropertyCount += 1;
      totalRows += g.groups.length;
    }

    if (totalRows > MAX_DM_EXPORT_ROWS) {
      throw new ApiError(
        400,
        "出力対象が上限（10,000件）を超えています。検索条件で絞り込んでください。",
        "EXPORT_LIMIT_EXCEEDED",
      );
    }

    // 控えの item を組み立て(1送付先住所グループ=1item)。id はアプリ側で採番し連関に使う。
    const items: Array<{
      id: string;
      propertyId: string;
      ownerId: string;
      groupOwnerIds: string[];
    }> = [];
    for (const g of grouped) {
      for (const group of g.groups) {
        const rep = selectGroupRepresentative(group) as OwnerWithId;
        items.push({
          id: randomUUID(),
          propertyId: g.property.id,
          ownerId: rep.owner.id,
          groupOwnerIds: group.map((po) => (po as OwnerWithId).owner.id),
        });
      }
    }

    // 監査用の filters は allowlist キーのみ(PII を含み得る mgmtId/keyword は保存しない)。
    const filtersForLog: Record<string, string | number | boolean> = {
      dmStatus: "send",
    };
    for (const key of AUDIT_FILTER_KEYS) {
      const value = query[key];
      if (value !== undefined) filtersForLog[key] = value;
    }

    const batchId = randomUUID();
    let excludedTerminalCount = 0;
    // 業者(名簿・国交省の一覧)と同じ名前の所有者で外した宛先数(2026-11-09)
    let excludedAgentNameCount = 0;
    // 名前に謄本の外字(私用領域の字)がある所有者で外した宛先数(2026-11-11)
    let excludedGaijiNameCount = 0;
    // 名前が自治体・国の所有者で外した宛先数(2026-11-24)
    let excludedPublicNameCount = 0;
    // 同じ所有者あての2通目として外した宛先数(2026-11-16)と、そのために DM判断を「送付不可」にする物件
    let excludedSecondLetterCount = 0;
    let demoteIds: string[] = [];
    let savedRowCount = items.length;
    try {
      await prisma.$transaction(async (tx) => {
        const rawTx = tx as unknown as RawTx;
        // レースの最終防衛: attemptKey を FOR UPDATE で照会(確定APIと行ロックで直列化)。
        // 通常は0行=何もロックしないため、後続の Owner→物件の順序規約と衝突しない。
        const existing = await tx.$queryRaw<
          { id: string; confirmed_at: Date | null }[]
        >`SELECT id, confirmed_at FROM dm_export_batches WHERE attempt_key = ${body.attemptKey} AND created_by = ${session.id}::uuid FOR UPDATE`;
        if (existing.length > 0) {
          // 並行 POST が先に作った: 下の catch と同じ扱いにするため P2002 相当で抜ける。
          throw Object.assign(new Error("attempt_key exists"), {
            code: "P2002_LIKE",
          });
        }
        // 名寄せと直列化して控えを保存する(#364 R7): 無ロックで保存すると、物件読取と
        // INSERT の間に統合が commit した場合に archive 済み所有者の id が控えに入り、
        // DL が恒久的にグループ不一致 409 になる。Owner(FOR SHARE・id順)→物件親行
        // (FOR SHARE・id順)を取ってからリンクを再検証し、変わっていたら 409 で再試行させる。
        await lockOwnersForShare(rawTx, items.flatMap((it) => it.groupOwnerIds));
        await lockPropertiesForShare(rawTx, items.map((it) => it.propertyId));
        const currentLinks = await tx.propertyOwner.findMany({
          where: {
            propertyId: { in: [...new Set(items.map((it) => it.propertyId))] },
            owner: { isArchived: false },
          },
          select: { propertyId: true, ownerId: true },
        });
        const linkSet = new Set(
          currentLinks.map((l) => `${l.propertyId}\u0000${l.ownerId}`),
        );
        const stale = items.some(
          (it) =>
            !it.groupOwnerIds.every((oid) =>
              linkSet.has(`${it.propertyId}\u0000${oid}`),
            ),
        );
        if (stale) {
          throw new ApiError(
            409,
            "宛先の状態が変わりました。もう一度お試しください",
            "RETRY",
          );
        }
        // 拒否・宛先不明(terminal反響)の付いた宛先グループは控え作成時に除外する
        // (@codex #366 R4 P1)。DL時の検査(2)だけだと、拒否(物件の dmStatus を変えない)を
        // 含む検索条件は再出力しても同じ宛先を含み続け、恒久的に 409 で出力不能になる。
        // 所有者横断(代表 owner_id+共有者連関 log_owners の両経路)+所有者紐づけの無い
        // terminal 記録(個別記録の拒否など)は物件単位(#366 R6)。Owner FOR SHARE
        // 保持中に読む=terminal writer(Owner FOR UPDATE)と直列化(R47)。
        // ⚠実装は terminal-exclusion.ts の 1 本(売却DM=B と共用)。2026-08-16 に
        // 「A にはあるこの除外が B に無い」穴が見つかったため、条件を 2 か所に書かない。
        const exclusionSets = await findTerminalExclusions(
          tx as unknown as TerminalExclusionTx,
          items.flatMap((it) => it.groupOwnerIds),
          items.map((it) => it.propertyId),
        );
        // 業者と同じ名前の所有者も同じ集合で外す(住所に関係なく・2026-11-09)。件数は理由ごとに分ける。
        const reasons = items.map((it) =>
          dmExclusionReason(exclusionSets, {
            propertyId: it.propertyId,
            ownerIds: [it.ownerId, ...it.groupOwnerIds],
          }),
        );
        // 同じ所有者あての2通目を外す(2026-11-16 発注者決定・second-letter.ts)。上の理由に当たらない宛先だけを見る
        // (両方に当たるときは上の理由で数える)。比べる相手はシステム全体の送付可の物件。
        // 新しい物件の手紙が実際に届くときだけ外す(今回の対象に無い物件も、拒否などで出ないなら外す理由にしない)。
        const second = await resolveSecondLetters(
          tx as unknown as ResolveSecondLetterTx,
          items.map((it, i) => ({
            propertyId: it.propertyId,
            ownerIds: [...new Set([it.ownerId, ...it.groupOwnerIds])],
            eligible: reasons[i] === null,
          })),
        );
        const survivingItems = items.filter((_, i) => reasons[i] === null && !second[i]);
        excludedSecondLetterCount = second.filter(Boolean).length;
        demoteIds = propertiesToDemote(
          items.map((it, i) => ({
            propertyId: it.propertyId,
            outcome: second[i] ? "second" : reasons[i] === null ? "kept" : "other",
          })),
        );
        excludedTerminalCount = reasons.filter((r) => r === "terminal").length;
        excludedAgentNameCount = reasons.filter((r) => r === "agent_name").length;
        excludedGaijiNameCount = reasons.filter((r) => r === "gaiji_name").length;
        excludedPublicNameCount = reasons.filter((r) => r === "public_name").length;
        savedRowCount = survivingItems.length;

        await tx.dmExportBatch.create({
          data: {
            id: batchId,
            dmType: "owner_address",
            filters: filtersForLog,
            rowCount: survivingItems.length,
            createdBy: session.id,
            attemptKey: body.attemptKey,
            // 再送候補の絞り込みから作られた控えか(設計§4)。DL時に候補述語を
            // 再評価する材料=作成〜DLの間に送付が入った宛先を配らない。
            resendFilterApplied: query.resendOnly === "1",
          },
        });
        if (survivingItems.length > 0) {
          await tx.dmExportBatchItem.createMany({
            data: survivingItems.map((it, index) => ({
              id: it.id,
              batchId,
              // 検索の並び順を保存(CSV は常にこの順で描画する=#364 R5)。
              position: index,
              propertyId: it.propertyId,
              ownerId: it.ownerId,
            })),
          });
          await tx.dmExportBatchItemOwner.createMany({
            data: survivingItems.flatMap((it) =>
              it.groupOwnerIds.map((ownerId) => ({ itemId: it.id, ownerId })),
            ),
            skipDuplicates: true,
          });
        }
      });
    } catch (e) {
      // unique(attempt_key) 衝突 = 並行 POST の敗者。勝者の控えを取り直して同じ応答にする。
      const code = (e as { code?: string }).code;
      if (code === "P2002" || code === "P2002_LIKE") {
        const winner = await prisma.dmExportBatch.findFirst({
          where: { attemptKey: body.attemptKey, createdBy: session.id },
          select: { id: true, rowCount: true, confirmedAt: true },
        });
        if (winner) {
          if (winner.confirmedAt) {
            throw new ApiError(
              409,
              "この出力は確定済みです。もう一度出力し直してください",
              "ALREADY_CONFIRMED",
            );
          }
          return apiResponse({
            batchId: winner.id,
            rowCount: winner.rowCount,
            skippedCount: 0,
            skippedAddressMissingCount: 0,
            reused: true,
            unsubscribeUrlAvailable: await isUnsubscribeUrlAvailable(),
          });
        }
      }
      throw e;
    }

    // 2通目として宛先がすべて外れた物件の DM判断を「送付不可」にする(控えの保存が済んだあと・1件ずつ)。
    // ⚠宛名CSVは物件の編集権限(property:write)が無くても出せる。DM判断は物件の編集で変える項目なので、
    //   編集権限のある人のときだけ書く(無い人のときは宛先を外すだけ=次に出すときもまた外れる)。
    //   売却DMの作成は、もともと編集権限が要る(requireSaleDmWriteAccess と同じ門)。
    const demotedSecondLetterCount = hasPermission(permissions, "property", "write")
      ? await demoteSecondLetterProperties(demoteIds, session.id)
      : 0;

    // 監査用カウント(旧 export と同じ意味・成功確定後のみ実行)。
    let skippedAddressMissingCount = 0;
    if (!mgmtShortCircuitEmpty) {
      skippedCount += await prisma.property.count({
        where: {
          ...where,
          AND: [
            ...(where.AND ?? []),
            { propertyOwners: { none: eligibleOwnerWhere } },
          ],
        },
      });
      skippedAddressMissingCount = await prisma.propertyOwner.count({
        where: {
          // ⚠「住所なし」= 登記上も現住所も無い。片方でもあれば送れるので数えない
          //   （数えると、送れる相手を「住所なしで除外」と誤って報告する）。
          owner: {
            isArchived: false,
            AND: [
              { OR: [{ address: null }, { address: "" }] },
              { OR: [{ currentAddress: null }, { currentAddress: "" }] },
            ],
          },
          property: where,
        },
      });
    }

    // 監査は操作事実のみ(検索条件は batch.filters に保存済み・PIIなし)。
    await writeAuditLog({
      userId: session.id,
      action: "dm_batch_create",
      targetTable: "dm_export_batches",
      targetId: batchId,
      detail: {
        batchId,
        count: savedRowCount,
        excludedTerminal: excludedTerminalCount,
        // ⚠監査の鍵に "Name" を含めると個人情報として伏せられる → excludedAgent
        excludedAgent: excludedAgentNameCount,
        excludedGaiji: excludedGaijiNameCount,
        excludedPublic: excludedPublicNameCount,
        // 同じ所有者あての2通目で外した宛先数・そのために「送付不可」にした物件数(件数のみ)
        excludedSecond: excludedSecondLetterCount,
        demotedSecond: demotedSecondLetterCount,
        reused: false,
        createdAt: new Date().toISOString(),
      },
    });

    return apiResponse({
      batchId,
      rowCount: savedRowCount,
      skippedCount,
      skippedAddressMissingCount,
      // 拒否・宛先不明の反響で自動除外した宛先数(UI が平易な文言で表示する)
      excludedTerminalCount,
      // 業者と同じ名前の所有者で自動除外した宛先数
      excludedAgentNameCount,
      // 名前に外字がある所有者で自動除外した宛先数
      excludedGaijiNameCount,
      // 名前が自治体・国の所有者で自動除外した宛先数
      excludedPublicNameCount,
      // 同じ所有者あての2通目として自動除外した宛先数と、DM判断を「送付不可」にした物件数
      excludedSecondLetterCount,
      demotedSecondLetterCount,
      reused: false,
      mailablePropertyCount,
      unsubscribeUrlAvailable: await isUnsubscribeUrlAvailable(),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
