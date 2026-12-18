import { assertNoAgentNameOwnersForDmSend, assertOwnersForDmSend } from "@/lib/dm-owner-judge/guard";
import { savedTextValue } from "@/lib/notation";
import { collectRoomFileKeys, deleteStorageKeysBestEffort } from "@/lib/rooms/server";
import { NextRequest } from "next/server";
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
import { hasPermission, hasExplicitWritePerm } from "@/lib/permissions";
import { lockPropertyRow } from "@/lib/property-record-guard";
import { latestRegistryObtainedAt } from "@/lib/registry-obtained-date";
import { countRegistryAttachmentGroups } from "@/lib/attachments/registry-count-classify";
import { assertNotEditLockedByOther, deleteEditLocksFor } from "@/lib/edit-lock/service";
import { readScreenTokenHash, readLockId } from "@/lib/edit-lock/screen-token";
import { updatePropertySchema } from "@/lib/validators";
import { planBulkAssessmentSitePatch } from "@/lib/bulk-assessment-site";
import { lockScenarioForShare } from "@/lib/sale-dm-letter/scenario-guard";
import { canAccessPropertyRecord, isPropertyScopedRole } from "@/lib/property-access";
import {
  normalizeBuildingName,
  normalizeUnitOnlyFields,
  supportsBuildingName,
  supportsUnitOnlyField,
  UNIT_ONLY_PROPERTY_FIELDS,
} from "@/lib/property-building-name";
import { applyDisplayToOwner } from "@/lib/display-level";
import { buildRegistryEntriesView } from "@/lib/registry-entries/view";
import { loadUndeliverableSummaries } from "@/lib/dm-reaction/clear-undeliverable";
import { occupancyFitsType } from "@/lib/property-types";
import {
  applyBuildingLink,
  finalBuildingFields,
  writeBuildingLinkAudit,
} from "@/lib/building-link/apply";
import { AUTO_CHOICE } from "@/lib/building-link/resolve";
import { getStorage } from "@/lib/storage";
import { extractStorageKeyFromUrl } from "@/lib/storage/url-to-key";
import { CASE_DATE_FIELDS, dateOnlyString } from "@/lib/case-dates";
import { applyInquirerNameVisibility } from "@/lib/inquirer-name";
import {
  LEAD_EXCLUSION_DATE_FIELDS,
  caseStatusForLeadExclusionChange,
  jstTodayDateOnly,
  normalizeLeadExclusionPatch,
} from "@/lib/lead-exclusion";
import { syncDealFromCaseStatus } from "@/lib/deals/status-link";
import { syncDealScheduleAfterCaseStatus } from "@/lib/deals/schedule-sync";
import { summarizePropertyDeals } from "@/lib/property-business-type";
import { extraParcelsText } from "@/lib/property-parcels";
import { ownThumbnailKey } from "@/lib/photo-thumbnail-server";

