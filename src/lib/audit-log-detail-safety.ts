/**
 * AuditLog.detail 返却/表示側の安全化（B / P1）。
 *
 * 目的: admin/audit-logs API が AuditLog.detail を素のまま返すことで、
 * 所有者名・住所・電話・メール・GPS座標・rawText/本文・token/apiKey/password/
 * secret/env 等が管理画面に過剰露出するのを防ぐ。
 *
 * 方針（保存側は変更しない・migration不要）:
 *  - allowlist 主体: 監査上明らかに安全なキー（ID・件数・状態・enum・boolean 等）だけ残す。
 *  - 許可されていないキーの値は再帰的に `[REDACTED]` へ置換する。
 *  - さらに denylist（危険キー）に当たるキーは allowlist より優先して必ず `[REDACTED]`。
 *  - 配列・ネスト object も再帰処理する。
 *  - unknown action は action 固有 allowlist を付与せず最も厳しく扱う。
 *  - detail 全体を null にはせず、安全情報は残す。
 *
 * 値そのものではなく「キー名」で判定する（保存値の中身は走査しない）。
 */

export const REDACTED = "[REDACTED]";

const MAX_DEPTH = 6;

/**
 * どの action でも残してよい、PII を含まない構造的キー。
 * ID / 件数 / 状態 / enum / boolean / フィルタ条件（PIIフリー）など。
 */
const ALWAYS_SAFE_KEYS: ReadonlySet<string> = new Set([
  // 識別子（UUID 等。名称・住所ではない）
  "id",
  "jobId",
  "importJobId",
  "rowId",
  "rowNumber",
  "rowNumbers",
  "propertyId",
  "ownerId",
  "buildingId",
  // 添付を入れたときに選んだ取引(id と「共通」の印・非PII・2026-11-04)。
  "dealId",
  "dealCommon",
  // 売却促進DM の監査(create/export/print/update/variant)は campaignId/variantId で対象を辿る。
  // UUID 識別子(名称・住所ではない)なので他の *Id と同様に安全キーとして残す(管理画面で追跡可能に)。
  "campaignId",
  "variantId",
  "userId",
  "targetId",
  "targetTable",
  "sourceOwnerId",
  "targetOwnerId",
  "createdId",
  // 件数・集計
  "count",
  "total",
  "totalRows",
  "resultCount",
  "successCount",
  "errorCount",
  "skipped",
  "skippedCount",
  "skippedMulti",
  "skippedConflict",
  "failed",
  "failedCount",
  "created",
  "createdCount",
  "updated",
  "updatedCount",
  // CSV import summary counters（実在キー: csv/route.ts の writeAuditLog detail）。
  // 非PIIの件数のみ。*Count を無条件許可せず実在キーに限定する。
  "updateCount",
  // 添付の取引の振り分けの件数(attachments/deal-scope・非PII・2026-11-04)。
  "toDeal",
  "toCommon",
  "toUnset",
  "needsReviewCount",
  "matched",
  "matchedCount",
  "detected",
  "saved",
  // 構造コンテナ（通過のみ許可。中の危険キーは常にマスクされる）
  "rows",
  "summary",
  "items",
  "results",
  "changes",
  "fields",
  // 更新監査の非PIIメタデータ（更新したフィールド名の配列。値ではない）。
  // 実在: properties/[id], bulk-update, actions, owners/[id], buildings/[id] 等の
  // detail.updatedFields は Object.keys(...) / fieldName 配列。oldValue/newValue/value は
  // allowlist 外なので引き続きマスクされる。
  "updatedFields",
  // 状態・種別・結果（enum / boolean / コード）
  "status",
  "action",
  "type",
  "jobType",
  "result",
  "reasonCode",
  "code",
  "dryRun",
  "confidence",
  "correctionType",
  "fileHash",
  // ページング・並び・フィルタ（PIIフリーな enum / 日付 / boolean）
  "page",
  "limit",
  "sortBy",
  "sortOrder",
  "includeArchived",
  "hasWarning",
  "filters",
  "propertyType",
  "registryStatus",
  "dmStatus",
  "dmSentMax", // DM送信回数フィルタ(未送信=0 のみ・非PIIの整数)。export 監査 detail.filters に載るので表示許可。
  "resendOnly", // 再送候補フィルタ("1" のみ・非PIIのフラグ)。⚠route の AUDIT_FILTER_KEYS に足すだけでは表示で [REDACTED] になる(PR-C)。
  "caseStatus",
  "introductionRoute",
  "bulkAssessmentSite", // 一括査定の会社の絞り込み(会社の固定値 / none・非PII・2026-11-30)。
  "businessType", // 取扱区分の絞り込み(仲介/買取再販/未定の固定値・非PII・2026-11-04)。
  "leadExclusion", // 除外申請の絞り込み(固定の4値・非PII)。
  "assignedTo",
  "updatedFrom",
  "updatedTo",
  "dateFrom",
  "dateTo",
  "exportedAt",
  // 法人番号サマリ系（件数・boolean のみ許可）。
  // 生値 corporateNumber は許可しない（audit_log:read で生の法人番号を返さない）。
  "corporateNumberCount",
  "corporateNumberMatchedCount",
  "corporateNumberHitCount",
  "corporateNumberAppliedCount",
  "hasCorporateNumber",
  // 派生長・ヒット数（生値ではなく長さ/件数のみ）
  "mgmtIdLen",
  "mgmtHitCount",
]);

/**
 * action 固有で追加許可するキー（allowlist へ合算）。
 * unknown action にはこれを付与せず ALWAYS_SAFE_KEYS のみで最も厳しく扱う。
 */
