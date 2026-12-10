import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma";
import { CAMPAIGN_RESULT_META_KEY } from "@/lib/sale-dm-letter/creation-notice";
import {
  getApiSession, getUserPermissions, getOwnerDisplayConfig, handleApiError, ApiError, parseJsonBody,
} from "@/lib/api-helpers";
import { writeAuditLog } from "@/lib/audit";
import { lockOwnersForShare, lockPropertiesForShare, type RawTx } from "@/lib/dm-batch/locks";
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
import { hasPermission } from "@/lib/permissions";
import { propertyListQuerySchema } from "@/lib/validators";
import { buildPropertyListWhere, buildPropertyListOrderBy, propertyVisibilityScopeWhere } from "@/lib/property-list-query";
import { isPlainOwnerLevel, type DmRowPropertyOwner } from "@/lib/dm-export";
import { saleDmCampaignBodySchema } from "@/lib/validators-sale-dm";
import { buildRecipientsFromProperties, capRecipientsByProperty } from "@/lib/sale-dm-letter/recipients";
import { resolveSender, isSenderConfigured } from "@/lib/sale-dm-letter/sender";
import { MAX_GENERATE_ITEMS, resolveLetterModel } from "@/lib/sale-dm-letter";
import { resolveTrackingBaseUrl, resolveLpUrl } from "@/lib/sale-dm-letter/tracking";
import { loadSaleDmConfig } from "@/lib/sale-dm-letter/config-store";
import { SaleDmError } from "@/lib/sale-dm-letter/types";
import { isScenarioCampaign, isValidScenarioPair } from "@/lib/sale-dm-letter/scenario-campaign";
import {
  checkScenarioReady, attachScenario, lockAllScenariosForShare, loadScenariosForCopy, copyScenarioIntoCampaign,
} from "@/lib/sale-dm-letter/scenario-copy";
import { resolveScenario } from "@/lib/sale-dm-letter/scenario-resolve";
import { isPropertyScopedRole, canAccessPropertyRecord } from "@/lib/property-access";
import { randomBytes } from "crypto";
import { requireSaleDmAccess } from "@/lib/sale-dm-letter/route-guard";
import { listOwnCampaigns, parseCampaignCursor, type CampaignListDb } from "@/lib/sale-dm-letter/campaign-list";
import { findDeletableCampaignIds, type CampaignDeleteListDb } from "@/lib/sale-dm-letter/campaign-delete";

// 冪等再返却でも作成時と同じ件数(excludedTerminal 等)を返すための結果メタの取り出し。
// 応答が届かず client が同キーで再試行したとき {campaignId} だけ返すと「◯件除外しました」の
// 通知が消える(@codex #384 R1 P2)。schema に列を増やさず(migration は別承認のため)、
// filterSnapshot(Json)へ同居させる。発送の画面も除外の件数だけをここから読む(creation-notice.ts・2026-12-09)。
const RESULT_META_KEY = CAMPAIGN_RESULT_META_KEY;
/** 選んだ宛先がすべて自動で外れ、その中に「同じ所有者あての2通目」があったときの文言(拒否などが混ざることもある)。 */
const ALL_SECOND_LETTER_MESSAGE =
  "選択した宛先はすべて自動で除外されました。同じ所有者が、登録の新しい別の物件を「送付可」でお持ちの宛先があります(手紙は新しい物件から送ります。宛先が残らなかった物件のDM判断は「送付不可」にしました)。ほかに「拒否・宛先不明」などの記録で外れた宛先が含まれることがあります";
const idempotentPayload = (id: string, snapshot: unknown): Record<string, unknown> => {
  const meta =
    snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
      ? (snapshot as Record<string, unknown>)[RESULT_META_KEY]
      : undefined;
  return {
    campaignId: id,
    idempotent: true, blankBodyCount: 0, lpMissingScenarios: [], scenarioCounts: {}, // 種類なし(メタに無い)も同じ形で返す
    ...(meta && typeof meta === "object" && !Array.isArray(meta)
      ? (meta as Record<string, unknown>)
      : {}),
  };
};