// ---------- GET /api/properties/[id] ----------

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);

    if (!hasPermission(permissions, "property", "read")) {
      throw new ApiError(403, "物件閲覧の権限がありません", "FORBIDDEN");
    }

    const property = await prisma.property.findUnique({
      where: { id },
      include: {
        assignee: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
        // id/name に加えて、売マンション作成ダイアログの自動反映プレビュー
        // （構造/地上階/総戸数/管理会社/築年）が読む列を追加する（@codex P2 fix）。
        // 図面自体は new/route.ts が building から直接同じ列を fetch して生成しており
        // 内容は変わらない＝ここは「ダイアログのプレビューが見えるようにする」ための
        // 追加のみ（既存の id/name 消費者に対しては後方互換）。
        building: {
          select: {
            id: true,
            name: true,
            structureType: true,
            totalFloors: true,
            totalUnits: true,
            managementCompany: true,
            builtYear: true,
            // [F3 Task5] 作成ダイアログの「物件にも保存する」が使う棟の version（楽観ロック用の
            // buildingVersion）と、同じ棟に属する物件数（「同じ棟の N部屋」の N）。
            version: true,
            _count: { select: { properties: true } },
            // [F3 Task7] 物件編集画面の「販売」区分が読み取り専用で表示する
            // 棟の地下階・築月（棟の値が正・この画面からは編集不可）。
            basementFloors: true,
            builtMonth: true,
          },
        },
        propertyOwners: {
          include: {
            owner: {
              select: {
                id: true,
                name: true,
                nameKana: true,
                phone: true,
                zip: true,
                address: true,
                // ⚠現住所を落とすと、所有者カードの編集フォームが空で初期化され、
                // そのまま保存して**登録済みの現住所を消す**。GET と PATCH の
                // **両方**に必要(応答でフォームを組み直すため)。
                currentZip: true,
                currentAddress: true,
                note: true,
                email: true,
                corporateNumber: true,
                companyRegistryNumber: true,
                version: true,
              },
            },
            // 登記上の記載(所有者事項の行ごとの住所と持分・2026-11-12)。
            // ⚠生のまま返さない。下で buildRegistryEntriesView を通して伏せる。
            registryEntries: {
              select: { position: true, address: true, shareNum: true, shareDen: true },
              orderBy: { position: "asc" },
            },
          },
          orderBy: { createdAt: "asc" },
        },
        photos: {
          where: { propertyId: id },
          orderBy: { sortOrder: "asc" },
        },
        nextActions: {
          where: { isCompleted: false },
          include: {
            assignee: { select: { id: true, name: true } },
          },
          orderBy: { scheduledAt: "asc" },
          take: 5,
        },
      },
    });

    if (!property) {
      throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
    }

    // field_staff can only see their own assigned/created properties
    if (
      session.role === "field_staff" &&
      property.createdBy !== session.id &&
      property.assignedTo !== session.id
    ) {
      throw new ApiError(403, "この物件を閲覧する権限がありません", "FORBIDDEN");
    }

    await writeAuditLog({
      userId: session.id,
      action: "property_view",
      targetTable: "properties",
      targetId: property.id,
    });

    // 最初の取込行を取得して取込元情報を付与する
    const importRow = await prisma.importJobRow.findFirst({
      where: { createdId: id, status: "success" },
      select: {
        rowNumber: true,
        rawData: true,
        job: { select: { fileName: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    const importSource = importRow
      ? ((importRow.rawData as Record<string, string>)?.__sourceRef ??
          `${importRow.job.fileName}:${importRow.rowNumber}行`)
      : null;

    // owner:read がない場合は owner PII を返さない。
    // owner_email:full など field-level 権限が残っていても owner:read denied が優先する。
    // owner:read がある場合のみ getOwnerDisplayConfig で field-level マスキングを適用する。
    const canReadOwner = hasPermission(permissions, "owner", "read");
    const ownerDisplayConfig = canReadOwner ? await getOwnerDisplayConfig(session.id, permissions) : null;
    // ⚠registryEntries(登記上の記載)は `...po` で生のまま流さない。住所は所有者の住所と同じ
    //   表示レベルで伏せ、owner:read が無い人には渡さない(buildRegistryEntriesView)。
    // 宛先不明の解除(2026-11-13): 所有者ごとの「解除していない宛先不明」の件数(名前・住所は含まない)。
    // 所有者を見られる人にだけ返す。分け方は解除の処理と同じ(clear-undeliverable.ts)。
    const undeliverableByOwner = canReadOwner
      ? await loadUndeliverableSummaries(
          prisma,
          property.propertyOwners.map((po) => po.ownerId),
          session,
        )
      : new Map<string, never>();
    const maskedPropertyOwners = property.propertyOwners.map(({ registryEntries, ...po }) => ({
      ...po,
      owner: canReadOwner && ownerDisplayConfig
        ? applyDisplayToOwner(po.owner, ownerDisplayConfig)
        : { id: po.owner.id },
      registry: buildRegistryEntriesView(registryEntries, canReadOwner ? ownerDisplayConfig : null),
      dmUndeliverable: undeliverableByOwner.get(po.ownerId) ?? null,
    }));

    // 謄本(registry)添付の件数を種別ごとに集計する(基本情報の「謄本 ○件」行)。
    // ⚠registry_pdf:preview を持たない閲覧者には null を返す(集計クエリも投げない)=
    //   件数もファイル名も渡さず、画面は行自体を出さない。件数のみで所在/ファイル名は
    //   一切返さない(基本情報の伏せ字方針)。集計条件は添付タブ(attachments GET)と同一。
    let registryAttachmentCounts:
      | { owner: number; all: number; other: number }
      | null = null;
    // 登記状況「取得済」の右に出す取得日(2026-11-06)。謄本の件数と同じ人だけ・取得済のときだけ。
    //   謄本の添付(未削除)のいちばん新しい日時と、謄本の取得の成功の記録のいちばん新しい日時の新しいほう。
    //   どちらも無ければ null(手で取得済にしただけ=出さない)。
    let registryObtainedAt: string | null = null;
    if (hasPermission(permissions, "registry_pdf", "preview")) {
      const grouped = await prisma.attachment.groupBy({
        by: ["registryCertificateType"],
        where: {
          targetType: "property",
          targetId: id,
          type: "registry",
          isDeleted: false,
        },
        _count: { _all: true },
        _max: { createdAt: true },
      });
      // 種別の列が空(手で取り込んだ謄本)は本文で見分ける=取引の画面と同じ(2026-11-09・読めなければ「その他」)。
      registryAttachmentCounts = await countRegistryAttachmentGroups(grouped, () =>
        prisma.attachment.findMany({
          where: { targetType: "property", targetId: id, type: "registry", isDeleted: false, registryCertificateType: null },
          orderBy: { createdAt: "desc" }, select: { id: true, fileUrl: true, fileSize: true, mimeType: true },
        }),
      );
      if (property.registryStatus === "obtained") {
        const fetched = await prisma.auditLog.findFirst({
          where: {
            action: "registry_auto_fetch",
            targetTable: "properties",
            targetId: id,
            detail: { path: ["status"], equals: "success" },
          },
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        });
        registryObtainedAt =
          latestRegistryObtainedAt([...grouped.map((g) => g._max?.createdAt), fetched?.createdAt])?.toISOString() ?? null;
      }
    }

    // この物件の取引(取扱区分の横に並べる・2026-11-04)。⚠取引を見る権限(deal:read)が無い人には
    // null を返す(問い合わせも投げない)=画面は取引の行を出さない。返すのは番号・区分・状態・仕入/売却だけ。
    const deals = hasPermission(permissions, "deal", "read")
      ? summarizePropertyDeals(
          await prisma.deal.findMany({
            where: { propertyId: id },
            orderBy: { createdAt: "desc" },
            take: 20,
            select: {
              id: true, dealNo: true, businessType: true, tradeSide: true, status: true, settlementAt: true, createdAt: true,
              parties: { where: { isSelf: true }, select: { role: true, isSelf: true } },
            },
          }),
        )
      : null;

    return apiResponse({
      // 問い合わせ者(個人情報)は owner:read がある人にだけ・所有者の氏名と同じ表示レベルで返す。
      ...applyInquirerNameVisibility(property, ownerDisplayConfig?.name ?? null),
      // DATE 列は "YYYY-MM-DD" で返す(JSON の ISO 文字列 "…T00:00:00.000Z" を画面に持ち込まない)。
      contractPlannedOn: dateOnlyString(property.contractPlannedOn),
      settlementPlannedOn: dateOnlyString(property.settlementPlannedOn),
      leadExclusionRequestedAt: dateOnlyString(property.leadExclusionRequestedAt),
      leadExclusionDecidedAt: dateOnlyString(property.leadExclusionDecidedAt),
      propertyOwners: maskedPropertyOwners,
      importSource,
      registryAttachmentCounts,
      registryObtainedAt,
      deals,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

// ---------- PATCH /api/properties/[id] ----------

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);

    if (!hasPermission(permissions, "property", "write")) {
      throw new ApiError(403, "物件編集の権限がありません", "FORBIDDEN");
    }

    const body = await request.json();
    const data = updatePropertySchema.parse(body);
    // buildingChoice は列ではない(棟の選び方)。保存する値から外す。
    const { version, buildingChoice, ...updateFields } = data;

    // 問い合わせ者は所有者の氏名と同じ個人情報。読めて(owner:read)氏名を書ける(owner_name の
    // full/edit)人だけが書ける。⚠読めない人が上書き・消去できる口にしない。
    if (
      updateFields.inquirerName !== undefined &&
      !(hasPermission(permissions, "owner", "read") && hasExplicitWritePerm(permissions, "owner_name"))
    ) {
      throw new ApiError(403, "問い合わせ者を編集する権限がありません", "FORBIDDEN");
    }

    // Optimistic locking: only update if version matches
    const current = await prisma.property.findUnique({
      where: { id },
      select: {
        id: true,
        version: true,
        createdBy: true,
        assignedTo: true,
        propertyType: true,
        address: true,
        postalCode: true,
        lotNumber: true,
        buildingNumber: true,
        // 2筆目以降の土地・2棟目以降の建物(変更履歴の「変更前」に使う・2026-11-05)。
        extraParcels: true,
        // ⚠変更履歴の「変更前」に使う。選ばないと、物件名を書き換えても
        // 履歴が「空 → 〇〇」になり、元の名前が残らない (@codex #354 P2)。
        buildingName: true,
        // 棟へのつなぎ直しで「今の棟」として渡す・変更履歴の「変更前」に使う。
        buildingId: true,
        realEstateNumber: true,
        registryStatus: true,
        dmStatus: true,
        caseStatus: true,
        // 契約予定日・決済予定日(変更履歴の「変更前」に使う)。
        contractPlannedOn: true,
        settlementPlannedOn: true,
        introductionRoute: true,
        // 一括査定の会社(変更履歴の「変更前」・導入ルートを変えたときに空にするかの判断に使う)。
        bulkAssessmentSite: true,
        // 取扱区分(変更履歴の「変更前」に使う)。
        businessType: true,
        // 問い合わせ者・除外申請(変更履歴の「変更前」・除外申請の日付の補いに使う)。
        inquirerName: true,
        leadExclusionStatus: true,
        leadExclusionRequestedAt: true,
        leadExclusionDecidedAt: true,
        // DMの種類(変更履歴の「変更前」に使う。選ばないと自動→手動切替の履歴の
        // oldValue が常に空になる)。
        dmScenarioId: true,
        gpsLat: true,
        gpsLng: true,
        zoningDistrict: true,
        buildingCoverageRatio: true,
        floorAreaRatio: true,
        heightDistrict: true,
        firePreventionZone: true,
        scenicRestriction: true,
        roadType: true,
        roadWidth: true,
        frontageWidth: true,
        frontageDirection: true,
        setbackRequired: true,
        rosenkaValue: true,
        rosenkaYear: true,
        rebuildPermission: true,
        architectureNote: true,
        // [F3 Task7] 「販売」区分(変更履歴の「変更前」に使う。選ばないと oldValue が
        // 常に null になり、変更していない値まで「(空)→値」という嘘の履歴になる)。
        salePrice: true,
        saleTaxType: true,
        saleTaxAmount: true,
        access: true,
        landArea: true,
        landAreaMethod: true,
        totalFloorArea: true,
        builtYear: true,
        builtMonth: true,
        structureType: true,
        aboveFloors: true,
        basementFloors: true,
        parking: true,
        totalUnits: true,
        grossYield: true,
        expectedIncome: true,
        exclusiveArea: true,
        exclusiveAreaRegistry: true,
        balconyArea: true,
        layoutType: true,
        orientation: true,
        floorNo: true,
        managementFee: true,
        repairReserveFee: true,
        roomNo: true,
        occupancyStatus: true,
        ownershipShareNote: true,
        // キーボックス(変更履歴の「変更前」に使う・2026-11-26)。
        keyBoxLocation: true,
        keyBoxCode: true,
        note: true,
      },
    });

    if (!current) {
      throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
    }

    if (current.version !== version) {
      throw new ApiError(
        409,
        "他のユーザーが先に更新しています。画面を再読み込みしてください。",
        "VERSION_CONFLICT",
      );
    }

    // 所有者が入っていない物件は送付可にできない(2026-11-14 発注者)。
    if (updateFields.dmStatus === "send" && current.dmStatus !== "send") {
      await assertOwnersForDmSend(prisma, [id]);
      // 業者の名簿と同じ名前の所有者がいる物件も送付可にできない(2026-11-16 発注者)。
      await assertNoAgentNameOwnersForDmSend(prisma, [id]);
    }

    // ⚠**謄本の自動取得(scheduled)中は、取得の鍵になる項目を変えさせない**
    //   (@codex #394 R28/R29 P1)。取得は所在・地番を鍵にサイトから書類を選ぶ。
    //   取得中にここが変わると、選んだ書類が**別の対象になった物件**へ添付され、
    //   所有者の紐付けまで変わる。⚠**判定だけでは足りない**(読んだ後にロックを
    //   取られる)ので、下の**書き込み条件**に入れて弾く。
    //   ⚠メモ等、鍵に関係ない項目の編集は止めない(取得は数分かかるため)。
    const REGISTRY_KEY_FIELDS = [
      "address",
      "lotNumber",
      "buildingNumber",
      "realEstateNumber",
    ] as const;
    const touchesRegistryKey = REGISTRY_KEY_FIELDS.some((f) => {
      if (!(f in updateFields)) return false;
      const next = (updateFields as Record<string, unknown>)[f];
      return savedTextValue("property", f, String(next ?? "")).trim() !== String(current[f] ?? "").trim();
    });
    if (touchesRegistryKey && current.registryStatus === "scheduled") {
      throw new ApiError(
        409,
        "謄本の自動取得の処理中です。所在・地番・家屋番号・不動産番号の変更は完了後にお試しください",
        "REGISTRY_FETCH_IN_PROGRESS",
      );
    }
    // field_staff scope check
    if (
      session.role === "field_staff" &&
      current.createdBy !== session.id &&
      current.assignedTo !== session.id
    ) {
      throw new ApiError(403, "この物件を編集する権限がありません", "FORBIDDEN");
    }

    // 物件名は「更新後の種別」で判定する。
    // ⚠**種別だけを対象外へ変えた更新**(buildingName を送ってこない)でも、
    // 残っている物件名を消す。消さないと画面から入力欄が消えたのに値だけ DB に
    // 残り、誰も直せないまま CSV 出力や DM 差込で表に出る。
    const effectiveType = updateFields.propertyType ?? current.propertyType;
    const buildingNamePatch: { buildingName?: string | null } =
      updateFields.buildingName !== undefined
        ? {
            buildingName: normalizeBuildingName(
              effectiveType,
              updateFields.buildingName,
            ),
          }
        : updateFields.propertyType !== undefined &&
            !supportsBuildingName(effectiveType)
          ? { buildingName: null }
          : {};

    // ⚠**実際に保存する値**で履歴を作る (@codex #354 P2)。updateFields だけで
    // 作ると次の3つが履歴に残らない/嘘になる:
    //   - 種別だけ変えて物件名が消えたとき → 消えた事実が記録されない
    //   - 物件名を書き換えたとき → 変更前が常に「空」になる (上の select で是正)
    //   - 正規化(空白除去・上限切り詰め・対象外なら null)後の値でなく生の入力が残る
    // 区分専用の欄(部屋番号・現況・持分メモ・専有面積など)も「更新後の種別」で判定する(@codex #505 P2)。
    // 区分マンション以外へ送られた値は null に落とし、種別を区分以外へ変えたときは残っている値も消す
    // (物件名と同じ扱い・消した値は変更履歴に残る)。
    const unitOnlySent: Record<string, unknown> = {};
    for (const k of UNIT_ONLY_PROPERTY_FIELDS) {
      if (k in updateFields) unitOnlySent[k] = (updateFields as Record<string, unknown>)[k];
      else if (updateFields.propertyType !== undefined && !supportsUnitOnlyField(effectiveType, k)) unitOnlySent[k] = null;
    }
    // 種別を変えたとき、土地だけの現況(更地・古屋あり)が土地以外に残らないようにする(区分マンションへ変えたときも)。
    if (
      updateFields.propertyType !== undefined &&
      !("occupancyStatus" in unitOnlySent) &&
      !occupancyFitsType(effectiveType, current.occupancyStatus)
    ) {
      unitOnlySent.occupancyStatus = null;
    }
    const unitOnlyPatch = normalizeUnitOnlyFields(effectiveType, unitOnlySent) as Partial<typeof updateFields>;
    // 除外申請: 申請中にしたら申請した日(無ければ今日)・結果を入れたら結果の日(無ければ今日)・
    // なしに戻したら日付も消す。今日(JST)はこの保存で1回だけ決める。
    const leadExclusionPatch = normalizeLeadExclusionPatch(
      current,
      {
        leadExclusionStatus: updateFields.leadExclusionStatus,
        leadExclusionRequestedAt: updateFields.leadExclusionRequestedAt,
        leadExclusionDecidedAt: updateFields.leadExclusionDecidedAt,
      },
      jstTodayDateOnly(new Date()),
    );
    // 除外申請の状態が変わったら案件ステータスも合わせる(申請=除外申請中・承認=除外・不可=コンタクト中・2026-10-25)。
    // ⚠同じ保存で案件ステータスも送られていたら、そちらを優先する(人の選択を上書きしない)。
    const leadExclusionCaseStatus =
      "leadExclusionStatus" in leadExclusionPatch && updateFields.caseStatus === undefined
        ? caseStatusForLeadExclusionChange(
            current.leadExclusionStatus,
            leadExclusionPatch.leadExclusionStatus ?? null,
            current.caseStatus,
          )
        : null;
    // 一括査定の会社(2026-11-30 発注者): 更新後の導入ルートが一括査定のときだけ選べる。
    // 一括査定以外に変えたら(会社を送っていなくても)空にする。⚠読んだ current は版番号つきの
    // 書き込み条件で守られる(読んだ後に別の更新が入れば書き込みが 409 になる)。
    const sitePlan = planBulkAssessmentSitePatch(current, {
      introductionRoute: updateFields.introductionRoute,
      bulkAssessmentSite: updateFields.bulkAssessmentSite,
    });
    if (!sitePlan.ok) throw new ApiError(400, sitePlan.message, "VALIDATION_ERROR");
    const persistedFields = {
      ...updateFields,
      ...unitOnlyPatch,
      ...buildingNamePatch,
      ...leadExclusionPatch,
      ...(leadExclusionCaseStatus ? { caseStatus: leadExclusionCaseStatus } : {}),
      // ⚠送られた会社は検査済みの値で上書き・導入ルートを一括査定以外にしたときは null を足す。
      ...(sitePlan.value !== undefined ? { bulkAssessmentSite: sitePlan.value } : {}),
    };

    // 棟へのつなぎ直しが要るか(設計 2026-10-04 §4.4)。物件名・種別・住所のどれかが変わったとき、
    // または画面が棟を選んで送ってきたときだけ。⚠メモだけの保存で棟を触らない。
    const savedBuildingName =
      "buildingName" in persistedFields ? (persistedFields.buildingName ?? null) : current.buildingName;
    const effectiveAddress = updateFields.address ?? current.address;
    // ⚠つながった区分の部屋で物件名も種別も変えず、棟も選んでいない保存(住所だけ等)は apply を呼ばない(D4)。
    //   棟の名前を変えた後は部屋の物件名が旧名のまま=比べ直すと別の棟を作って付け替えてしまう。
    const keepsLinkedRoom =
      buildingChoice === undefined && savedBuildingName === current.buildingName &&
      current.buildingId != null && effectiveType === "apartment_unit" && current.propertyType === "apartment_unit";
    const touchesBuildingLink =
      !keepsLinkedRoom &&
      (buildingChoice !== undefined ||
        savedBuildingName !== current.buildingName ||
        effectiveType !== current.propertyType ||
        effectiveAddress !== current.address);

    // Build change log entries
    const changeLogs: Array<{
      targetTable: string;
      targetId: string;
      fieldName: string;
      oldValue: string | null;
      newValue: string | null;
      source: "manual";
      changedBy: string;
    }> = [];

    for (const [key, newVal] of Object.entries(persistedFields)) {
      if (newVal === undefined) continue;
      const oldVal = (current as Record<string, unknown>)[key];
      // 日付だけの列は "YYYY-MM-DD" で履歴に残す(Date の String() は曜日入りの英語になる)。
      // ほかの土地・建物は一覧なので、読める文字(1行に1件)で残す。
      if (key === "extraParcels") {
        const oldText = extraParcelsText(oldVal);
        const newText = extraParcelsText(newVal);
        if (oldText !== newText) {
          changeLogs.push({ targetTable: "properties", targetId: id, fieldName: key, oldValue: oldText, newValue: newText, source: "manual", changedBy: session.id });
        }
        continue;
      }
      const isDateOnly =
        (CASE_DATE_FIELDS as readonly string[]).includes(key) ||
        (LEAD_EXCLUSION_DATE_FIELDS as readonly string[]).includes(key);
      const oldStr = isDateOnly
        ? dateOnlyString(oldVal as Date | null)
        : oldVal != null ? String(oldVal) : null;
      const newStr = isDateOnly
        ? dateOnlyString(newVal as Date | null)
        : newVal != null ? savedTextValue("property", key, String(newVal)) : null;
      if (oldStr !== newStr) {
        changeLogs.push({
          targetTable: "properties",
          targetId: id,
          fieldName: key,
          oldValue: oldStr,
          newValue: newStr,
          source: "manual",
          changedBy: session.id,
        });
      }
    }

    // 編集の鍵(X-Edit-Lock)の形式チェックは readLockId 側で行う(不正なら 400)。
    const lockIdHeader = readLockId(request);

    // Update property with version increment
    // ⚠保存する値は履歴と同じ persistedFields を使う (二重に組み立てない)。
    // ⚠**条件は書き込み自体に付ける**(@codex #394 R29 P1)。読んだ時点の判定だけだと、
    //   読んだ後に謄本取得がロックを取った場合に鍵の項目を書き換えてしまう。
    //   版番号もここで見る(読み取り後に別の更新が入った場合も弾く)。
    // ⚠**編集の鍵の確認は物件行をロックした後・書き込みの前**に行う(Task 6)。
    //   順序: トランザクション開始 → 行ロック → 鍵の確認 → 条件つき更新。
    let linkedDealChange: Awaited<ReturnType<typeof syncDealFromCaseStatus>> = null;
    const guardedUpdate = await prisma.$transaction(async (tx) => {
      await lockPropertyRow(tx, id);
      await assertNotEditLockedByOther(tx, {
        resourceType: "property",
        resourceId: id,
        userId: session.id,
        screenTokenHash: readScreenTokenHash(request),
        lockId: lockIdHeader,
      });
      // DMの種類(設計 2026-09-27 §3.4・§3.6): 物件→台帳の順でロックし、ロック後に有効性を確かめる。
      // ⚠**値が変わっていなければロックしない**(controller ruling): 既に保存済みの
      //   dmScenarioId をそのまま送り直しただけの更新(例: 別項目だけを変えた保存)まで
      //   台帳をロックすると、その種類を後で「使わない」にした瞬間に**無関係な保存**まで
      //   409 で止まってしまう。新しく選び直した値のときだけ確かめる。
      if (updateFields.dmScenarioId && updateFields.dmScenarioId !== current.dmScenarioId) {
        const sc = await lockScenarioForShare(tx, updateFields.dmScenarioId);
        if (!sc || !sc.active || sc.deletedAt) {
          throw new ApiError(409, "選んだDMの種類は使えなくなりました。選び直してください", "SCENARIO_UNAVAILABLE");
        }
      }
      // 担当範囲はロック後に読み直して再確認(ロック前の確認の後に担当が付け替えられた場合に書かない・設計§3.3)。
      if (isPropertyScopedRole(session.role)) {
        const fresh = await tx.property.findUnique({ where: { id }, select: { createdBy: true, assignedTo: true } });
        if (!fresh || !canAccessPropertyRecord(session, fresh)) {
          throw new ApiError(403, "この物件を編集する権限がありません", "FORBIDDEN");
        }
      }
      const res = await tx.property.updateMany({
        where: {
          id,
          version,
          ...(touchesRegistryKey
            ? { registryStatus: { not: "scheduled" } }
            : {}),
        },
        data: {
          ...persistedFields,
          // 人が DM判断を変えたら所有者待ちの印を下ろす(自動の仕分けで上書きしない・@codex #728)
          ...(persistedFields.dmStatus !== undefined && persistedFields.dmStatus !== current.dmStatus
            ? { dmOwnerPending: false }
            : {}),
          version: { increment: 1 },
        },
      });
      // 案件ステータスを変えたら取引の状態もそろえる(lib/deals/status-link.ts・物件の行はロック済み)。
      if (res.count > 0 && persistedFields.caseStatus !== undefined && persistedFields.caseStatus !== current.caseStatus) {
        linkedDealChange = await syncDealFromCaseStatus(tx, { propertyId: id, changedBy: session.id });
      }
      // ⚠**書けたときだけ**棟へつなぐ(0件=版番号違い・取得中は下で 409)。
      // ⚠ロック順は「物件の行(上の lockPropertyRow)→ アドバイザリロック(apply の中)」。
      //   apply は版番号を進めない=この更新と同じトランザクションで呼ぶ。
      if (res.count === 0 || !touchesBuildingLink) return { count: res.count, buildingLink: null };
      const buildingLink = await applyBuildingLink(tx, {
        propertyId: id,
        propertyType: effectiveType,
        buildingName: savedBuildingName,
        address: effectiveAddress,
        buildingNumber:
          updateFields.buildingNumber !== undefined ? updateFields.buildingNumber ?? null : current.buildingNumber,
        choice: buildingChoice ?? AUTO_CHOICE,
        currentBuildingId: current.buildingId,
        userId: session.id,
      });
      return { count: res.count, buildingLink };
    });
    if (guardedUpdate.count === 0) {
      // 0件の理由を弁別する(取得中 / 先に更新された)。
      const fresh = await prisma.property.findUnique({
        where: { id },
        select: { registryStatus: true },
      });
      if (touchesRegistryKey && fresh?.registryStatus === "scheduled") {
        throw new ApiError(
          409,
          "謄本の自動取得の処理中です。所在・地番・家屋番号・不動産番号の変更は完了後にお試しください",
          "REGISTRY_FETCH_IN_PROGRESS",
        );
      }
      throw new ApiError(
        409,
        "他のユーザーが先に更新しています。画面を再読み込みしてください。",
        "VERSION_CONFLICT",
      );
    }
    const updated = await prisma.property.findUniqueOrThrow({
      where: { id },
      include: {
        assignee: { select: { id: true, name: true } },
        creator: { select: { id: true, name: true } },
        // 棟へつなぎ直した結果を画面が出し直すため。
        building: { select: { id: true, name: true } },
        propertyOwners: {
          include: {
            owner: {
              select: {
                id: true,
                name: true,
                nameKana: true,
                phone: true,
                zip: true,
                address: true,
                // ⚠現住所を落とすと、所有者カードの編集フォームが空で初期化され、
                // そのまま保存して**登録済みの現住所を消す**。GET と PATCH の
                // **両方**に必要(応答でフォームを組み直すため)。
                currentZip: true,
                currentAddress: true,
                note: true,
                email: true,
                corporateNumber: true,
                companyRegistryNumber: true,
                version: true,
              },
            },
            // 登記上の記載(所有者事項の行ごとの住所と持分・2026-11-12)。
            // ⚠生のまま返さない。下で buildRegistryEntriesView を通して伏せる。
            registryEntries: {
              select: { position: true, address: true, shareNum: true, shareDen: true },
              orderBy: { position: "asc" },
            },
          },
        },
        photos: { orderBy: { sortOrder: "asc" } },
        nextActions: {
          where: { isCompleted: false },
          include: { assignee: { select: { id: true, name: true } } },
          orderBy: { scheduledAt: "asc" },
          take: 5,
        },
      },
    });

    const buildingLink = guardedUpdate.buildingLink;
    if (buildingLink) {
      const final = finalBuildingFields(buildingLink, savedBuildingName);
      // 物件名の履歴は「変更前 → 実際に残った名前(棟の正式な表記)」で作り直す。
      const idx = changeLogs.findIndex((c) => c.fieldName === "buildingName");
      if (idx >= 0) changeLogs.splice(idx, 1);
      if ((current.buildingName ?? null) !== final.buildingName) {
        changeLogs.push({
          targetTable: "properties",
          targetId: id,
          fieldName: "buildingName",
          oldValue: current.buildingName ?? null,
          newValue: final.buildingName,
          source: "manual",
          changedBy: session.id,
        });
      }
      if (final.buildingId !== undefined && final.buildingId !== (current.buildingId ?? null)) {
        changeLogs.push({
          targetTable: "properties",
          targetId: id,
          fieldName: "buildingId",
          oldValue: current.buildingId ?? null,
          newValue: final.buildingId,
          source: "manual",
          changedBy: session.id,
        });
      }
    }

    // Write change logs
    if (changeLogs.length > 0) {
      await prisma.changeLog.createMany({ data: changeLogs });
    }

    // Write audit log
    // 連動で取引の状態が動いたら段取りにも反映する(失敗しても保存は止めない)。
    await syncDealScheduleAfterCaseStatus(linkedDealChange, session.id);

    await writeAuditLog({
      userId: session.id,
      action: "update",
      targetTable: "properties",
      targetId: id,
      detail: { updatedFields: changeLogs.map((c) => c.fieldName) },
    });
    if (buildingLink) await writeBuildingLinkAudit(session.id, id, buildingLink);

    // owner:read gate — GET と同方針（owner:read なしでは owner PII を返さない）
    const canReadOwner = hasPermission(permissions, "owner", "read");
    const ownerDisplayConfig = canReadOwner ? await getOwnerDisplayConfig(session.id, permissions) : null;
    // ⚠registryEntries は GET と同じく、生のまま流さず伏せてから返す。
    // 宛先不明の件数も GET と同じく返す(保存の応答で画面を組み直すため)
    const undeliverableByOwner = canReadOwner
      ? await loadUndeliverableSummaries(
          prisma,
          updated.propertyOwners.map((po) => po.ownerId),
          session,
        )
      : new Map<string, never>();
    const maskedUpdatedPropertyOwners = updated.propertyOwners.map(({ registryEntries, ...po }) => ({
      ...po,
      owner: canReadOwner && ownerDisplayConfig
        ? applyDisplayToOwner(po.owner, ownerDisplayConfig)
        : { id: po.owner.id },
      registry: buildRegistryEntriesView(registryEntries, canReadOwner ? ownerDisplayConfig : null),
      dmUndeliverable: undeliverableByOwner.get(po.ownerId) ?? null,
    }));

    return apiResponse({
      ...applyInquirerNameVisibility(updated, ownerDisplayConfig?.name ?? null),
      propertyOwners: maskedUpdatedPropertyOwners,
      buildingLink: buildingLink ?? null,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

// ---------- DELETE /api/properties/[id] ----------
// 物件を物理削除する。子レコード（PropertyOwner / PropertyPhoto / Comment 等）は
// schema 側の onDelete: Cascade により自動で消える。ChangeLog / AuditLog は
// targetTable+targetId の弱参照なのでそのまま残る（監査履歴を保持するため）。

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const session = await getApiSession();
    const permissions = await getUserPermissions(session.id);

    // 物理削除 + cascade は取り消せないため write ではなく delete を要求する。
    // 権限テンプレートの「削除」トグル (admin/users/[id]/permissions) を実効化する。
    if (!hasPermission(permissions, "property", "delete")) {
      throw new ApiError(403, "物件削除の権限がありません", "FORBIDDEN");
    }

    const property = await prisma.property.findUnique({
      where: { id },
      select: { id: true, address: true, createdBy: true, assignedTo: true },
    });

    if (!property) {
      throw new ApiError(404, "物件が見つかりません", "NOT_FOUND");
    }

    if (
      session.role === "field_staff" &&
      property.createdBy !== session.id &&
      property.assignedTo !== session.id
    ) {
      throw new ApiError(403, "この物件を削除する権限がありません", "FORBIDDEN");
    }

    // 子 PropertyPhoto は schema 側 onDelete: Cascade で消えるため、
    // cascade 前に fileUrl を捕捉しないと storage 側だけ orphan になる。
    // 取得と Property 削除は同一 transaction で atomic に行う。
    const photoFileUrls: string[] = [];
    // 部屋のファイル(間取り図など・2026-12-18)も Cascade で行だけ消えるので、置き場の名前を先に拾う。
    const roomFileKeys: string[] = [];
    await prisma.$transaction(async (tx) => {
      // ⚠親の物件行を最初にロックする(書き込み規約+#364 R9): 子行(DMログ等)を先に
      // 触ってから親を消すと、個別取消(親FOR UPDATE→子delete)と逆順になり 40P01 の
      // デッドロックを作る。順序を「親→子」に統一する。
      await lockPropertyRow(tx, id);
      // 査定申込(dm_inquiries)の個人情報は消さない(draft_id の FK は RESTRICT)。申込がある物件を
      // そのまま消すと宛先の cascade が FK に阻まれて P2003=素の 500 になるため、先に 409 で止める。
      // ⚠親行ロックの後に数える(公開の申込記録も「親の物件行→子」でロックするので、数えた後に増えない)。
      const inquiryCount = await tx.dmInquiry.count({ where: { draft: { propertyId: id } } });
      if (inquiryCount > 0) {
        throw new ApiError(409, "査定申込がある物件は削除できません", "HAS_DM_INQUIRIES");
      }
      // 業者からの反響(agent_inquiries.property_id も RESTRICT)も同じく 409 で止める(素の 500 にしない・
      // @codex #454 R8)。反響の登録も親の物件行をロックしてから書くので、数えた後に増えない。
      const agentInquiryCount = await tx.agentInquiry.count({ where: { propertyId: id } });
      if (agentInquiryCount > 0) {
        throw new ApiError(409, "業者からの反響がある物件は削除できません", "HAS_AGENT_INQUIRIES");
      }
      // Google ドライブの紐づけ(property_drive_folders.property_id は RESTRICT)は、同じ tx で先に外す
      // (紐づけ済みの物件を消すと P2003=素の 500 になるため・2026-10-24 第2段a)。紐づけはアプリ側の
      // 記録だけで、ドライブのファイルもアプリの添付も触らない(台帳は Cascade で連れて消える)。
      await tx.propertyDriveFolder.deleteMany({ where: { propertyId: id } });
      const photos = await tx.propertyPhoto.findMany({
        where: { propertyId: id },
        select: { fileUrl: true, thumbnailUrl: true },
      });
      for (const p of photos) {
        if (typeof p.fileUrl === "string" && p.fileUrl.length > 0) {
          photoFileUrls.push(p.fileUrl);
        }
        // この写真のためにサーバーが作ったサムネイル(2026-12-03 案A)も一緒に消す(決まった名前のときだけ)。
        if (ownThumbnailKey(p) !== null && p.thumbnailUrl) photoFileUrls.push(p.thumbnailUrl);
      }
      // 添付(Attachment)は FK が SET NULL のため cascade で消えず、そのままだと
      // isDeleted=false の孤児になる。孤児は日次お掃除(isDeleted=true のみ対象)にも
      // 手動ゴミ箱投入(property relation が null だと 403)にも乗らず、DB 行と
      // storage 実体(謄本PDF=PII を含む)が永久に残る。同一 tx でゴミ箱入りさせ、
      // 既存の 90 日 purge ライフサイクルに乗せる。ここで即時 storage.delete
      // しないのは、fileUrl の key が共有され得るため参照チェック持ちの purge job
      // に委ねる既存の層分け(attachment-cleanup.ts)に従うもの。
      // ⚠isDeleted:false ガード=ゴミ箱済み行の 90 日時計をリセットしない。
      //   propertyId(SET NULL 前なので当たる)と弱参照 targetId の OR で冪等に拾う。
      await tx.attachment.updateMany({
        where: {
          OR: [{ propertyId: id }, { targetType: "property", targetId: id }],
          isDeleted: false,
        },
        data: { isDeleted: true, deletedAt: new Date() },
      });
      // DM送付記録(PR-A・@codex R52): 所有者の紐づけが全く無い行(個別記録・旧sale_dm行)は
      // 孤児として残しても所有者横断の再送除外に寄与できず、所有者名検索の孤児管理からも
      // 見えない=用途なく残るだけなので行ごと削除する。所有者付きの行は FK の SET NULL で
      // property_id=null になり所有者側に履歴が残る(拒否/宛先不明の除外が破れない=R49)。
      // 現在の PropertyOwner リンクから連関を後付けする補完はしない(R33/R34 と同じ判断)。
      await tx.propertyDmLog.deleteMany({
        where: { propertyId: id, ownerId: null, logOwners: { none: {} } },
      });
      // 消える物件に鍵が残ると誰も外せなくなるため、削除の直前(行ロックの後・
      // 削除の前)に鍵の後始末をする(Task 8)。
      await deleteEditLocksFor(tx, [{ resourceType: "property", resourceId: id }]);
      roomFileKeys.push(...(await collectRoomFileKeys(tx, [id])));
      await tx.property.delete({ where: { id } });
    });
    await deleteStorageKeysBestEffort(roomFileKeys, "DELETE /api/properties/[id]");

    // best-effort: transaction 外で実体ファイル削除。失敗は orphan を残すだけで
    // 既存成功レスポンスは維持する（DB が source of truth）。
    let storageDeleteAttempted = 0;
    let storageDeleteFailed = 0;
    for (const fileUrl of photoFileUrls) {
      const key = extractStorageKeyFromUrl(fileUrl);
      if (key == null) continue;
      storageDeleteAttempted++;
      try {
        await getStorage().delete(key);
      } catch (err) {
        storageDeleteFailed++;
        console.error("[property_delete] photo storage.delete failed", {
          route: "DELETE /api/properties/[id]",
          propertyId: id,
          errorName: err instanceof Error ? err.name : "Unknown",
        });
      }
    }
    if (storageDeleteFailed > 0) {
      console.error("[property_delete] photo storage cleanup partial failure", {
        route: "DELETE /api/properties/[id]",
        propertyId: id,
        attempted: storageDeleteAttempted,
        failed: storageDeleteFailed,
      });
    }

    await writeAuditLog({
      userId: session.id,
      action: "delete",
      targetTable: "properties",
      targetId: id,
      detail: { address: property.address },
    });

    return apiResponse({ id, deleted: true });
  } catch (error) {
    return handleApiError(error);
  }
}