const ACTION_EXTRA_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  // 反響の資料送付(設計 2026-10-18)。files=ファイル数・totalSize=バイト数・outcome=unknown/sent_unrecorded・
  // statusChanged=反響を done にしたか。inquiryId/sendId=UUID。宛先・ファイル名は書かない設計(@codex 9巡目 P2)。
  agent_inquiry_material_send: new Set(["files", "totalSize", "outcome", "statusChanged"]),
  registry_pdf_mail_send: new Set(["inquiryId", "dealId", "sendId", "selectedAttachmentId"]),
  // 取引の書類をメールで送付(2026-12-20)。操作・ID・件数だけ(宛先・ファイル名・件名は書かない)。
  // selfCopy=控えの結果(sent/failed/unknown/skipped)・sender=差出人の見え方(self/info)。
  deal_mail_send: new Set([
    "sendId", "recipients", "sent", "failed", "unknown", "selfCopy", "sender", "documents", "attachments", "files", "totalSize",
  ]),
  identity_document_mail_send: new Set(["dealId", "sendId"]),
  agent_inquiry_material_apply: new Set(["statusChanged", "contactChanged"]),
  // 名簿(マンション名簿)から棟にした・埋めた(設計 2026-10-18)。catalogId=名簿の行の UUID・
  // kind=created/linked・filled=埋めた欄の名前(builtYear など)・propertyId=保存した物件の UUID。
  // 住所・建物名・値は書かない設計。
  "building.catalog_adopt": new Set(["catalogId", "kind", "filled", "propertyId"]),
  // 配信停止(郵送QR・公開経路)。draftId=対象宛先のUUID(非PII)・markedSent=送付済み
  // 未押下の手紙をその場で送付済み化したか・at=ISO時刻。氏名・住所は書かない設計。
  sale_dm_qr_unsubscribe: new Set(["draftId", "markedSent", "at"]),
  // 公開 /t/ のリンク開封(既存の抜け=allowlist 未収載で detail 全体が [REDACTED] だった)。
  // firstHit=常に true(初回のみ監査する設計)・at=ISO時刻。氏名・住所・トークンは載せない。
  sale_dm_tracking_hit: new Set(["firstHit", "at"]),
  // 公開LPの電話タップ(設計 §2.4)。at=ISO時刻のみ(反響ではないため outcome 系キーは無い)。
  sale_dm_lp_phone_tap: new Set(["at"]),
  // 公開LPのプレビュー表示(Task 6 で使用)。device=enum(sp/pc 等)・viewedAt=ISO時刻。
  sale_dm_lp_preview_view: new Set(["device", "viewedAt"]),
  // 公開LPの査定申込(設計 §2.5)。first=この宛先の初回申込か・at=ISO時刻・result=throttled(全体上限)。
  // 入力文字(氏名・電話・メール・要望)は載せない。宛先は targetId(draftId)で辿る。
  sale_dm_inquiry_submit: new Set(["first", "at", "result"]),
  // 広告用の公開ページ(/lp/<公開名>)の査定申込(設計 2026-10-20)。slug=公開名(公開のもの・PII ではない)・at=ISO時刻・
  // result=throttled(全体上限)。入力文字(氏名・電話・所在地・要望)は載せない。DMの種類は targetId で辿る。
  // recaptcha=reCAPTCHA の結果の列挙値(ok | low | unverified・2026-12-14)。点数・券・Google の返事は書かない。
  // adChannel=どの広告から来たか(決まった5つの値・2026-12-24)。
  lp_public_inquiry_submit: new Set(["slug", "at", "result", "recaptcha", "adChannel"]),
  // 広告用の公開ページの申込のボット記録(2026-11-24・lp-form-stamp.ts)。blocked=止めた(honeypot/too_fast・何も残さない)・
  // suspect=受け付けたが入力操作なし(no_js/bad_sig)。slug=公開名・reasons=理由の列挙値・utmSource/utmCampaign/utmContent=広告の印・
  // hasGclid=gclid の有無だけ(値は書かない)。IP・UA・入力値は書かない(CLAUDE.md §8・§19)。
  // hasClickId=広告のクリックID(gclid / gbraid / wbraid / yclid / oppref)のどれかがあるか(有無だけ・2026-12-20)。
  lp_inquiry_bot_blocked: new Set(["slug", "reasons", "utmSource", "utmCampaign", "utmContent", "hasGclid", "hasClickId"]),
  lp_inquiry_bot_suspect: new Set(["slug", "reasons", "utmSource", "utmCampaign", "utmContent", "hasGclid", "hasClickId"]),
  // HP(WordPress)の査定フォームの申込をサーバー間で受けた(2026-12-23)。result=accepted(新しく受けた)|duplicate(同じ申込の再送=増やさない)・
  // externalId=HP の投稿ID(数字だけ・PII ではない)・suspect=要確認で受けたか・at=ISO時刻。入力値・鍵・署名は書かない。申込は targetId で辿る。
  // adChannel=どの広告から来たか(決まった5つの値・2026-12-24)。
  hp_inquiry_submit: new Set(["result", "externalId", "suspect", "at", "adChannel"]),
  // HP からの要求を受けなかった(2026-12-23)。reason=signature(署名が合わない)|stale(時刻が古い・先すぎる)|invalid(形が違う)|
  // conflict(同じ番号で中身が違う)・externalId=形の合う投稿IDだけ(無ければ null)・at=ISO時刻。本文・鍵・署名は書かない。
  hp_inquiry_rejected: new Set(["reason", "externalId", "at"]),
  // 申込の段階(査定実施・媒介契約・成約)の記録・直し・取り消し(2026-12-20)。stage=列挙値・op=set|clear・at=段階の日時(ISO)・
  // changed=変わったか。入力値・連絡先は書かない。申込は targetId で辿る。
  sale_dm_inquiry_stage_update: new Set(["stage", "op", "at", "changed"]),
  // 申込の「どの広告から来たか」を手で直した(2026-12-24)。before/after=決まった5つの値・manual=手で直した印を付けたか
  // (false=外して自動で決め直した)・changed=変わったか。名前・電話・utm の生の値は書かない。申込は targetId で辿る。
  sale_dm_inquiry_ad_channel_update: new Set(["before", "after", "manual", "changed"]),
  // 電話で受けた申込を手で登録した(2026-12-24)。adChannel=決まった5つの値・receivedAt=受けた日時(ISO)・result=created。
  // 名前・電話・メール・要望・所在地は書かない(申込は targetId で辿る)。
  sale_dm_inquiry_phone_create: new Set(["adChannel", "receivedAt", "result"]),
  // 広告の成約データ(オフラインコンバージョン)の CSV 出力(2026-12-20)。count=行数・inquiryCount=申込の数・
  // from/to=条件の日付(YYYY-MM-DD)・format=google_ads_click。実行者は userId。クリックIDの値・申込の中身は書かない。
  sale_dm_conversion_csv_export: new Set(["count", "inquiryCount", "from", "to", "format"]),
  // 社内の申込一覧の閲覧(PII アクセスの痕跡)。count=表示件数・viewedAt=ISO時刻。対象キャンペーンは targetId。
  // filterChannel / filterOrigin=絞り込みの決まった値(無ければ null・2026-12-24)。
  sale_dm_inquiry_view: new Set(["count", "viewedAt", "filterChannel", "filterOrigin"]),
  // 申込の対応状況の変更。handleStatus=列挙値・updatedAt=ISO時刻(メモ本文は載せない)。
  sale_dm_inquiry_status_update: new Set(["handleStatus", "updatedAt"]),
  // 公開ページの申込の「通常に戻す/要確認にする」(営業よけ・2026-12-14)。to=normal|suspect・changed=変わったか・count=0|1。
  // 理由の文・点数・入力値は書かない。申込は targetId で辿る。
  sale_dm_inquiry_review_mark: new Set(["to", "changed", "count"]),
  // 取込ロールバックの監査メタデータ（PIIではなく復元対象の構造情報・件数）。
  // 件数/状態系（*Count / blocked）は何件削除・復元・ブロックされたかの非PII監査情報。
  // allowlist のみ（force-safe ではない）ため unknown / 他 action では保持されない。
  import_job_rollback: new Set([
    "restoredFields",
    "fieldNames",
    "deletedCount",
    "restoredPropertyCount",
    "restoredFieldCount",
    "blocked",
  ]),
  // S1b-3: copy/cut/contextmenu/print 試行の監査。detail は非PII enum のみ
  //   surface = どの PII 画面か（owner/property/history/import/registry/dashboard）
  //   trigger = 操作の発生源（clipboard/menu/print_dialog/keyboard）
  // url/path/selectedText/ownerName 等は allowlist 外のため引き続き [REDACTED]。
  pii_copy_attempt: new Set(["surface", "trigger"]),
  pii_cut_attempt: new Set(["surface", "trigger"]),
  pii_contextmenu_attempt: new Set(["surface", "trigger"]),
  pii_print_attempt: new Set(["surface", "trigger"]),
  // 巡回（現地調査）の他人閲覧監査。**誰の巡回を・どの権限で・何件見たか**が
  // 監査の本体なのに、キーが allowlist 外で全て [REDACTED] になっていた
  // （@codex #337。session_view / track_view は本 PR 以前からの漏れ）。
  //   sessionId / viewedStaffUserId = UUID 識別子（氏名・住所ではない。他の *Id と同格）
  //   scope = "all" | "staff" | "read_all" | "manage" の enum
  //   returned / pointsReturned = 件数、hasFrom / hasTo = boolean（期間指定の有無）
  // 氏名・座標・メモは detail に載せておらず、ここにも含めない（denylist も継続）。
  field_survey_session_view: new Set([
    "sessionId",
    "viewedStaffUserId",
    "scope",
  ]),
  field_survey_session_list_view: new Set([
    "viewedStaffUserId",
    "scope",
    "returned",
  ]),
  field_survey_track_view: new Set([
    "sessionId",
    "viewedStaffUserId",
    "pointsReturned",
    "hasFrom",
    "hasTo",
  ]),
  // 所有者一覧: 検索語そのものは保存せず**長さだけ**を残す（PII を監査に溜めない）。
  // mgmtIdLen が ALWAYS_SAFE にある前例と同格だが、action 固有に留める。
  owner_list: new Set(["keywordLen"]),
  // 受付帳×所有者取込: 氏名住所の生保存をやめた代わりの boolean。
  // hasZip は denylist に当たらないのでこちら、hasAddress は /addr/i に当たるため
  // force-safe 側（両方が必要＝片方だけだと片側が [REDACTED] になる）。
  owner_created_from_reception: new Set(["hasZip"]),
  // 調査ピンの他人閲覧監査。#337 で直した3 action と**同じ型の取り残し**
  // （認可・PII 横断監査 2026-07-30 で検出）。detail が全て [REDACTED] だと
  // 「誰のピンを・何件見たか」が監査から消える。
  //   pinId / viewedStaffUserId は UUID 識別子、*Returned は件数、has* は boolean。
  //   ⚠ownerStaffUserId は /owner/i denylist に当たるため force-safe 側で扱う。
  field_survey_pin_view: new Set(["pinId", "hasProperty"]),
  // 巡回の自動終了。⚠**実行者(userId)が null の記録**なので、detail が全部
  // [REDACTED] だと「誰の巡回が・なぜ・いつ終わったか」が監査から完全に消える
  // (@codex #356 P2)。押した人がいない自動処理ほど detail が頼りになる。
  //   sessionId = UUID、reason = enum、idleMinutes/pointCount = 数値。
  //   ⚠ownerStaffUserId は /owner/i denylist に当たるため force-safe 側で扱う。
  field_survey_session_auto_end: new Set([
    "sessionId",
    "reason",
    "idleMinutes",
    "pointCount",
  ]),
  field_survey_pin_list_others: new Set([
    "viewedStaffUserId",
    "pinsReturned",
    "hasSessionFilter",
    "hasPropertyFilter",
  ]),
  // DM送付記録(PR-A): 控えバッチと送付確定・個別記録の操作監査。detail は件数/UUID/日付のみ
  // (氏名・住所・note 本文は載せない)。batchId/logId/sentOn は ALWAYS_SAFE 外のため action 固有で許可。
  // excludedTerminal=拒否・宛先不明の反響で控え作成時に自動除外した宛先数(PR-B・非PII)
  // excludedAgent=業者(名簿・国交省の一覧)と同じ名前の所有者で自動除外した宛先数(2026-11-09・件数のみ)
  // excludedGaiji=名前に謄本の外字(私用領域の字)がある所有者で自動除外した宛先数(2026-11-11・件数のみ)
  // excludedPublic=名前が自治体・国の所有者で自動除外した宛先数(2026-11-24・件数のみ)
  // excludedSecond=同じ所有者あての2通目で自動除外した宛先数・demotedSecond=そのために DM判断を「送付不可」にした物件数(2026-11-16・件数のみ)
  dm_batch_create: new Set(["batchId", "reused", "createdAt", "excludedTerminal", "excludedAgent", "excludedGaiji", "excludedPublic", "excludedSecond", "demotedSecond"]),
  property_dm_csv_export: new Set(["batchId", "retry", "exportedAt"]),
  // API トークンの作り直し。wasRevoked=無効にしていたものを作り直したか(はい/いいえ)。値・頭の文字は載せない。
  api_token_regenerate: new Set(["wasRevoked"]),
  // 部屋を足した・間取り図を入れた(2026-12-25)。面積の有無・ページ数・面積の候補の数・差し替えか・
  // iPhone のショートカット(API トークン)からか。どれも数かはい/いいえだけ(部屋名・ファイル名は載せない)。
  room_create: new Set(["hasArea", "viaApiToken"]),
  room_floorplan_upload: new Set(["pageCount", "areaCount", "replaced", "viaApiToken"]),
  // 3D を入れた・別の部屋へ移した(2026-12-25)。fileId/fromRoomId/toRoomId=UUID・format=glb など・fileSize=バイト数・
  // viaApiToken=iPhone のショートカットからか。ファイル名・部屋名は載せない。
  room_model_upload: new Set(["fileId", "format", "fileSize", "viaApiToken"]),
  room_model_move: new Set(["fileId", "fromRoomId", "toRoomId"]),
  // 物件住所宛DM CSV: excludedAgent=所有者が業者(名簿・国交省の一覧)と同じ名前で外した物件数(2026-11-09・件数のみ)。
  property_address_dm_csv_export: new Set(["excludedAgent", "excludedGaiji", "excludedPublic"]),
  dm_sent_confirm: new Set(["batchId", "sentOn"]),
  dm_sent_record: new Set(["sentOn"]),
  // orphan=物件削除で孤児化した行への操作(admin 訂正経路=設計§2.4)を区別する boolean。
  dm_sent_record_delete: new Set(["logId", "orphan"]),
  // PR-B: 反響の手動記録。status=反響4種(enum)/reactedAt=YYYY-MM-DD。note 本文は載せない。
  dm_reaction_update: new Set(["logId", "status", "reactedAt", "orphan"]),
  // 既存バグ修正(設計§2.5): property_dm_log_view の viewedAt が未登録で [REDACTED] に潰れていた。
  // count/total/page は ALWAYS_SAFE のため viewedAt のみ追加。orphan=孤児一覧(admin)の閲覧。
  property_dm_log_view: new Set(["viewedAt", "orphan"]),
  // 売却促進DM: 操作事実の非PIIメタデータのみ allowlist(件数/enum/boolean/ISO日時)。
  // campaignId/variantId/propertyId/count/fields は ALWAYS_SAFE。本文・宛名・住所・メモ・trackingToken は
  // detail に載せておらず、ここにも含めない(perVariant の variantId キー別件数は redact のまま)。
  // scenarioCount=使ったDMの種類の数・blankBodyCount=本文を差し込めなかった宛先数(件数のみ・非PII)。
  sale_dm_campaign_create: new Set(["requested", "generated", "saved", "skippedByUnlink", "excludedTerminal", "excludedAgent", "excludedGaiji", "excludedPublic", "excludedSecond", "demotedSecond", "truncated", "scenarioCount", "blankBodyCount", "createdAt"]),
  sale_dm_assign_variants: new Set(["mode", "order", "assigned", "assignedLp", "assignedAt"]),
  // 「種類を変える」(物件単位・DMの種類 PR-S2 Task 5)。切り替えた宛先数と本文を差し込めなかった宛先数(件数のみ)。
  // campaignId/propertyId は ALWAYS_SAFE。文面・種類名は detail に載せない。
  sale_dm_scenario_change: new Set(["changedDrafts", "blankBodyCount"]),
  sale_dm_campaign_print: new Set(["printedAt", "excludedTerminal", "excludedAgent", "excludedGaiji", "excludedPublic"]),
  sale_dm_variant_create: new Set(["createdAt"]),
  sale_dm_variant_update: new Set(["updatedAt"]),
  sale_dm_variant_delete: new Set(["deletedAt"]),
  // LP型(設計 2026-09-08)。DM型と同じく件数/ID/日時のみ。見出し・本文・ラベルは載せない。
  sale_dm_lp_variant_create: new Set(["createdAt"]),
  sale_dm_lp_variant_update: new Set(["updatedAt"]),
  // detachedCount = 削除時に割当なしへ戻した未送付宛先の件数(数値のみ・PIIなし)。
  sale_dm_lp_variant_delete: new Set(["deletedAt", "detachedCount"]),
  // 発送(キャンペーン)の削除(2026-12-11 発注者・送付も反響も無い発送だけ)。消した宛先・DM型・LP型の件数と日時だけ。
  // campaignId は ALWAYS_SAFE。発送の名前・宛名・住所・本文は載せない。
  sale_dm_campaign_delete: new Set(["draftCount", "variantCount", "lpVariantCount", "deletedAt"]),
  sale_dm_lp_prompt_view: new Set(["viewedAt"]),
  sale_dm_lp_body_paste: new Set(["pastedAt", "faqCount", "bodyLength"]),
  // LP型の写真と図(設計 2026-09-08 §2.3)。ファイル名・ラベル・見出し・プロンプト本文は載せない。
  sale_dm_lp_asset_upload: new Set(["bytes", "width", "height", "uploadedAt"]),
  sale_dm_lp_asset_delete: new Set(["deletedAt"]),
  sale_dm_lp_media_update: new Set(["assetCount", "figureCount", "updatedAt"]),
  sale_dm_lp_image_prompt_view: new Set(["slot", "viewedAt"]),
  // 外部AI方式(PR-D2)。⚠プロンプト本文・手紙本文は detail に載せない(件数/ID/日時のみ)。
  sale_dm_prompt_view: new Set(["viewedAt"]),
  sale_dm_body_paste: new Set(["clearedCount", "pastedAt"]),
  // 「全宛先に適用」は多数の本文を書き換えるので、除外・スキップの件数も残す(設計§2.6)。
  sale_dm_template_apply: new Set([
    "appliedCount",
    "skippedScopeCount",
    "skippedTagCount",
    "appliedAt",
  ]),
  sale_dm_drafts_confirm: new Set(["confirmedAt"]),
  // 確定を取り消す(2026-12-13)。件数と日時だけ。
  sale_dm_drafts_unconfirm: new Set(["unconfirmedAt"]),
  sale_dm_draft_update: new Set(["updatedAt"]),
  sale_dm_draft_regenerate: new Set(["regeneratedAt"]),
  sale_dm_draft_mark_sent: new Set(["sentAt", "legacyGroup"]),
  sale_dm_draft_outcome_update: new Set(["deliveryStatus", "outcome", "undeliverableLinked", "undeliverableCleared", "updatedAt"]),
  sale_dm_undeliverable_clear: new Set(["restoredDmStatus", "clearedAt"]),
  // 宛先不明の解除(2026-11-13): 物件の id と件数だけ(氏名・住所は残さない)
  dm_undeliverable_clear: new Set([
    "propertyId",
    "cleared",
    "sharedSkipped",
    "otherSkipped",
    "flagsCleared",
    "dmStatusRestored",
  ]),
  // ワークスペース閲覧(PII の本文/宛名/住所を返す read)の監査。viewedAt=ISO日時のみ action 固有許可。
  // campaignId/count は ALWAYS_SAFE。recipientName/recipientAddress/body は denylist で [REDACTED]。
  sale_dm_campaign_view: new Set(["viewedAt"]),
  // 売却DM 設定更新(管理画面)。fields=変更したフィールド名の配列(値ではない・ALWAYS_SAFE)。
  // provider=enum / updatedAt=ISO日時 / target=対象識別子("singleton"・非PII・UUID列に載せられない
  // singleton の代替表現)。APIキー値・URL値・差出人値は detail に載せず、混入しても denylist で [REDACTED]。
  sale_dm_settings_update: new Set(["provider", "updatedAt", "target"]),
  // 謄本取得の資格情報 設定更新(管理画面)。target=対象識別子("singleton")・changed=変更した
  // フィールド名の配列(値ではない)。資格情報(ID/PW)の値は detail に載せず、混入しても denylist で [REDACTED]。
  registry_settings_update: new Set(["target", "changed"]),
  // 段階②(2026-07-31): 有料謄本取得の台帳。purchaseKeyHash=購入鍵(物件×地番×種別)の
  // sha256 先頭32桁(**地番そのものは載せない**=非PII)・outcome=succeeded|charged_but_failed。
  // 二重課金ガードが detail.purchaseKeyHash を検索するため、伏せると台帳が機能しない。
  // certificateType(owner|all)=請求種別。種別文字列は非PIIなので平文で残してよい。
  // 種類が空の謄本に人が種類を付けた(2026-12-12)。certificateType=owner|all の2値(非PII)。ファイル名は載せない。
  attachment_registry_type_set: new Set(["certificateType"]),
  attachment_type_change: new Set(["from", "to", "statusRaised", "statusChangeLogId", "statusReverted"]),
  registry_location_purchase: new Set([
    "purchaseKeyHash",
    "outcome",
    "certificateType",
  ]),
  // 会社情報 設定更新(管理画面)。target=対象識別子("singleton")・fields=変更したフィールド名の配列
  // (値ではない・ALWAYS_SAFE)・updatedAt=ISO日時。会社情報の値そのものは detail に載せず、
  // 混入しても denylist(/name/i,/addr/i,tel,fax,mail 等)で [REDACTED]。
  company_profile_update: new Set(["target", "updatedAt"]),
  // メール送信設定 更新(管理画面)。fields=変更したフィールド名の配列(値ではない・ALWAYS_SAFE)。
  // SMTPホスト/ユーザー/差出人/パスワード等の値は detail に載せず、混入しても denylist(/mail/i 等)で [REDACTED]。
  mail_settings_update: new Set(["fields"]),
  // 追客メール(ステップメール・設計 2026-11-16)。設定=ON/OFF と通の数だけ(件名・本文は載せない)。
  // 配信停止=result(recorded/already/missing/throttled)と止めた追客の数だけ。アドレス・トークンは載せない。
  lead_followup_settings_update: new Set(["enabled", "newCount", "holdCount"]),
  lead_followup_unsubscribe: new Set(["result", "stopped"]),
  lead_followup_manual_stop: new Set(["target", "result"]),
  lead_followup_send: new Set(["result", "series", "position", "code"]),
  // 取引の書類の発行(設計 2026-10-23 §4.9)。docType=書類の種類のキー・variant=purchase/sale など・
  // version=版の番号・formats=["pdf","xlsx"]。お客様名・住所・金額は載せない設計。
  deal_document_issue: new Set(["docType", "variant", "version", "formats"]),
  // 取引の一覧を Excel で保存した(2026-12-28)。count=件数・format=xlsx・status/businessType=絞り込みの選択肢のキー・
  // assignee=me|other(誰かは載せない)・hasQuery=探す言葉を入れていたか(言葉そのものは載せない)。お客様名・住所・金額は載せない。
  deal_list_export: new Set(["count", "format", "status", "businessType", "assignee", "hasQuery"]),
  // 新しい版を発行したときに古い版を消した(2026-11-20 発注者「最新版だけ残す」・領収書は消さない)。
  // versions=消した版の番号・keptVersion=残した版・fileErrors=消せなかったファイルの数。お客様名・金額は載せない。
  deal_document_prune: new Set(["docType", "variant", "versions", "keptVersion", "fileErrors"]),
  // 取引の物件の謄本の登記の現況を見た(設計 §4.6.1)。status=ok|unreadable・activeRights/cautions=件数だけ。権利者名・順位の中身は載せない。
  deal_registry_rights_view: new Set(["status", "activeRights", "cautions"]),
  // 取引の数値照合を見た(謄本を読んだとき)。summary=ok|mismatch|incomplete|none と件数だけ。
  deal_crosscheck_view: new Set(["summary", "mismatches", "compared"]),
  // 段取りの判定のために謄本を読んだ。result=yes|no|unknown だけ(件数・抵当権者は載せない)。
  deal_schedule_registry_read: new Set(["result"]),
  // 段取りの項目の操作。op=add|update|complete_pre・fields=変えた列の名前・count=件数。作業名は自由記述なので載せない。
  deal_schedule_update: new Set(["op", "fields", "count", "itemId", "completed"]),
  // 依頼文をコピーした。templateKey/itemKey=ひな形と段取りの項目の鍵だけ。文面・宛先・氏名・リンクは載せない。
  deal_request_draft_copy: new Set(["templateKey", "itemKey"]),
  // 中止の取引の削除(2026-12-11 発注者・管理者だけ・書類/リンク/添付の無い取引だけ)。dealNo=取引番号(連番・非PII)・
  // status は ALWAYS_SAFE・件数だけ。物件の id は ALWAYS_SAFE。お客様名・住所・金額は載せない。
  deal_delete: new Set(["dealNo", "partyCount", "scheduleItemCount", "deletedAt"]),
  // 作った添付ファイルの種類の削除(2026-12-11 発注者・使われていない種類だけ)。code/result は ALWAYS_SAFE。
  // stage=段階のキー・件数(消せたときは常に0)。種類の名前は載せない。
  doc_kind_delete: new Set(["stage", "attachmentCount", "inboxCount"]),
  // 所有者の情報を含む経緯を開いた。count=所有者の情報を含む行の数だけ。本文・氏名は載せない。
  history_timeline_view: new Set(["count"]),
  // 取引の設定のロゴ・角印。kind=logo|seal・op=set|clear・bytes/width/height=数値。ファイル名は載せない。
  deal_settings_image_update: new Set(["kind", "op", "bytes", "width", "height"]),
  // メール送信設定のテスト送信。result=sent|failed の enum / code=safeErrorCode() 由来の許可リスト一致
  // コードのみ(/^[A-Z][A-Z0-9_]{1,40}$/・管理者が原因(パスワード誤り/接続不可等)を切り分けるため)。
  // 宛先・SMTP応答の生メッセージは載せない。
  mail_settings_test: new Set(["result", "code"]),
  // 査定申込の通知メール送信(後続タスクで使用)。attempt=試行回数、recipientUserIds=通知先ユーザーIDの
  // 配列(UUID・氏名やメールアドレスではない)。本文・宛先メールアドレスは detail に載せない。
  inquiry_notify_sent: new Set(["attempt", "recipientUserIds"]),
  // 通知メール送信の失敗(後続タスクで使用)。code=safeErrorCode() 由来の分類コードのみ(SMTP応答の生
  // メッセージ・宛先は載せない)。
  inquiry_notify_failed: new Set(["attempt", "code"]),
  // 申込者への受付メール(自動返信)。宛先は申込者が書いた未確認のアドレスなので detail に載せない。
  // code=定型の分類コードのみ(failed: mail_not_configured / send_failed / safeErrorCode() 一致の
  // SMTPコード、skipped: disabled / duplicate / no_email)。sent は追加のキーなし。
  inquiry_auto_reply_sent: new Set([]),
  inquiry_auto_reply_failed: new Set(["code"]),
  inquiry_auto_reply_skipped: new Set(["code"]),
  // 宛名CSVの手紙の配信停止(QR)。result=recorded/already/unsent/missing/conflict/throttled・
  // batchId/itemId=UUID・createdLog=確定前の停止で送付記録を作ったか。氏名・住所・URL・トークンは載せない。
  dm_batch_qr_unsubscribe: new Set(["result", "batchId", "itemId", "createdLog", "at"]),
  // 表示名監査（read-only レポート）の閲覧/CSV 出力監査。detail は操作事実の
  // 非PIIメタデータのみ（entity/format=enum・viewedAt=ISO日時・各種件数/真偽）。
  // owner-prefixed な件数/真偽（ownerGroupCount/ownerTruncated/ownerNameVisible）は
  // /owner/i denylist に当たるため、下の force-safe / numeric-force-safe で別途許可する。
  // 生 name / owner オブジェクト / 住所等の PII は allowlist 外 + denylist で引き続き [REDACTED]。
  display_name_audit_view: new Set([
    "entity",
    "format",
    "viewedAt",
    "buildingGroupCount",
    "buildingTruncated",
  ]),
  // 郵便番号照合レポート（read-only）の閲覧/CSV 出力監査。detail は操作事実の
  // 非PIIメタデータのみ（postal-code-audit route の writeAuditLog 参照）。
  // boolean フラグ（apiConfigured/truncated/timeBudgetExhausted）と構造コンテナ
  // summary だけを allowlist 化する。件数系（processed/notProcessed/maxTargets/
  // timeBudgetMs + summary 子の match/mismatch/indeterminate）は数値限定の
  // numeric-force-safe 側で許可する（非数値は PII 流入の恐れがあるため [REDACTED]）。
  // owner 名 / zip / address 等の PII は route 側で記録しないが、混入しても
  // allowlist 外 + denylist で引き続き [REDACTED]。
  // 家屋番号の点検（read-only）の閲覧監査。件数とフラグだけ（物件ID・住所・家屋番号は記録しない）。
  // ⚠画面と API は 2026-10-24 に削除（対象0件で不要になった）。記録済みの監査ログを表示するため残す。
  building_number_audit_view: new Set(["truncated", "timeBudgetExhausted"]),
  postal_code_audit_list: new Set([
    "apiConfigured",
    "truncated",
    "timeBudgetExhausted",
    "summary",
  ]),
  postal_code_audit_csv_export: new Set([
    "apiConfigured",
    "truncated",
    "timeBudgetExhausted",
    "summary",
  ]),
  // 取込エラー行 CSV の出力監査。detail は非PII の件数のみ（何行・何列出したか）。
  // ⚠rawData の中身はもちろん**列名も route 側で記録していない**（列名は「所有者名」等、
  //   見出しがそのまま項目名になり得るため）。ここも件数2つだけを許可する。
  //   allowlist のみ（force-safe ではない）ので他 action では保持されない。
  import_error_csv_export: new Set(["rowCount", "columnCount"]),
  // DQ-03: 住所登記文字列 cleanup の監査メタデータ（非PII: 検出 type 配列・件数・boolean・
  // 結果コード・HTTP ステータス）。住所本文・検出文字列の生値は route 側で記録せず、
  // 混入しても allowlist 外 + denylist(/addr/i 等) で引き続き [REDACTED]。
  owner_registry_address_cleanup_preview: new Set([
    "detectedTypes",
    "removableTypeCount",
    "auditOnlyTypeCount",
    "manualReviewRequired",
  ]),
  owner_registry_address_cleanup_apply: new Set([
    "detectedTypes",
    "removableTypeCount",
    "manualReviewRequired",
    "httpStatus",
  ]),
  // 一覧 dry-run。summary は ALWAYS_SAFE コンテナだが、子キー cleanup/manual を再帰許可するため
  // ここにも登録する（total は ALWAYS_SAFE）。hasNextPage/truncated は非PIIメタデータ。
  owner_registry_address_candidates_list: new Set([
    "summary",
    "cleanup",
    "manual",
    "hasNextPage",
    "truncated",
  ]),
  // DQ-04: テキスト衛生（制御文字/文字化け）一覧 dry-run の監査メタデータ。すべて非PIIの
  // 数値カウンタ / boolean。summary は ALWAYS_SAFE コンテナだが、子キー（種別ごとの件数）は
  // 再帰でこの allowlist に照合されるためここに登録する（type / resultCount は ALWAYS_SAFE）。
  // 生値（name / address / note 等）は allowlist 外 + denylist で引き続き [REDACTED]。
  owner_text_hygiene_candidates_list: new Set([
    "summary",
    "hasNextPage",
    "truncated",
    "controlChars",
    "zeroWidth",
    "bidi",
    "replacementChar",
    "mojibake",
    "removableCandidates",
    "auditOnlyCandidates",
    "totalCandidates",
  ]),
  // 添付横断検索（GET /api/attachments/search）の非PII フィルタメタデータ。
  // targetType=対象種別(enum) / from・to=期間(ISO日付)。type / targetId / resultCount は
  // ALWAYS_SAFE。hasFileName は /name/i denylist ゆえ ACTION_FORCE_SAFE_KEYS 側で保持する。
  // 検索語（fileName 等）の生値は route 側で記録しないため対象外。
  attachment_search: new Set(["targetType", "from", "to"]),
  // registry_ocr_draft: OCR 下書き生成の非PII メタ（実行結果/件数のみ）。
  // raw OCR text・PDF 本文・氏名・住所等は route 側で一切載せない。
  registry_ocr_draft: new Set([
    "status",
    "pages",
    "charCount",
    "previewGenerated",
    "errorCode",
  ]),
  // 法人番号 一括反映: 件数のみ（owner.id 配列・法人番号・生値は載せない）。
  owner_correction_corporate_bulk_apply: new Set([
    "requested",
    "applied",
    "skipped",
  ]),
  // 割れた会社法人等番号の復元候補一覧(dry-run)・一括復元。件数と addressMode(enum)のみ。
  // summary は ALWAYS_SAFE コンテナだが子キー(split/fragment/total)を再帰許可するため登録する。
  // owner.id 配列・復元番号・会社名・住所の生値は route 側で記録せず、混入しても [REDACTED]。
  owner_correction_corporate_restore_list: new Set([
    "summary",
    "split",
    "fragment",
    "nameLost",
    "total",
    "truncated",
  ]),
  // addressMode(enum) は /addr/i denylist に当たるため ACTION_FORCE_SAFE_KEYS 側で保持する
  // (attachment_search の hasFileName と同型)。
  owner_correction_corporate_restore_apply: new Set([
    "requested",
    "applied",
    "skipped",
  ]),
  // 取込ガード(割れた会社法人等番号の修復)の件数サマリ。corporateRepair は
  // {split, fragment} の件数のみ(生値・氏名・住所は含めない)。container+子キーを許可。
  reception_owner_csv_import: new Set(["corporateRepair", "split", "fragment"]),
  owner_csv_import: new Set(["corporateRepair", "split", "fragment"]),
  // 法人番号 lookup/apply の監査メタデータ(全て非PII enum/boolean)。
  //   found/isClosed = boolean、source = provider 名 enum、httpStatus/result は base 許可。
  //   inputKind = company_corporate_number_12 / corporate_number_13 / invalid の enum。
  //   conflict = match / conflict / unknown の enum(法人名/住所の生値ではなく分類フラグ)。
  // 法人番号生値・会社名・住所は route 側で記録せず、混入しても allowlist 外 + denylist で [REDACTED]。
  owner_corporate_lookup: new Set([
    "found",
    "isClosed",
    "source",
    "inputKind",
    "conflict",
  ]),
  owner_corporate_apply: new Set(["isClosed", "source", "conflict"]),
  // PR-2b-2: 謄本 所在検索の監査メタデータ（非PII enum / 件数 / boolean のみ）。
  //   status = success/skipped/failed、reason = has_real_estate_number/insufficient_location、
  //   candidateCount = 候補件数、providerErrorCode = 失敗分類コード、confirmed = boolean。
  // 所在/地番/家屋番号/不動産番号/所有者PII は orchestration 側で載せず、混入しても
  // allowlist 外 + denylist（/addr/i 等）で引き続き [REDACTED]。
  registry_search: new Set([
    "status",
    "reason",
    "candidateCount",
    "providerErrorCode",
    "confirmed",
  ]),
  // 「貼り付けて物件化」の登録監査。detail は**真偽値だけ**で、
  // 貼った原文・氏名・電話・メール・住所は route 側で載せていない
  // (社内の恒久ルール「ログに外部由来の文字を出すときは許可リスト」)。
  //   attachmentCreated = 取込元PDFを添付として保存したか
  //   hasExternalKey    = 査定ナンバー等の外部キーがあったか
  //   inquirerSaved     = 問い合わせ者(申込者の氏名)を物件に残したか(真偽だけ・氏名は載せない)
  //   assigneeSet       = Excel まとめ取込で物件の担当者を付けたか(真偽だけ・2026-10-25)
  //   commentNoteSaved  = 貼り付けの自由記述(コメント等)を所有者の備考に残したか(真偽だけ・中身は載せない)
  // ⚠ownerCreated / ownerLinked は /owner/i の denylist に当たるため
  //   force-safe 側で保持する(値は boolean ゆえ PII 流入余地なし)。
  // ⚠ここに氏名・住所・原文のキーは**足さない**(安全なものだけを並べる方式)。
  paste_import_property_create: new Set(["attachmentCreated", "hasExternalKey", "inquirerSaved", "commentNoteSaved", "assigneeSet"]),
  // 編集中の鍵(設計 2026-09-17)。detail は UUID と enum のみ。
  // 氏名・画面の合言葉(生値もハッシュも)は載せない。
  edit_lock_acquire: new Set(["resourceType", "resourceId"]),
  edit_lock_takeover_expired: new Set(["resourceType", "resourceId", "previousUserId", "expiredBy"]),
  edit_lock_release: new Set(["resourceType", "resourceId"]),
  edit_lock_force_release: new Set(["resourceType", "resourceId", "previousUserId"]),
  // 謄本の自動取得。D10で追加した2フラグ(編集中の鍵のため物件の空欄補完/所有者の
  // 法人番号補完を見送ったか)に加えて、brief(design line 183)が求めていた
  // **既存の** detail キーもここで許可する(レビュー round1 #6: 発注者判断が
  // 「2フラグだけに絞る」ではなく「denylistの穴を広げない」ことだった、という
  // 巻き戻し)。生値がそのまま乗る mode/source/confirmed/providerRequestId/
  // fetchedAt は非PII enum・日時・分類子なので通常の allowlist で足りる。
  // propertyFillSkippedByEditLock は denylist に当たらないためここだけで足りるが、
  // ownerCorporateFillSkippedByEditLock は /owner/i denylist に先に当たるため
  // ACTION_FORCE_SAFE_KEYS 側でも保持する。owners{Matched,Created,Linked} は
  // 同じく /owner/i に当たるが「件数」なので数値限定の
  // ACTION_NUMERIC_FORCE_SAFE_KEYS 側で保持する(文字列は通さない)。
  registry_auto_fetch: new Set([
    "propertyFillSkippedByEditLock",
    "ownerCorporateFillSkippedByEditLock",
    "mode",
    "source",
    "confirmed",
    "providerRequestId",
    "fetchedAt",
  ]),
  // DMの種類(台帳)の追加・変更・削除(設計 §3.6/§4)。文面・指示文の中身は載せない。
  // update の changedFields = 変わった列名の配列(値ではない・updatedFields と同型)。
  sale_dm_scenario_create: new Set(["result"]),
  sale_dm_scenario_update: new Set(["changedFields"]),
  sale_dm_scenario_delete: new Set(["result"]),
  // 台帳の手紙の原本(貼り戻し)保存(Task 5)。文字数だけ・本文は載せない。
  sale_dm_scenario_letter_template: new Set(["length"]),
  // 台帳のLPの原本(貼り戻し)保存(Task 6)。文字数と節数だけ・本文・見出しは載せない。
  sale_dm_scenario_lp_template: new Set(["length", "sectionCount"]),
  // 台帳の写真と図の枠の保存(Task 7)。件数だけ・見出し・ラベルは載せない。
  sale_dm_scenario_media_update: new Set(["assetCount", "figureCount"]),
  // 台帳の手紙のイラストを選ぶ/外す(設計 2026-10-05)。付いたか外れたかだけ。
  sale_dm_scenario_letter_illustration_update: new Set(["hasIllustration"]),
  // 台帳のLP社内プレビュー閲覧(Task 7)。sale_dm_lp_preview_view と同じキー集合
  // (campaignId は台帳に無いので載せない。device/viewedAt のみ)。
  sale_dm_scenario_lp_preview_view: new Set(["device", "viewedAt"]),
  // 台帳の画像の指示文の閲覧(Task 7)。sale_dm_lp_image_prompt_view と同じキー集合
  // (campaignId は台帳に無いので載せない。slot/viewedAt のみ)。
  sale_dm_scenario_lp_image_prompt_view: new Set(["slot", "viewedAt"]),
};