// 自分が作った発送の一覧(画面すっきり化 第1回・2026-10-15)。作った発送をあとで開き直す入口。
// 門は個別の画面(GET campaigns/[id])と同じ requireSaleDmAccess、範囲は作成者本人のみ。
// 返すのは名前・状態・日時・件数だけ(宛先PIIは載せない)=閲覧の監査は個別の画面を開いたときに付く。
// 100件ずつ。続きは ?before=<前ページの nextBefore>(古い発送も開き直せる・@codex #517)。
export async function GET(request: NextRequest) {
  try {
    const { session, permissions } = await requireSaleDmAccess();
    const before = parseCampaignCursor(request.nextUrl.searchParams.get("before"));
    const page = await listOwnCampaigns(prisma as unknown as CampaignListDb, session, before);
    // 削除ボタンの目安(2026-12-11)。消せるのは書き込みの門を通る人だけ(DELETE と同じ)なので、その人にだけ数える。
    if (hasPermission(permissions, "property", "write")) {
      const deletable = await findDeletableCampaignIds(
        prisma as unknown as CampaignDeleteListDb,
        page.campaigns.map((c) => c.id),
        session,
      );
      page.campaigns = page.campaigns.map((c) => ({ ...c, deletable: deletable.has(c.id) }));
    }
    return NextResponse.json(page, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return handleApiError(e);
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);

    // 権限ゲート(副作用なし)。dm-export と同一の4種。
    if (!hasPermission(permissions, "property", "read")) throw new ApiError(403, "物件一覧の閲覧権限がありません", "FORBIDDEN");
    if (!hasPermission(permissions, "csv_export", "read")) throw new ApiError(403, "CSV エクスポートの権限がありません", "FORBIDDEN");
    if (!hasPermission(permissions, "csv_export_personal", "read")) throw new ApiError(403, "個人情報を含む出力の権限がありません", "FORBIDDEN");
    if (!hasPermission(permissions, "owner", "read")) throw new ApiError(403, "所有者情報の閲覧権限がありません", "FORBIDDEN");
    // 書き込み門(設計 §2.5)。これまでの実質的な門は sale_dm:generate だったが、外部AI方式では
    // 生成なしで一式が作れるため、閲覧権限だけの利用者がキャンペーンを作れてしまう。
    if (!hasPermission(permissions, "property", "write")) throw new ApiError(403, "物件情報の編集権限がありません", "FORBIDDEN");

    // ⚠AI直結の生成は廃止した(設計 §2.1)ので sale_dm:generate は要求しない。
    //   このゲートの根拠は「課金 + オーナーPIIを外部APIへ送る」ことだったが、外部AI方式は
    //   どちらも無い(文面はプロンプトを表示して手元で作り、貼り付ける)。書込門は property:write。

    const ownerDisplayConfig = await getOwnerDisplayConfig(session.id, permissions);
    if (!isPlainOwnerLevel(ownerDisplayConfig.name) || !isPlainOwnerLevel(ownerDisplayConfig.zip) || !isPlainOwnerLevel(ownerDisplayConfig.address)) {
      throw new ApiError(403, "DM作成に必要な所有者情報(氏名・郵便番号・住所)の表示権限がありません", "FORBIDDEN");
    }

    // 売却DM 設定は DB→env で解決(管理画面で設定された値を反映)。未設定なら fail-closed(503)。DB に何も書かない。
    const saleDmCfg = await loadSaleDmConfig();
    // ⚠AI設定(provider/APIキー)はもう要求しない。必要なのは印刷の前提(追跡URL・LP・差出人)だけ。
    // 印刷の郵送QRには絶対URL(追跡URL / LP URL)が必須。これらが未設定/不正だと、生成(課金)しても印刷 route が
    // 503 で出力できず、印刷不能な下書きに課金されるだけになる。有料生成の前に印刷必須URLも確認し、揃っていなければ
    // 生成を始めずに fail-closed(503)する(印刷 route と同じ前提)。
    if (!resolveTrackingBaseUrl(saleDmCfg) || !resolveLpUrl(saleDmCfg)) {
      throw new ApiError(503, "印刷に必要なURL(SALE_DM_TRACKING_BASE_URL / SALE_DM_LP_URL)が未設定です", "PRINT_URL_NOT_CONFIGURED");
    }

    // 不正JSON は parseJsonBody で 400(request.json() の素の 500 を避ける。他 mutation route と統一)。
    const body = saleDmCampaignBodySchema.parse(await parseJsonBody(request));
    // ⚠**課金確認(confirmed:true)は要求しない**（@codex #376 R6）。この門の根拠は
    //   「有料AI呼び出し + オーナーPII の外部送信」だったが、外部AI方式ではどちらも起きない
    //   （作るのは本文が空の宛先一覧だけ）。要求を残すと、新しい意味に従うAPI利用者が
    //   「もう起きない課金とPII送信」を認めない限り 400 になる。フィールド自体は
    //   後方互換のため schema に残すが（送られても無視）、判定はしない。
    // 差出人は env 既定(SALE_DM_SENDER_NAME/CONTACT)のみを使う。印刷・再生成も resolveSender(env)を使い、
    // body 指定の差出人は保存されず印刷で env 既定にズレる(不整合)ため、body の抜け道は塞ぎ env を必須にする。
    // 未設定なら使えない手紙を有料生成しないよう生成前に fail-closed(503・印刷URL チェックと同方針・Codex R33)。
    if (!isSenderConfigured(saleDmCfg)) {
      throw new ApiError(503, "差出人情報(差出人名 / 連絡先)が未設定です", "SENDER_NOT_CONFIGURED");
    }
    // 冪等性: client が作成試行ごとに安定生成したキー。同キーで既に作成済みなら、有料生成を再実行せず
    // 既存 campaign を返す(再送信/別タブ/連打での二重課金・二重作成を防ぐ)。キー未指定なら従来通り。
    const idempotencyKey = body.idempotencyKey;
    if (idempotencyKey) {
      const existing = await prisma.dmCampaign.findUnique({ where: { idempotencyKey }, select: { id: true, createdBy: true, status: true, createdAt: true, filterSnapshot: true } });
      if (existing) {
        if (existing.createdBy !== session.id) throw new ApiError(409, "この作成キーは既に使用されています", "IDEMPOTENCY_CONFLICT");
        // status!=="draft"(=ready 以降)= 生成+保存が完了済み → そのまま返す(冪等)。
        if (existing.status !== "draft") {
          return NextResponse.json(idempotentPayload(existing.id, existing.filterSnapshot), { headers: { "Cache-Control": "no-store" } });
        }
        // status==="draft" = クレーム後・保存完了前。並行生成中(ライブ)か、プロセス死の孤児か区別が要る。
        // 生成時間を大きく超えて古い(STALE_MS 超)draft のみ孤児として削除し作り直す。
        // まだ新しい draft は並行生成中とみなし削除せず 409(再試行を促す。完了すれば ready で冪等返却)。ライブの
        // クレームを消すと同キーの2リクエストが二重に有料生成し冪等性が破れる(Codex 指摘)ため、必ず新旧を判定する。
        //
        // ⚠STALE_MS は生成の worst-case から**導出**する（総点検P3）。固定値(旧10分)だと、
        // ⚠AI生成を廃止したので、作成は DB 作業だけになった(設計 §2.1)。以前は AI の
        //   timeout×リトライから算出していたが、その根拠が無くなったので固定の短い窓にする。
        //   短すぎると「進行中のクレームを孤児と誤判定→削除→同キーで再作成」になるため、
        //   大量件数の保存でも十分に収まる 2 分を採る。
        const STALE_MS = 2 * 60 * 1000;
        if (Date.now() - new Date(existing.createdAt).getTime() < STALE_MS) {
          throw new ApiError(409, "同じ作成キーの処理が進行中です。少し待って再試行してください", "CAMPAIGN_PROCESSING");
        }
        // ⚠孤児削除は status=draft 条件付きで行う（総点検P3）。無条件 delete だと、
        // この読み取りと削除のすき間に生成側の保存 tx が ready を確定した場合に、
        // **完成済みキャンペーンを下書きごとカスケード削除**してしまう(variant/draft は
        // onDelete: Cascade)。count=0 = 削除の瞬間に draft でなくなっていた(または
        // 他リクエストが先に孤児を回収した)ので、読み直して完了済みなら冪等返却、
        // それ以外は 409 で再試行を促す。
        const del = await prisma.dmCampaign.deleteMany({ where: { id: existing.id, status: "draft" } });
        if (del.count === 0) {
          const settled = await prisma.dmCampaign.findUnique({ where: { id: existing.id }, select: { status: true, filterSnapshot: true } });
          if (settled && settled.status !== "draft") {
            return NextResponse.json(idempotentPayload(existing.id, settled.filterSnapshot), { headers: { "Cache-Control": "no-store" } });
          }
          throw new ApiError(409, "同じ作成キーの処理が進行中です。少し待って再試行してください", "CAMPAIGN_PROCESSING");
        }
      }
    }
    // 対象の決め方: (A) チェックで選んだ propertyIds があればそれを対象にする(明示選択優先)。無ければ
    // (B) 従来どおり絞り込み条件(filters)から送付可(send)物件を対象にする(後方互換)。手紙を作れるのは
    // 所有者に住所がある物件のみ(共通の mailableOwner)。
    // ⚠現住所があれば送れる。登記上が空でも現住所があれば対象に含める。
    const mailableOwner = { propertyOwners: { some: { owner: { isArchived: false, OR: [{ address: { not: "" } }, { currentAddress: { not: "" } }] } } } };
    // 生成(課金)は物件単位で最大 MAX_GENERATE_ITEMS(=50)通に抑える(下の capRecipientsByProperty)。物件を途中で
    // 分断しないので、共有者多数の1物件が数百通に膨らむ同期生成の暴走(Codex R9-P1)も、宛先が欠けたまま保存され
    // 再バッチで二重生成される事故(Codex R8)も防ぐ。上限は両経路で共通。
    // 明示選択(propertyIds)は take せず全件取得して「対象外(住所なし/送付可でない等)」件数を正確に数える。
    // filters 経路は該当が数千件になり得るので take:MAX+1 で取得を絞る。
    const explicitSelection = !!(body.propertyIds && body.propertyIds.length > 0);
    // whereClause は buildPropertyListWhere の where と同型(既存実装に合わせ緩い型)。mgmt短絡時は null。
    let whereClause: Awaited<ReturnType<typeof buildPropertyListWhere>>["where"] | null;
    let orderBy: ReturnType<typeof buildPropertyListOrderBy> = [{ updatedAt: "desc" }, { id: "asc" }];
    if (body.propertyIds && body.propertyIds.length > 0) {
      // チェックで選んだ物件が対象。field_staff の可視スコープは適用する。DM は「送付可(send)」の物件にのみ生成する
      // (filters 経路と同じ不変条件＝アプリのDMモデル)。一覧は全ステータス表示ゆえ、未判断(hold)/送付不可(no_send)を
      // うっかり選んでも、有料AI生成+オーナーPII送信はしない(Codex R2/R6)。対象外は結果的に外れ、件数を UI で通知する。
      whereClause = { id: { in: body.propertyIds }, isArchived: false, dmStatus: "send", ...mailableOwner };
      const scope = propertyVisibilityScopeWhere(session);
      if (scope) whereClause.AND = [scope];
    } else {
      const query = propertyListQuerySchema.parse(body.filters ?? {});
      // 絞り込みが明示的に send 以外(hold/no_send)を指すなら黙って send へ上書きせず 400
      // (確認ダイアログの対象と実際の生成対象のズレを防ぐ)。
      if (query.dmStatus !== undefined && query.dmStatus !== "send") {
        throw new ApiError(400, "送付可(dmStatus=send)以外の絞り込みではDMを作成できません", "INVALID_DM_STATUS_FILTER");
      }
      const { where, mgmtShortCircuitEmpty, mgmtOverflowed } =
        await buildPropertyListWhere(query, session);
      // ⚠管理ID の一致が上限を超えて切り捨てられているときは、AI 生成 (課金) の
      // 前に止める (@codex #330 R3)。ここは並べ替えたうえで先頭 50 件を選ぶが、
      // その母集団が「取込行の並び順で先頭 10,000 件」に化けているため、
      // **本来選ばれるべきでない宛先に有料で文面を作って送る**ことになる。
      if (mgmtOverflowed) {
        throw new ApiError(
          400,
          "管理IDに一致する物件が多すぎます（上限10,000件）。管理IDをより具体的に指定するか、他の条件で絞り込んでください。",
          "MGMT_ID_LIMIT_EXCEEDED",
        );
      }
      orderBy = buildPropertyListOrderBy(query);
      if (mgmtShortCircuitEmpty) {
        whereClause = null;
      } else {
        where.dmStatus = "send";
        where.isArchived = false;
        whereClause = { ...where, AND: [...(where.AND ?? []), mailableOwner] };
      }
    }

    const properties = whereClause === null ? [] : await prisma.property.findMany({
      where: whereClause,
      select: {
        id: true, address: true, propertyType: true, roomNo: true,
        propertyOwners: {
          where: { owner: { isArchived: false } },
          select: { isPrimary: true, relationship: true, owner: { select: { id: true, name: true, nameKana: true, zip: true, address: true, currentZip: true, currentAddress: true, corporateNumber: true } } },
          orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
        },
      },
      orderBy,
      // 明示選択(propertyIds)は take せず全件取得(対象外件数を正確に数えるため・生成は下で max=50 に切詰)。
      // filters 経路は該当多数になり得るので take:MAX+1(+1 は truncated 検出用)。
      take: explicitSelection ? undefined : MAX_GENERATE_ITEMS + 1,
    });

    // 明示選択は UI が「表示していた順」で propertyIds を送る。findMany は orderBy(既定=updatedAt desc)で返すため、
    // 上限超で物件単位に切り詰める際、ユーザーが見ていた並びの末尾でなく別の物件が落ちてしまう。propertyIds の順へ
    // 並べ替え、切り詰め対象を「選択リストの並び」に一致させる(Codex R13)。filters 経路は orderBy のままでよい。
    let orderedProperties = properties;
    if (explicitSelection && body.propertyIds) {
      const rank = new Map(body.propertyIds.map((id, i) => [id, i] as const));
      orderedProperties = [...properties].sort(
        (a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
      );
    }

    const { recipients, meta } = buildRecipientsFromProperties(
      orderedProperties as never,
      ownerDisplayConfig,
    );

    // 対象になった物件数 = 実際に宛先を1件以上作れた物件の数。DBの address:{not:""} は空白のみの住所を通すが、
    // groupPropertyOwnersByAddress は trim して空をスキップするため、そういう物件は recipient 0=対象外として数える
    // (properties.length だと過大計上=UIの「対象外」通知が出ず空キャンペーンに飛ぶ・Codex R9-P2)。
    const matchedProperties = new Set(meta.map((m) => m.propertyId)).size;
    // 物件単位で最大 MAX_GENERATE_ITEMS 通に抑える(物件を分断しない・R8/R9-P1)。切詰めは truncated で通知。
    const capped = capRecipientsByProperty(recipients, meta, MAX_GENERATE_ITEMS);
    // 宛先が1件も作れないなら、キャンペーンをクレームする前に止める。以前は宛先0件の空キャンペーンを
    // 作って画面を移しており、利用者は「均等に割り当て」を押しても何も起きない画面に取り残された
    // (2026-09-26 発注者の実機テスト)。何が足りないかを文言で返す(UI はそのまま表示する)。
    // ⚠宛先はあるのに上限で0件になった(1物件だけで住所の違う共有者が上限超)ときは別の理由で返す。
    //   「送付可・住所」の案内は当てはまらず、直しようがない(@codex #446 R3 P2)。
    if (capped.recipients.length === 0 && recipients.length > 0) {
      throw new ApiError(
        400,
        `1つの物件だけで宛先(住所の違う共有者)が${MAX_GENERATE_ITEMS}通を超えるため、売却DMを作れません。宛名CSV(DM差込CSV出力)をお使いください`,
        "TOO_MANY_RECIPIENTS_IN_PROPERTY",
      );
    }
    if (capped.recipients.length === 0) {
      throw new ApiError(
        400,
        "売却DMを作れる物件がありません。DM状態が「送付可」で、住所の入った所有者がいる物件を選んでください",
        "NO_ELIGIBLE_RECIPIENTS",
      );
    }

    // 差出人は env 既定(SALE_DM_SENDER_NAME/CONTACT)のみ。印刷・再生成も resolveSender(env)を使うため、
    // 生成も env 差出人で揃える(body 指定は非永続ゆえ使わない=印刷とのズレを防ぐ・Codex R33)。
    const sender = resolveSender(saleDmCfg);
    const genOptions = {
      ...body.options,
      senderName: sender.senderName,
      senderContact: sender.senderContact,
    };

    // 生成(課金)の前に campaign をクレーム(idempotencyKey の一意制約で同キーの二重生成を弾く)。
    // 並行リクエストは P2002 で1つに収束し、敗者は生成せず既存を返す(二重課金の防止)。
    let claimed: { id: string };
    try {
      claimed = await prisma.dmCampaign.create({
        // defaultScenarioId=「種類つきの発送」の印(作成時に一度だけ立ち、後から変わらない・設計 §3.3.0)。
        data: { name: body.name, createdBy: session.id, filterSnapshot: body.filters ?? {}, idempotencyKey: idempotencyKey ?? null, defaultScenarioId: body.defaultScenarioId ?? null },
        select: { id: true },
      });
    } catch (e) {
      if (idempotencyKey && e && typeof e === "object" && (e as { code?: unknown }).code === "P2002") {
        const won = await prisma.dmCampaign.findUnique({ where: { idempotencyKey }, select: { id: true, createdBy: true, status: true, filterSnapshot: true } });
        if (won) {
          if (won.createdBy !== session.id) throw new ApiError(409, "この作成キーは既に使用されています", "IDEMPOTENCY_CONFLICT");
          // 完了済み(ready 以降)なら冪等返却。status==="draft"=並行勝者が生成中(未完)→ 勝者の生成を壊さない
          // よう削除せず、少し待っての再試行を促す(完了すれば ready で冪等返却される・R34)。
          if (won.status !== "draft") {
            return NextResponse.json(idempotentPayload(won.id, won.filterSnapshot), { headers: { "Cache-Control": "no-store" } });
          }
          throw new ApiError(409, "同じ作成キーの処理が進行中です。少し待って再試行してください", "CAMPAIGN_PROCESSING");
        }
      }
      // 形式は正しいが台帳に無い既定の種類=外部キー違反(P2003)。500 にせず、tx 内の検査と同じ 409 で返す
      // (クレームは作られていない=何も書いていない)。
      if (body.defaultScenarioId && e && typeof e === "object" && (e as { code?: unknown }).code === "P2003") {
        throw new ApiError(409, "選んだ既定の種類は使えなくなりました。選び直してください", "SCENARIO_UNAVAILABLE");
      }
      throw e;
    }

    // クレーム確保後に生成+保存。途中で失敗(生成の総失敗 / 保存トランザクション失敗=対象物件の削除・FK・DB
    // エラー等)したらクレームを削除し、孤児 campaign(空)を残さない。UI は失敗後に同じ idempotencyKey で再試行
    // するため、空 campaign が残ると壊れた空キャンペーンに遷移してしまう。削除すれば再クレーム→再生成できる(R33)。
    let drafts: Array<{ recipient: (typeof capped.recipients)[number]; body: string; error?: string }>;
    let truncated: boolean;
    // リンク切れスキップの実数(@codex #364 R2): 黙って落とすと「生成成功」の見かけのまま
    // 手紙がDBに無い状態になる。実保存数を応答・監査に載せ、全滅なら 409 で再試行させる。
    let persistedCount = 0;
    let skippedByUnlinkCount = 0;
    // 拒否・宛先不明(terminal 反響)で除外した宛先数(応答・監査に載せる=黙って外さない)。
    let excludedTerminalCount = 0;
    // 業者(名簿・国交省の一覧)と同じ名前の所有者で外した宛先数(2026-11-09)
    let excludedAgentNameCount = 0;
    // 名前に謄本の外字(私用領域の字)がある所有者で外した宛先数(2026-11-11)
    let excludedGaijiNameCount = 0;
    // 名前が自治体・国の所有者で外した宛先数(2026-11-24)
    let excludedPublicNameCount = 0;
    // 同じ所有者あての2通目として外した宛先数(2026-11-16)と、そのために DM判断を「送付不可」にする物件
    let excludedSecondLetterCount = 0;
    let demotedSecondLetterCount = 0;
    let demoteIds: string[] = [];
    // ready にしたときに保存した filterSnapshot(「送付不可」にした件数をあとから足すため)。
    let savedSnapshot: Record<string, unknown> | null = null;
    // 種類つきの発送の結果(設計 §3.3.0)。種類なしの作成では 0/[]/{} のまま。
    let blankBodyCount = 0;
    let lpMissingScenarios: string[] = [];
    const scenarioCounts: Record<string, number> = {};
    let scenarioCount = 0;
    const defaultScenarioId = body.defaultScenarioId ?? null;
    try {
      // ⚠本文は**空のまま**作る(設計 §2.1)。文面は型ごとにプロンプトを表示 → 手元のAIで
      //   作成 → 貼り付け → その型の全宛先へ適用、の順で入れる。空本文の下書きは
      //   確定・印刷から除外される既存のガード(body != "")でそのまま守られる。
      const result = { drafts: capped.recipients.map((r) => ({ recipient: r, body: "" })) };
      drafts = result.drafts;
      truncated = capped.truncated; // 切詰めは物件単位 cap で判定(generateLetters には既に cap 済みの list を渡す)

      // 既定型 A(1つ)+ 宛先下書きを、クレーム済み campaign 配下に保存(生成成功分のみ body 入り。失敗分は空+メモ)。
      // 複数型(B/C)の追加と再割当は variants / assign route で行う。生成 route は「初期1型」を保証するのみ。
      // A/B 純度は割り当てられた variantId 基準(個別 override は本文の微修正で集計に影響しない)。
      await prisma.$transaction(async (tx) => {
        // PR-A(設計§2.2・R49 P2): 宛先生成 tx も順序規約に従い Owner(FOR SHARE・id順)→
        // 物件親行(FOR SHARE・id順)を取得し、保持したまま PropertyOwner リンクを再検証してから
        // draft+共有者連関を INSERT する。リンクの付け外しは親行ロック規約で書かれるため、
        // これで「所有者でなくなった相手への draft」が生成後の印刷検査をすり抜ける穴を塞ぐ。
        const rawTx = tx as unknown as RawTx;
        const sliced = capped.meta.slice(0, drafts.length);
        await lockOwnersForShare(rawTx, sliced.flatMap((m) => m.groupOwnerIds));
        await lockPropertiesForShare(rawTx, sliced.map((m) => m.propertyId));
        const currentLinks = await tx.propertyOwner.findMany({
          where: { propertyId: { in: [...new Set(sliced.map((m) => m.propertyId))] } },
          select: { propertyId: true, ownerId: true },
        });
        const linkSet = new Set(
          currentLinks.map((l) => `${l.propertyId}\u0000${l.ownerId}`),
        );
        // ロック保持中の再検証: グループの誰かがこの物件の所有者でなくなっていたら生成しない(下の宛先作成で使う)。
        const isStillLinked = (m: (typeof sliced)[number]) =>
          m.groupOwnerIds.length === 0 ||
          m.groupOwnerIds.every((oid) => linkSet.has(`${m.propertyId}\u0000${oid}`));
        // 拒否・宛先不明(terminal 反響)の宛先グループは**保存前に**除外する。
        // A(宛名CSV)には #366 R4 P1 で入った除外が B(売却DM)に無く、一度お断りを
        // いただいた方へ手紙が作られ得た(2026-08-16 発見・資料PR #382 の @codex 指摘)。
        // 実装は terminal-exclusion.ts の 1 本を A/B で共用(2 か所に書くと必ずずれる)。
        // ⚠Owner FOR SHARE 保持中に照会する=terminal を書く側(Owner FOR UPDATE)と直列化。
        const exclusionSets = await findTerminalExclusions(
          tx as unknown as TerminalExclusionTx,
          sliced.flatMap((m) => m.groupOwnerIds),
          sliced.map((m) => m.propertyId),
        );
        // 業者と同じ名前の所有者も同じ集合で外す(住所に関係なく・2026-11-09)。件数は理由ごと。
        const pairs = sliced.map((m, i) => ({
          m,
          d: drafts[i],
          reason: dmExclusionReason(exclusionSets, {
            propertyId: m.propertyId,
            // 代表と共有者の両方で判定(A と同じ)。所有者横断=別物件での拒否も効く。
            ownerIds: [m.representativeOwnerId, ...m.groupOwnerIds].filter(
              (v): v is string => typeof v === "string" && v.length > 0,
            ),
          }),
        }));
        // 同じ所有者あての2通目を外す(2026-11-16 発注者決定・second-letter.ts=A と共用)。上の理由に当たらない宛先だけ。
        // 比べる相手はシステム全体の送付可の物件(1回50通までなので、もう一方が今回の対象に無いことがある)。
        // 新しい物件の手紙が実際に届くときだけ外す(今回の対象に無い物件も、拒否などで出ないなら外す理由にしない)。
        // 所有者のつながりが変わっていた宛先(下で作らない)は、2通目にも、ほかの宛先を外す理由にもしない。
        const secondFlags = await resolveSecondLetters(
          tx as unknown as ResolveSecondLetterTx,
          pairs.map(({ m, reason }) => ({
            propertyId: m.propertyId,
            ownerIds: [
              ...new Set(
                [m.representativeOwnerId, ...m.groupOwnerIds].filter(
                  (v): v is string => typeof v === "string" && v.length > 0,
                ),
              ),
            ],
            eligible: reason === null && isStillLinked(m),
          })),
        );
        const surviving = pairs.filter((_, i) => pairs[i].reason === null && !secondFlags[i]);
        excludedSecondLetterCount = secondFlags.filter(Boolean).length;
        demoteIds = propertiesToDemote(
          pairs.map(({ m, reason }, i) => ({
            propertyId: m.propertyId,
            // 所有者のつながりが変わっていた宛先は "unknown"=その物件は「送付不可」にしない。
            outcome: reason !== null ? "other" : secondFlags[i] ? "second" : isStillLinked(m) ? "kept" : "unknown",
          })),
        );
        excludedTerminalCount = pairs.filter(({ reason }) => reason === "terminal").length;
        excludedAgentNameCount = pairs.filter(({ reason }) => reason === "agent_name").length;
        excludedGaijiNameCount = pairs.filter(({ reason }) => reason === "gaiji_name").length;
        excludedPublicNameCount = pairs.filter(({ reason }) => reason === "public_name").length;
        // 全宛先が除外 → 空のキャンペーンを作らない。RECIPIENTS_CHANGED(409=再試行)とは
        // 別の恒久的な状態なので、原因が分かる文言で 400 を返す(catch がクレームを削除)。
        if (surviving.length === 0 && pairs.length > 0) {
          throw new ApiError(
            400,
            excludedSecondLetterCount > 0
              ? ALL_SECOND_LETTER_MESSAGE
              : excludedAgentNameCount === 0 && excludedGaijiNameCount === 0 && excludedPublicNameCount === 0
              ? "選択した宛先はすべて「拒否・宛先不明」の記録があるため除外されました(その方の別物件での記録も含みます)。物件のDM送付履歴をご確認ください"
              : "選択した宛先はすべて、「拒否・宛先不明」の記録があるか、所有者が業者(業者の名簿・国交省の業者一覧)と同じ名前か、自治体・国が持ち主か、所有者の名前か住所に読めない字(外字)があるため除外されました",
            excludedSecondLetterCount > 0 ? "ALL_EXCLUDED_SECOND_LETTER" : "ALL_EXCLUDED_TERMINAL",
          );
        }
        // ── 種類つきの発送(設計 §3.3・§3.3.0・§3.3.1)。種類なしはこの分岐に入らない=台帳を読まない。
        //   順: 所有者→物件(上で FOR SHARE 済み)→ 物件の読み直し → 台帳の全行 FOR SHARE → 台帳の読み込み。
        //   判定・差し込み・担当範囲には、ロック後にここで読み直した物件の値と台帳だけを使う。
        let scenarioPlan: {
          freshById: Map<string, { address: string | null; propertyType: string | null }>;
          scenarioByProperty: Map<string, string>;
          copied: Map<string, { name: string; letterVariantId: string; lpVariantId: string | null; template: string }>;
          lpVariants: Array<{ id: string; scenarioId: string }>;
        } | null = null;
        if (isScenarioCampaign({ defaultScenarioId })) {
          // 所有者リンク切れで宛先が1件も作られない物件は、種類の判定・写し・件数に入れない
          // (作られない宛先のために作成を止めたり、使われない型を写したりしない)。
          const survivingPropertyIds = [...new Set(surviving.filter(({ m }) => isStillLinked(m)).map(({ m }) => m.propertyId))];
          const fresh = await tx.property.findMany({
            where: { id: { in: survivingPropertyIds } },
            select: { id: true, address: true, propertyType: true, dmScenarioId: true, introductionRoute: true, createdBy: true, assignedTo: true },
          });
          // 読み直せない物件がある/現場担当の担当範囲から外れた=事前の確認と食い違う → 書かずに再試行させる。
          if (
            fresh.length !== survivingPropertyIds.length ||
            (isPropertyScopedRole(session.role) && fresh.some((p) => !canAccessPropertyRecord(session, p)))
          ) {
            throw new ApiError(409, "対象の物件が変わりました。もう一度お試しください", "RECIPIENTS_CHANGED");
          }
          await lockAllScenariosForShare(tx);
          const scenarios = await loadScenariosForCopy(tx);
          const rows = scenarios.map((s) => ({ id: s.id, name: s.name, autoKey: s.autoKey, active: s.active, deletedAt: s.deletedAt }));
          const def = scenarios.find((s) => s.id === defaultScenarioId);
          if (!def || !def.active || def.deletedAt) {
            throw new ApiError(409, "選んだ既定の種類は使えなくなりました。選び直してください", "SCENARIO_UNAVAILABLE");
          }
          const scenarioByProperty = new Map<string, string>();
          for (const p of fresh) {
            const r = resolveScenario({ propertyScenarioId: p.dmScenarioId, introductionRoute: p.introductionRoute, propertyType: p.propertyType, defaultScenarioId, scenarios: rows });
            if (!r.ok) {
              throw new ApiError(409, "物件のDMの種類を確かめてください(使えない種類が指定されています)", "PROPERTY_SCENARIO_MISSING");
            }
            scenarioByProperty.set(p.id, r.scenarioId);
          }
          const used = [...new Set(scenarioByProperty.values())].map((id) => scenarios.find((s) => s.id === id)!);
          const notReady = used.filter((s) => !checkScenarioReady(s).ok).map((s) => s.name);
          if (notReady.length > 0) {
            // ApiError は詳細の引数を持たない(第4引数は providerCode)ので、種類名はメッセージにだけ入れる。
            throw new ApiError(409, `手紙の文面がまだ登録されていないDMの種類があります: ${notReady.join("、")}`, "SCENARIO_NOT_READY");
          }
          const copied = new Map<string, { name: string; letterVariantId: string; lpVariantId: string | null; template: string }>();
          for (const s of used) {
            // 本文は写しが返す本文(作成では必ず新しく写す=台帳の本文と同じ)。
            copied.set(s.id, { name: s.name, ...(await copyScenarioIntoCampaign(tx, claimed.id, s)) });
          }
          lpMissingScenarios = used.filter((s) => copied.get(s.id)!.lpVariantId === null).map((s) => s.name);
          scenarioCount = used.length;
          const lpVariants = [...copied.entries()]
            .filter(([, c]) => c.lpVariantId !== null)
            .map(([scenarioId, c]) => ({ id: c.lpVariantId!, scenarioId }));
          scenarioPlan = { freshById: new Map(fresh.map((p) => [p.id, p])), scenarioByProperty, copied, lpVariants };
        }
        // 種類なし(今までどおり)=既定型 A を1つ。種類つきでは作らない(型は台帳から写したものだけ)。
        const variant = scenarioPlan !== null ? null : await tx.dmVariant.create({
          data: {
            campaignId: claimed.id, label: "A",
            designTemplate: body.options.designTemplate, tone: body.options.tone,
            length: body.options.length, appeal: body.options.appeal,
            strength: body.options.strength, extraInstruction: body.options.extraInstruction ?? null,
          },
        });
        for (const { m, d } of surviving) {
          // ロック保持中の再検証: グループの誰かがこの物件の所有者でなくなっていたら生成しない。
          if (!isStillLinked(m)) {
            skippedByUnlinkCount += 1;
            continue;
          }
          // 種類つき: 共通手順 attachScenario で、その物件の種類の手紙の型と LP の型を組で付け、
          // 本文を読み直した物件の値で差し込む。差し込めない宛先は本文を空のまま下書きにし、件数を数える(§3.3.0)。
          let assigned: { variantId: string; lpVariantId?: string | null; body: string };
          if (scenarioPlan !== null) {
            const scenarioId = scenarioPlan.scenarioByProperty.get(m.propertyId)!;
            const c = scenarioPlan.copied.get(scenarioId)!;
            const attached = attachScenario(c, scenarioPlan.freshById.get(m.propertyId)!);
            // 組の決まり(§3.3.0)。写した組をそのまま付けるので必ず成り立つ=外れたらバグ(500・何も書かない)。
            if (!isValidScenarioPair({ defaultScenarioId }, { id: attached.variantId, scenarioId }, attached.lpVariantId, scenarioPlan.lpVariants)) {
              throw new Error("invariant: 種類の手紙とLPの組が決まりに合わない");
            }
            if (attached.blank) blankBodyCount += 1;
            scenarioCounts[c.name] = (scenarioCounts[c.name] ?? 0) + 1;
            assigned = { variantId: attached.variantId, lpVariantId: attached.lpVariantId, body: attached.body };
          } else {
            assigned = { variantId: variant!.id, body: d.body ?? "" };
          }
          const createdDraft = await tx.dmRecipientDraft.create({
            data: {
              campaignId: claimed.id, variantId: assigned.variantId,
              ...(scenarioPlan !== null ? { lpVariantId: assigned.lpVariantId ?? null } : {}),
              propertyId: m.propertyId,
              representativeOwnerId: m.representativeOwnerId,
              recipientName: m.recipientName, recipientZip: m.recipientZip,
              recipientAddress: m.recipientAddress, honorific: m.honorific,
              coOwnerCount: m.coOwnerCount,
              body: assigned.body,
              // ⚠AIを呼んでいないので**モデル名を記録しない**（@codex #376 R5）。
              //   ここで既定値を書くと、外部AI（ChatGPT/Gemini等）や手書きで入れた文面にも
              //   「このモデルが作った」という嘘の出所が残る。
              model: null,
              outcomeNote: d.error ? `生成失敗(${d.error})` : null,
              trackingToken: randomBytes(8).toString("base64url"),
              generatedBy: session.id,
            },
            select: { id: true },
          });
          // 共有者グループ全員を連関に保存(mark-sent がログの連関へコピーする元。設計§2.2)。
          if (m.groupOwnerIds.length > 0) {
            await tx.dmRecipientDraftOwner.createMany({
              data: m.groupOwnerIds.map((ownerId) => ({
                draftId: createdDraft.id,
                ownerId,
              })),
              skipDuplicates: true,
            });
          }
          persistedCount += 1;
        }
        // 全宛先がリンク切れで保存できなかった=空のキャンペーンを ready にしない。
        // tx を巻き戻し、外側の catch がクレームを削除する(再試行で作り直せる)。
        if (persistedCount === 0 && surviving.length > 0) {
          throw new ApiError(
            409,
            "宛先の所有者情報が変わりました。もう一度お試しください",
            "RECIPIENTS_CHANGED",
          );
        }
        // 生成+保存が完了したのでキャンペーンを ready にする(drafts と同一トランザクションでアトミックに確定)。
        // idempotency の pre-check / P2002 はこの完了マーカーで「冪等返却(ready)」と「孤児削除→作り直し(draft)」
        // を区別する。途中でプロセスが落ちれば status は draft のままで孤児として検出・回収される(R34)。
        await tx.dmCampaign.update({
          where: { id: claimed.id },
          data: {
            status: "ready",
            // 冪等再返却用の結果メタ(非PII・件数のみ)。→ idempotentPayload
            filterSnapshot: savedSnapshot = {
              ...(body.filters ?? {}),
              [RESULT_META_KEY]: {
                requested: recipients.length,
                matchedProperties,
                generated: drafts.length,
                saved: persistedCount,
                skippedByUnlink: skippedByUnlinkCount,
                excludedTerminal: excludedTerminalCount,
                excludedAgentName: excludedAgentNameCount,
                excludedGaijiName: excludedGaijiNameCount,
                excludedPublicName: excludedPublicNameCount,
                excludedSecondLetter: excludedSecondLetterCount,
                failed: drafts.filter((d) => d.error).length,
                truncated,
                // 種類つきの発送だけが持つ件数(種類なしには書かない=再返却は idempotentPayload の既定値で埋まる)。
                ...(isScenarioCampaign({ defaultScenarioId })
                  ? { blankBodyCount, lpMissingScenarios, scenarioCounts } : {}),
              },
            },
          },
        });
      });
    } catch (e) {
      // 生成 or 保存の失敗 → クレームを削除(孤児の空 campaign を残さない。再試行で再クレームできる)。
      await prisma.dmCampaign.delete({ where: { id: claimed.id } }).catch(() => {});
      // 宛先がすべて「同じ所有者あての2通目」だった=発送は作らないが、その物件の DM判断は「送付不可」にする
      // (保存の tx は巻き戻っている=物件のロックは放してある)。
      if (e instanceof ApiError && e.code === "ALL_EXCLUDED_SECOND_LETTER") {
        await demoteSecondLetterProperties(demoteIds, session.id);
      }
      throw e;
    }
    // 2通目として宛先がすべて外れた物件の DM判断を「送付不可」にする(発送の保存が済んだあと・1件ずつ)。
    demotedSecondLetterCount = await demoteSecondLetterProperties(demoteIds, session.id);
    // 「送付不可」にした件数も結果メタへ足す(発送の画面の知らせ・冪等の再返却でも出すため・2026-12-09)。
    // 足せなくても作成は止めない(知らせが1行減るだけ)。
    if (demotedSecondLetterCount > 0 && savedSnapshot) {
      const snap: Record<string, unknown> = savedSnapshot;
      const meta = snap[RESULT_META_KEY];
      await prisma.dmCampaign.update({
        where: { id: claimed.id },
        data: {
          filterSnapshot: {
            ...snap,
            [RESULT_META_KEY]: { ...(meta && typeof meta === "object" ? meta : {}), demotedSecondLetter: demotedSecondLetterCount },
          } as Prisma.InputJsonValue,
        },
      }).catch((e) => console.error("[sale-dm] demotedSecondLetter の保存に失敗(作成は済み):", e instanceof Error ? e.message : e));
    }

    // AuditLog は非PIIメタのみ(本文・宛名・住所は残さない)。
    await writeAuditLog({
      userId: session.id, action: "sale_dm_campaign_create", targetTable: "dm_campaigns",
      detail: { campaignId: claimed.id, requested: recipients.length, generated: drafts.length, saved: persistedCount, skippedByUnlink: skippedByUnlinkCount, excludedTerminal: excludedTerminalCount, excludedAgent: excludedAgentNameCount, excludedGaiji: excludedGaijiNameCount, excludedPublic: excludedPublicNameCount, excludedSecond: excludedSecondLetterCount, demotedSecond: demotedSecondLetterCount, failed: drafts.filter((d) => d.error).length, truncated, ...(isScenarioCampaign({ defaultScenarioId }) ? { scenarioCount, blankBodyCount } : {}), createdAt: new Date().toISOString() },
    });

    return NextResponse.json(
      // requested=生成する手紙数(共有者ぶんで物件数より多くなり得る)。matchedProperties=対象になった物件数
      // (=選択のうち住所ありで生成対象になった物件)。UI の「対象外」通知は物件単位で出すため両方返す。
      { campaignId: claimed.id, requested: recipients.length, matchedProperties, generated: drafts.length, saved: persistedCount, skippedByUnlink: skippedByUnlinkCount, excludedTerminal: excludedTerminalCount, excludedAgentName: excludedAgentNameCount, excludedGaijiName: excludedGaijiNameCount, excludedPublicName: excludedPublicNameCount, excludedSecondLetter: excludedSecondLetterCount, demotedSecondLetter: demotedSecondLetterCount, failed: drafts.filter((d) => d.error).length, truncated, blankBodyCount, lpMissingScenarios, scenarioCounts },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (error instanceof SaleDmError && error.code === "NOT_CONFIGURED") {
      return handleApiError(new ApiError(503, "売却DM生成が未設定です", "NOT_CONFIGURED"));
    }
    return handleApiError(error);
  }
}