/**
 * action 固有で「危険キー判定を上書きして必ず保持する」キー（完全一致）。
 * 例: import_job_rollback の fieldNames は所有者名等のPIIではなく復元対象の
 * 「フィールド名」なので保持する。/name/i の一律判定をこのキーだけ上書きする。
 * ownerName / userName / fileName / name / address / email / phone 等は
 * ここに含めないため、rollback でも引き続き [REDACTED] になる。
 * unknown action には付与しないため fieldNames は安易に残らない。
 */
const ACTION_FORCE_SAFE_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  import_job_rollback: new Set(["fieldNames"]),
  // ⚠**所有者の識別子 (UUID) が監査から消えていた**（認可・PII 横断監査 2026-07-30）。
  // ownerId / sourceOwnerId / targetOwnerId は ALWAYS_SAFE_KEYS に「安全」として
  // 登録されているのに、denylist の /owner/i が**先に**当たって常に [REDACTED] に
  // なっていた。結果「誰に対する操作か」が所有者系の監査から読めない。
  // 値は UUID で氏名・住所は入らないため、実際にこのキーを書いている action に
  // 限って force-safe で保持する（全 action 一律にすると ownerName 等の
  // 取りこぼしリスクが出るため、action を明示する）。
  owner_memo_create: new Set(["ownerId"]),
  owner_correction_merge: new Set(["sourceOwnerId", "targetOwnerId", "dmLogsMoved", "dmBatchItemsMoved", "dmDraftsMoved", "dmAssociationsMoved"]),
  owner_correction_mislink: new Set([
    "propertyOwnerId",
    "previousOwnerId",
    "newOwnerId",
  ]),
  // 調査ピンの他人閲覧監査。「誰のピンを見たか」= ownerStaffUserId も UUID だが
  // /owner/i に当たるため force-safe 側で保持する（#337 と同じ型の取り残し）。
  field_survey_pin_view: new Set(["ownerStaffUserId"]),
  // 巡回の自動終了。⚠**実行者(userId)を null にした**ぶん、「誰の巡回だったか」は
  // ここでしか分からない。UUID だが /owner/i に当たるため force-safe 側で保持する
  // (@codex #356 P2・上と同じ型の取り残し)。
  field_survey_session_auto_end: new Set(["ownerStaffUserId"]),
  // 受付帳×所有者取込: 氏名住所を生保存する代わりに「項目が入っていたか」の
  // boolean を残す。hasAddress は /addr/i denylist に当たるため force-safe 側
  // （値は boolean ゆえ PII 流入余地なし。attachment_search の hasFileName と同型）。
  owner_created_from_reception: new Set(["hasAddress"]),
  // display_name_audit_view の owner-prefixed な真偽メタデータ。/owner/i denylist に
  // 当たるが PII ではなく「owner 群を切り捨てたか / owner 名を生値表示できたか」の
  // boolean 監査情報。force-safe で保持する（値は boolean ゆえ PII 流入余地なし）。
  // ownerGroupCount（件数）は数値限定の numeric-force-safe 側で許可する。
  display_name_audit_view: new Set(["ownerTruncated", "ownerNameVisible"]),
  // attachment_search: hasFileName は /name/i denylist に当たるが「ファイル名フィルタを
  // 使ったか」の boolean ゆえ PII 流入余地なし。force-safe で保持する。
  attachment_search: new Set(["hasFileName"]),
  // corporate-restore-apply: addressMode は /addr/i denylist に当たるが
  // "nta" | "cleaned" の enum(住所の反映モード)で PII 流入余地なし。force-safe で保持する。
  owner_correction_corporate_restore_apply: new Set(["addressMode"]),
  // 「貼り付けて物件化」: ownerCreated / ownerLinked は「所有者を作ったか・
  // 紐付けたか」の boolean。/owner/i denylist に当たるが値は boolean ゆえ
  // PII 流入余地なし(owner_created_from_reception の hasAddress と同型)。
  // これが伏せ字のままだと、所有者・紐付けが実際に作られたのかが
  // 管理者に一切分からない = 監査の意味が消える(@codex PR#414 4巡目)。
  paste_import_property_create: new Set(["ownerCreated", "ownerLinked"]),
  // registry_auto_fetch: ownerCorporateFillSkippedByEditLock は「所有者の法人番号の
  // 補完を鍵のため見送ったか」の boolean。/owner/i denylist に当たるが値は boolean
  // ゆえ PII 流入余地なし(他の *SkippedByEditLock/*hasXxx と同型)。
  registry_auto_fetch: new Set(["ownerCorporateFillSkippedByEditLock"]),
  // pdf_import: ownersFromFullCertificate は「全部事項の判定結果から所有者を反映したか」の
  // boolean。/owner/i denylist に当たるが値は boolean のみ(process.ts で常に boolean を入れる)。
  pdf_import: new Set(["ownersFromFullCertificate"]),
};

/**
 * action 固有で「危険キー判定を上書きするが、値が有限数値のときに限り保持する」
 * キー（完全一致）。非数値が来た場合は PII 流入の恐れがあるため [REDACTED] にする。
 *
 * 例: pdf_import(謄本PDF取込) の owner 反映件数 ownersMatched/Created/Linked。
 * キー名に "owner" を含み /owner/i denylist に一致するが、有限数値(件数)のときだけ
 * 可視化する。owner 名/住所/郵便番号等の PII は依然 allowlist 外 + denylist で
 * [REDACTED]。unknown / 他 action では保持しない。
 */
const ACTION_NUMERIC_FORCE_SAFE_KEYS: Readonly<
  Record<string, ReadonlySet<string>>
> = {
  pdf_import: new Set(["ownersMatched", "ownersCreated", "ownersLinked"]),
  // registry_auto_fetch も pdf_import と同じ owner 反映件数を detail に載せる
  // (レビュー round1 #6)。文字列が紛れ込んでも数値限定なので通さない。
  registry_auto_fetch: new Set(["ownersMatched", "ownersCreated", "ownersLinked"]),
  // 旧 dm-export から続く既知の表示劣化の修正: skippedAddressMissingCount は /addr/i denylist に
  // 当たるが「住所が空欄の所有者数」という有限数値のときだけ保持する(非数値は [REDACTED])。
  property_dm_csv_export: new Set(["skippedAddressMissingCount"]),
  // display_name_audit_view の owner 群件数。/owner/i denylist に当たるが有限数値
  // （群数）のときだけ保持する。非数値は PII 流入の恐れがあるため [REDACTED]。
  display_name_audit_view: new Set(["ownerGroupCount"]),
  // 郵便番号照合レポートの件数メタデータ。有限数値のときだけ保持する。
  // processed/notProcessed/maxTargets/timeBudgetMs はトップレベル、
  // match/mismatch/indeterminate は summary 子（同一 numericSafe 集合が再帰で
  // 全階層に適用される）。非数値が来た場合は PII 流入の恐れがあるため [REDACTED]。
  // （match は ALWAYS_SAFE だが numeric-force-safe が優先されるため、postal action
  //  では非数値 match も [REDACTED] になる＝防御の二重化。）
  // 家屋番号の点検の件数（有限数値のときだけ）。
  building_number_audit_view: new Set(["returned", "suggested"]),
  postal_code_audit_list: new Set([
    "processed",
    "notProcessed",
    "maxTargets",
    "timeBudgetMs",
    "match",
    "mismatch",
    "indeterminate",
  ]),
  postal_code_audit_csv_export: new Set([
    "processed",
    "notProcessed",
    "maxTargets",
    "timeBudgetMs",
    "match",
    "mismatch",
    "indeterminate",
  ]),
};

const EMPTY_KEY_SET: ReadonlySet<string> = new Set();

/**
 * allowlist より優先して必ず `[REDACTED]` にする危険キーの「完全一致」集合
 * （小文字比較）。短いトークンは部分一致だと誤検知（template→lat 等）するため
 * 完全一致にする。
 */
const DANGEROUS_EXACT_KEYS: ReadonlySet<string> = new Set([
  "name",
  "address",
  "addr",
  "owner",
  "email",
  "mail",
  "phone",
  "tel",
  "fax",
  "zip",
  "postal",
  "kana",
  "namekana",
  "note",
  "memo",
  "remarks",
  "keyword",
  "text",
  "body",
  "content",
  "html",
  "raw",
  "rawtext",
  "pdftext",
  "fulltext",
  "token",
  "secret",
  "password",
  "passwd",
  "pwd",
  "credential",
  "credentials",
  "apikey",
  "api_key",
  "accesskey",
  "access_key",
  "env",
  "lat",
  "lng",
  "lon",
  "latitude",
  "longitude",
  "coordinates",
  "coords",
  "geo",
  "gps",
  "ip",
  "ipaddress",
  "ip_address",
  "useragent",
  "user_agent",
  "mgmtid",
  "mgmt_id",
]);

/**
 * 危険な複合キー（PII を含むことが明らかな語を含む）の部分一致パターン。
 * 完全一致では拾えない ownerName / userAddress / pdfText 等を捕捉する。
 * 誤検知を避けるため、十分に特徴的な語のみを部分一致対象にする。
 */
const DANGEROUS_PATTERNS: readonly RegExp[] = [
  /name/i, // ownerName, userName, lastName, fileName 等（安全側で除去）
  /addr/i, // address, ownerAddress, addressLine
  /owner/i, // ownerName, coOwners 等
  /email/i,
  /mail/i,
  /phone/i,
  /passw/i, // password, passwd
  /secret/i,
  /token/i,
  /apikey/i,
  /api_key/i,
  /accesskey/i,
  /credential/i,
  /rawtext/i,
  /pdftext/i,
  /fulltext/i,
  /latitude/i,
  /longitude/i,
  /coordinate/i,
  /postal/i,
];

function isDangerousKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (DANGEROUS_EXACT_KEYS.has(lower)) return true;
  for (const p of DANGEROUS_PATTERNS) {
    if (p.test(key)) return true;
  }
  return false;
}

function allowlistForAction(action: string | null | undefined): ReadonlySet<string> {
  if (!action) return ALWAYS_SAFE_KEYS;
  const extra = ACTION_EXTRA_KEYS[action];
  if (!extra) return ALWAYS_SAFE_KEYS;
  return new Set([...ALWAYS_SAFE_KEYS, ...extra]);
}

// action 固有で危険キー判定を上書きして保持するキー集合。
// unknown / 未登録 action では空集合（上書きなし）。
function forceSafeForAction(
  action: string | null | undefined,
): ReadonlySet<string> {
  if (!action) return EMPTY_KEY_SET;
  return ACTION_FORCE_SAFE_KEYS[action] ?? EMPTY_KEY_SET;
}

// action 固有で「有限数値のときに限り危険キー判定を上書きして保持する」キー集合。
// unknown / 未登録 action では空集合（上書きなし）。
function numericForceSafeForAction(
  action: string | null | undefined,
): ReadonlySet<string> {
  if (!action) return EMPTY_KEY_SET;
  return ACTION_NUMERIC_FORCE_SAFE_KEYS[action] ?? EMPTY_KEY_SET;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    Object.prototype.toString.call(v) === "[object Object]"
  );
}

function sanitizeValue(
  value: unknown,
  allow: ReadonlySet<string>,
  forceSafe: ReadonlySet<string>,
  numericSafe: ReadonlySet<string>,
  depth: number,
): unknown {
  if (depth > MAX_DEPTH) return REDACTED;

  if (Array.isArray(value)) {
    return value.map((el) =>
      sanitizeValue(el, allow, forceSafe, numericSafe, depth + 1),
    );
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (numericSafe.has(k)) {
        // action 固有で危険キー判定を上書きするが、有限数値のときに限り可視化する
        // （非数値は PII 流入の恐れがあるため [REDACTED]）。例: pdf_import の owner 件数。
        out[k] = typeof v === "number" && Number.isFinite(v) ? v : REDACTED;
      } else if (forceSafe.has(k)) {
        // action 固有で危険キー判定を上書きして保持（例: rollback の fieldNames）。
        out[k] = sanitizeValue(v, allow, forceSafe, numericSafe, depth + 1);
      } else if (isDangerousKey(k)) {
        out[k] = REDACTED;
      } else if (allow.has(k)) {
        out[k] = sanitizeValue(v, allow, forceSafe, numericSafe, depth + 1);
      } else {
        out[k] = REDACTED;
      }
    }
    return out;
  }

  // プリミティブ: number / boolean / null は安全。
  // string は「許可キー配下」でのみここに到達するため、そのまま残す。
  return value;
}

/**
 * AuditLog.detail を action 別 allowlist + 危険キー denylist + 再帰マスクで安全化する。
 * 元のオブジェクトは変更せず、安全化したクローンを返す。
 *
 * - object: 許可キーのみ値を残し（さらに再帰）、それ以外は [REDACTED]。危険キーは常に [REDACTED]。
 * - array : 各要素を再帰処理。
 * - primitive（detail 自体が string 等）: number/boolean/null は残し、string は安全と判断できないため [REDACTED]。
 * - null / undefined: そのまま返す。
 */
export function sanitizeAuditDetail(
  action: string | null | undefined,
  detail: unknown,
): unknown {
  if (detail === null || detail === undefined) return detail;

  const allow = allowlistForAction(action);
  const forceSafe = forceSafeForAction(action);
  const numericSafe = numericForceSafeForAction(action);

  if (Array.isArray(detail) || isPlainObject(detail)) {
    return sanitizeValue(detail, allow, forceSafe, numericSafe, 0);
  }

  // detail 自体がプリミティブのケース（通常は object だが念のため）。
  if (typeof detail === "string") return REDACTED;
  return detail;
}
