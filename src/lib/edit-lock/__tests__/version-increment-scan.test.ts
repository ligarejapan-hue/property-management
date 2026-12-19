import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * 物件・所有者の「編集で変える項目」を書く経路は、必ず版番号(version)を進める。
 * 進めない経路は、編集画面で変えられない項目だけを書くものに限り、ここに理由つきで
 * 載せる(仕様 5.4 / Task 9)。
 *
 * ⚠新しい書き込みを足したら、版番号を進めるか、この一覧に理由つきで足すかのどちらか。
 * 一覧の正本は `docs/superpowers/plans/2026-09-18-edit-lock-version-inventory.md`。
 * 表を更新したらこのテストの2つの Record にも同じ内容を写すこと(テストは
 * 「検出した箇所が1件残らず一覧にあるか」「一覧の行がまだそこにあるか」だけを
 * 機械的に見る。版番号を実際に進めているかどうかは、個別の振る舞いテストが見る)。
 */

/** 版番号を進める書き込み(人が編集できる項目を書く)。値は「何を書くか」の説明。 */
const VERSIONED: Record<string, string> = {
  "src/lib/dm-owner-judge/service.ts:66":
    "property.dmStatus=hold+dmOwnerPending(所有者が入っていない送付可を未判断に戻す・2026-11-14)+version increment" +
    "(物件行ロック後・編集の鍵があれば書かない)",
  "src/lib/dm-owner-judge/service.ts:136":
    "property.dmStatus=send/no_send+dmOwnerPending=false(所有者が入ったときの自動仕分け・2026-11-14)+version increment" +
    "(物件行ロック後・編集の鍵があれば書かない)",
  "src/lib/dm-owner-judge/service.ts:165":
    "property.dmStatus=no_send+dmOwnerPending=false(送付可なのに業者の名簿と同じ名前の所有者・2026-11-16)+version increment" +
    "(物件行ロック後・編集の鍵があれば書かない)",
  "src/app/api/admin/owners/[id]/correction/address-fill/route.ts:275":
    "owner.address(空欄補完)+version increment",
  "src/app/api/admin/owners/[id]/correction/archive/route.ts:249":
    "owner.isArchived(アーカイブ)+version increment",
  "src/app/api/admin/owners/[id]/correction/unarchive/route.ts:70":
    "owner.isArchived=false(アーカイブを戻す・2026-11-24)+version increment(所有者行ロック後)",
  "src/app/api/admin/owners/[id]/correction/contact-fix/route.ts:332":
    "owner の連絡先フィールド(動的 [field])+version increment",
  "src/app/api/admin/owners/[id]/correction/name-fix/route.ts:239":
    "owner.name(補正)+version increment",
  "src/app/api/admin/owners/[id]/correction/text-fix/route.ts:299":
    "owner の動的 [field]/currentZip+version increment",
  "src/app/api/admin/owners/[id]/registry-address-cleanup/route.ts:168":
    "owner.address(登記文字列除去)+version increment",
  "src/app/api/admin/owners/correction/corporate-number-bulk-apply/route.ts:124":
    "owner.corporateNumber(空欄埋め)+version increment",
  "src/app/api/admin/owners/correction/corporate-restore-apply/route.ts:135":
    "owner.name(断片型の救出)+version increment",
  "src/app/api/admin/owners/correction/corporate-restore-apply/route.ts:208":
    "owner.name/corporateNumber/companyRegistryNumber/address(分断型復元)+version increment",
  "src/app/api/admin/owners/correction/merge/route.ts:754":
    "owner.isArchived(統合で消えるsource)+version increment",
  "src/app/api/admin/owners/correction/merge/route.ts:787":
    "owner.currentAddress/currentZip(master引き継ぎ)+法人のペアの address/zip/phone/corporateNumber/companyRegistryNumber/email/nameKana(空欄だけ・2026-11-24)+version increment",
  "src/app/api/admin/owners/correction/mislink/route.ts:518":
    "owner の version のみ進める(所有者付け替えのinvalidation)",
  "src/app/api/admin/owners/correction/mislink/route.ts:531":
    "owner(target) の version のみ進める(付け替え先のinvalidation)",
  "src/app/api/admin/owners/correction/mislink/route.ts:545":
    "property の version のみ進める(付け替えのinvalidation)",
  // 2026-11-30: 導入ルートが一括査定以外になったら一括査定の会社も空にする処理を足して 619→631。
  "src/app/api/import/csv/route.ts:631":
    "property の UPDATABLE_PROPERTY_FIELDS(CSV重複更新。棟だけつなぐ行も同じ更新で進める)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/app/api/import/jobs/[jobId]/rollback/route.ts:578":
    "property の RESTORABLE_PROPERTY_FIELDS+棟のつなぎ(buildingId/buildingName)(ロールバック復元)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/app/api/import/jobs/[jobId]/rows/[rowId]/manual-link-reception-owner/route.ts:335":
    "owner の住所ペア空欄補完(fieldPatch)+version increment",
  "src/app/api/import/jobs/[jobId]/rows/[rowId]/manual-link-reception-owner/route.ts:380":
    "property.lotNumber/buildingNumber(空欄補完)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/app/api/import/jobs/[jobId]/rows/[rowId]/route.ts:243":
    "owner の住所ペア空欄補完(fieldPatch)+version increment",
  "src/app/api/import/reception-owner/route.ts:362":
    "property.lotNumber/buildingNumber/roomNo(空欄補完)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/app/api/import/reception-owner/route.ts:418":
    "property.dmStatus(hold→send昇格)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/app/api/import/reception-owner/route.ts:695":
    "owner の住所ペア空欄補完(fieldPatch)+version increment",
  "src/app/api/import/reception-owner/route.ts:759":
    "owner.corporateNumber(空欄埋め)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/app/api/import/reception-owner/route.ts:771":
    "owner.corporateNumber/companyRegistryNumber(分断型復元の空欄埋め)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/app/api/owners/[id]/corporate-apply/route.ts:368":
    "owner の法人番号適用フィールド(編集画面の保存窓口)+version increment",
  "src/app/api/owners/[id]/corporate-cleanup/route.ts:248":
    "owner.name/address/note/corporateNumber(クリーンアップ適用)+version increment",
  "src/app/api/owners/[id]/route.ts:213":
    "owner の編集画面フィールド一式(編集画面の本体保存窓口)+version increment",
  "src/app/api/properties/[id]/actions/route.ts:167":
    "property のアクション実行結果フィールド(assign_to_me等)+version increment",
  "src/app/api/properties/[id]/clear-dm-undeliverable/route.ts:72":
    "restoreDmStatus 指定時のみ property.dmStatus+version increment" +
    "(Task 9で修正: dmStatus書き戻し時に元は進めていなかった。" +
    "dmUndeliverableAtのみのクリアは対象外[ALLOWED]と同じ理由で進めない)",
  "src/app/api/properties/[id]/dm-logs/[logId]/reaction/route.ts:280":
    "property.dmStatus(undeliverable連動のno_send昇格)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/app/api/properties/[id]/parcel-change/route.ts:87":
    "property.lotNumber/extraParcels(分筆・合筆の記録・2026-11-06)+version increment" +
    "(物件の行ロック→編集中の鍵の確認→版の条件つき更新。取引の選びは物件の行のあとに直す)",
  "src/app/api/properties/[id]/parcel-detach/route.ts:77":
    "property.extraParcels(この筆を別の物件にする・2026-11-06)+version increment" +
    "(物件の行ロック→編集中の鍵の確認→版の条件つき更新。新しい物件は同じトランザクションで作る)",
  // 2026-11-30: 一括査定の会社の検査(planBulkAssessmentSitePatch)を足して 628→641。
  "src/app/api/properties/[id]/route.ts:643":
    "property の編集画面フィールド一式(編集画面の本体保存窓口)+version increment",
  "src/lib/bulk-assessment-site-backfill.ts:117":
    "property.bulkAssessmentSite(既にある一括査定の物件に会社を入れる one-shot・2026-11-30)+version increment" +
    "(物件の行ロック→一括査定で会社が空のときだけの条件つき更新)",
  "src/app/api/properties/bulk-update/route.ts:97":
    "property.caseStatus/registryStatus/dmStatus/assignedTo(一括更新)+version increment",
  "src/lib/dm-reaction/clear-undeliverable.ts:184":
    "宛先不明の解除(2026-11-13): DM可否を no_send→send に戻すときだけ property.dmStatus+version increment" +
    "(dmUndeliverableAt だけ外すときは進めない=ALLOWED の3件と同じ理由)",
  "src/lib/building-link/rename.ts:126":
    "property.buildingName(棟の名前を直したとき、つながっている全部屋へ反映)+version increment" +
    "(段3 Task 14。部屋の行(id順 FOR UPDATE)→棟の行(FOR NO KEY UPDATE)の後・編集中の鍵が0件のときだけ同じトランザクションで書く。" +
    "反映の直前に新しく鍵を取った人の保存は、この version の増分で 409 になる)",
  "src/lib/sales-sheet/property-writeback/apply-writeback.ts:30":
    "property の販売条件(販売図面の作成画面で入れた値の書き戻し)+version increment" +
    "(F3で追加。呼び出し側が FOR UPDATE と担当者スコープを取った上で、" +
    "where に version を付けて書く)",
  "src/app/api/properties/sale-dm/campaigns/[id]/properties/[propertyId]/scenario/route.ts:212":
    "property.dmScenarioId(売却DMの発送の画面から物件単位で「種類を変える」)+version increment" +
    "(DMの種類 PR-S2 Task 5。物件行 FOR UPDATE・編集中の鍵の確認の後、where に読んだ version を付けて書く)",
  "src/app/api/properties/sale-dm/drafts/[id]/outcome/route.ts:245":
    "property.dmStatus(宛先不明連動のno_send昇格)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/lib/investigation/fetch-investigation.ts:371":
    "property.zoningDistrict/buildingCoverageRatio/floorAreaRatio(取得したとき空欄だけ写す・2026-11-14)+version increment" +
    "(呼び出し側が物件行をロック済み・写すものが無ければ書かない)",
  "src/lib/investigation/fetch-investigation.ts:878":
    "property.zoningDistrict/buildingCoverageRatio/floorAreaRatio(調査確定の書き戻し)+version increment",
  "src/lib/registry-fetch/auto-fetch.ts:255":
    "property.registryStatus(scheduled解除=previousStatusへ戻す)+version increment" +
    "(Task 9で修正: 元は進めていなかった)",
  "src/lib/registry-fetch/auto-fetch.ts:4338":
    "property.registryStatus=scheduled(有料取得の予約)+version increment",
  "src/lib/registry-fetch/auto-fetch.ts:4579":
    "property.registryStatus=obtained(有料取得の確定)+version increment",
  "src/lib/registry-pdf/process.ts:276":
    "owner.corporateNumber(空欄補完・fillOwnerCorporateNumberIfUnlocked)+version increment" +
    "(Task 7で修正済)",
  "src/lib/registry-pdf/process.ts:319":
    "owner.address(同じ物件で同じ人を使い回したとき、住所が空なら埋める・この実行が書いた住所のままなら後の行の住所に替える・setOwnerAddressGuarded・2026-11-12 @codex #710)+version increment",
  "src/lib/registry-pdf/process.ts:1251":
    "property.registryStatus/realEstateNumber/lotNumber/buildingNumber/exclusiveAreaRegistry/landArea/landAreaMethod/totalFloorArea(取得状況前進+空欄補完)+version increment",
  "src/lib/registry-pdf/fill-areas.ts:157":
    "property.exclusiveAreaRegistry/landArea/landAreaMethod/totalFloorArea/lotNumber/buildingNumber/structureType/builtYear/builtMonth(謄本から空欄補完・2026-10-25/11-01)+version increment" +
    "(行ロック後に読み直し・編集中の鍵の間は見送り・where に version)",
  "src/lib/registry-owner-check/service.ts:542":
    "property.dmStatus hold→send(謄本の名義の確認で「送付可に戻す」・2026-11-08)+version increment",
  "src/lib/dm-batch/second-letter.ts:345":
    "property.dmStatus send→no_send(同じ所有者あての2通目で宛先が残らなかった物件・2026-11-16)+version increment" +
    "(物件行ロック後・編集の鍵があれば書かない)",
};

/**
 * 版番号を進めない書き込み。**編集画面で変えられない項目だけ**を書くものに限る。
 * `reason` = 書く項目 + なぜ編集画面から書けないと確認したか。
 * `keys` = 実際に `data:` へ許可する項目名(review Minor 4)。走査は「一覧にある」
 *   だけでなく「その `data:` の中身が `keys` の部分集合か」も確認する。ここに
 *   無いキーを書くよう変わったら、鍵を外すか version increment を足すかの
 *   判断をやり直すべきサイン。
 * `isComment: true` = 正規表現がコードコメントを誤検出したもの(実際の呼び出しが
 *   存在しない)。この場合 `keys` による payload 確認はできない(対象が無いため)。
 */
interface AllowedEntry {
  reason: string;
  keys?: readonly string[];
  isComment?: true;
}

const ALLOWED_WITHOUT_VERSION: Record<string, AllowedEntry> = {
  "src/lib/registry-owner-check/service.ts:568": {
    reason: "property.dmOwnerPending のみ(名義の確認で人が DM を選んだので所有者待ちの印を下ろす・2026-11-14)",
    keys: ["dmOwnerPending"],
  },
  "src/lib/dm-owner-judge/service.ts:74": {
    reason: "property.dmOwnerPending のみ(所有者待ちの印。編集画面の送信項目に無い・2026-11-14)",
    keys: ["dmOwnerPending"],
  },
  "src/lib/dm-owner-judge/service.ts:102": {
    reason: "property.dmOwnerPending のみ(人が先に DM判断を決めた物件の印を下ろす・2026-11-14)",
    keys: ["dmOwnerPending"],
  },
  "src/app/api/admin/owners/correction/merge/route.ts:516": {
    reason: "owner.updatedAt のみ(行ロック獲得のための touch。updatedAt は編集画面の送信項目に無い)",
    keys: ["updatedAt"],
  },
  "src/app/api/admin/owners/correction/merge/route.ts:524": {
    reason: "owner.updatedAt のみ(同上・source側の行ロックtouch)",
    keys: ["updatedAt"],
  },
  "src/app/api/admin/owners/correction/mislink/route.ts:406": {
    reason: "owner.updatedAt のみ(行ロック獲得のための touch)",
    keys: ["updatedAt"],
  },
  "src/app/api/admin/owners/correction/mislink/route.ts:435": {
    reason: "property.updatedAt のみ(行ロック獲得のための touch)",
    keys: ["updatedAt"],
  },
  "src/app/api/import/jobs/[jobId]/rows/[rowId]/manual-link-reception-owner/route.ts:281": {
    reason: "owner.updatedAt のみ(行ロック獲得のための touch)",
    keys: ["updatedAt"],
  },
  "src/app/api/import/jobs/[jobId]/rows/[rowId]/route.ts:209": {
    reason: "owner.updatedAt のみ(行ロック獲得のための touch)",
    keys: ["updatedAt"],
  },
  // 2026-10-25: 担当者(assignedTo)の受け取りと形の検査で 605→620。
  // 2026-11-30: 一括査定の会社(leadSourceProfile)の受け取りで 627→633。
  "src/app/api/import/paste/commit/route.ts:633": {
    reason: "owner.updatedAt のみ(既存所有者へのリンク可否確認のための touch)",
    keys: ["updatedAt"],
  },
  "src/app/api/import/reception-owner/route.ts:629": {
    reason: "owner.updatedAt のみ(行ロック獲得のための touch)",
    keys: ["updatedAt"],
  },
  "src/app/api/owners/[id]/memos/route.ts:241": {
    reason:
      "コメント内の記述(実際の呼び出しではない。owner.updateMany の使い方を説明する" +
      "コードコメントが正規表現に引っかかっただけ)",
    isComment: true,
  },
  "src/app/api/owners/[id]/memos/route.ts:252": {
    reason: "owner.updatedAt のみ(メモ作成のための行ロックtouch。owner本体は書かない)",
    keys: ["updatedAt"],
  },
  "src/app/api/properties/[id]/dm-logs/[logId]/reaction/route.ts:293": {
    reason:
      "property.dmUndeliverableAt=null のみ(残数ゼロでの自動解除。dmUndeliverableAtは" +
      "PropertyEditForm の FORM_FIELDS に無く編集画面から書けない)",
    keys: ["dmUndeliverableAt"],
  },
  "src/app/api/properties/[id]/dm-logs/[logId]/route.ts:90": {
    reason:
      "property.dmUndeliverableAt=null のみ(送付記録削除に伴う自動解除。同上の理由で" +
      "編集画面から書けない)",
    keys: ["dmUndeliverableAt"],
  },
  "src/app/api/properties/[id]/owners/route.ts:58": {
    reason: "owner.updatedAt のみ(所有者リンク時の行ロックtouch)",
    keys: ["updatedAt"],
  },
  "src/app/api/properties/sale-dm/drafts/[id]/outcome/route.ts:257": {
    reason:
      "property.dmUndeliverableAt=null のみ(訂正による自動解除。同上の理由で" +
      "編集画面から書けない)",
    keys: ["dmUndeliverableAt"],
  },
  "src/lib/registry-pdf/process.ts:500": {
    reason:
      "owner.updatedAt のみ(添付済み謄本からの反映で、候補の所有者を物件行より先に" +
      "id順で押さえる touch。ロック順を /owners 窓口と同じ Owner→物件 にそろえる)",
    keys: ["updatedAt"],
  },
  "src/lib/registry-pdf/process.ts:868": {
    reason:
      "owner.updatedAt のみ(ロック後の再探索で拾った所有者を、アーカイブされていない" +
      "条件で押さえる touch。押さえられなければ新規作成に回す)",
    keys: ["updatedAt"],
  },
  "src/lib/registry-pdf/process.ts:743": {
    reason: "owner.updatedAt のみ(既存所有者再利用時の行ロックtouch)",
    keys: ["updatedAt"],
  },
  // ⚠下の2件は「編集画面で書けない項目」ではない(buildingName は書ける)。例外の理由は別:
  //   applyBuildingLink は必ず物件の保存と同じトランザクションで、物件を作った直後(新しい行)
  //   か version を進める更新の直後に呼ばれる。版番号はその保存で1回だけ進む(2回進めない)。
  "src/lib/building-link/apply.ts:136": {
    reason:
      "property.buildingId=null のみ(棟から外す。棟の自動づけ。呼び出し側が同じトランザクションで" +
      "物件を作る/version を進める更新をした後に呼ぶ=版番号はその保存で進む)",
    keys: ["buildingId"],
  },
  "src/lib/building-link/apply.ts:233": {
    reason:
      "property.buildingId/buildingName(棟へつなぎ、物件名を棟の正式な表記にそろえる。" +
      "理由は上と同じ=同じトランザクションの保存が版番号を進める)",
    keys: ["buildingId", "buildingName"],
  },
  "src/lib/case-status-auto.ts:77": {
    reason:
      "property.caseStatus のみ(案件ステータスの自動の切り替え 2026-10-20)。caseStatus は編集ウィンドウ" +
      "(FORM_FIELDS)に無い=鍵を持つ人の保存が上書きしない。版を進めると、所有者の申込などで編集中の人の保存が" +
      "409 で負ける(D9 と同じ理由)ので進めない。プルダウンの保存は人の選択が後勝ちでよい",
    keys: ["caseStatus"],
  },
  "src/lib/deals/status-link.ts:99": {
    reason:
      "property.caseStatus のみ(取引の状態との連動 2026-10-31)。case-status-auto.ts と同じ理由で版を進めない" +
      "=caseStatus は編集ウィンドウに無く、取引の保存で物件の編集中の人を 409 にしない",
    keys: ["caseStatus"],
  },
  "src/lib/deals/case-dates-sync.ts:48": {
    reason:
      "property.contractPlannedOn/settlementPlannedOn のみ(取引の契約日時・決済日時の写し 2026-11-26)。" +
      "物件の保存では受け付けない項目(編集ウィンドウにも無い)=鍵を持つ人の保存が上書きしない。" +
      "版を進めると取引の保存で物件の編集中の人が 409 で負けるので進めない(status-link.ts と同じ理由)",
    keys: ["contractPlannedOn", "settlementPlannedOn"],
  },
  "src/lib/registry-status-auto.ts:83": {
    reason:
      "property.registryStatus のみ(謄本の添付で未取得→取得済の自動 2026-11-06)。編集ウィンドウは" +
      "変えた欄だけ送る=登記状況を触っていない人の保存は自動の値を上書きしない。版を進めると、謄本を添付しただけで" +
      "編集中の人の保存が 409 で負けるので進めない。その人が登記状況の欄を自分で変えて保存したら、人の選択が後勝ちでよい",
    keys: ["registryStatus"],
  },
  "src/lib/registry-status-auto.ts:102": {
    reason:
      "property.registryStatus のみ(「謄本に移す」で未取得→取得済の自動 2026-12-14)。上の添付のときと同じ理由で版を進めない",
    keys: ["registryStatus"],
  },
  "src/lib/registry-status-auto.ts:142": {
    reason:
      "property.registryStatus のみ(「通常に戻す」で、移したときに自動で上げた取得済を未確認へ戻す 2026-12-15 案a)。" +
      "取得済のままなら、の条件付き。上げるときと同じ理由で版を進めない",
    keys: ["registryStatus"],
  },
};

/**
 * 検出は**広めに**取る(@codex R6 P2 の教訓を踏襲)。Prisma の呼び方だけでなく、
 * 生SQL の UPDATE も拾う。検出した箇所は**1件残らず**一覧(VERSIONED /
 * ALLOWED_WITHOUT_VERSION)に載っていること、が合格条件。
 *
 * ⚠pure Node 実装(controller決定): grep/execSync は Git Bash 前提で
 * Windows ネイティブ環境と CI(ubuntu)で挙動が変わり得るため使わない。
 * `node:fs` でディレクトリを歩き、正規表現でマッチする行番号を集める。
 * CRLF は LF に正規化してから行分割する(手元 Windows と CI で行番号がずれない
 * ようにする。scan-test-crlf-normalization の教訓)。
 */
const WRITE_PATTERN =
  /\b(property|owner)\.(update|updateMany|upsert)\(|UPDATE\s+"?(properties|owners)"?/;

const EXCLUDE_DIRS = new Set(["__tests__", "generated", "node_modules"]);

/** review Minor 5: `.tsx` も対象にする(サーバコンポーネント/action に書き込みが
 *  生えても走査から隠れないように)。 */
function listSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      files.push(...listSourceFiles(full));
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))
    ) {
      files.push(full);
    }
  }
  return files;
}

/** 検出した書き込み箇所を `相対パス:行番号` の配列で返す(#テスト側の一覧のキーと同じ形)。 */
function writeSites(): string[] {
  const root = join(process.cwd(), "src");
  const sites: string[] = [];
  for (const file of listSourceFiles(root)) {
    const src = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const rel = relative(process.cwd(), file).replace(/\\/g, "/");
    const lines = src.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (WRITE_PATTERN.test(lines[i])) {
        sites.push(`${rel}:${i + 1}`);
      }
    }
  }
  return sites;
}

// ---------------------------------------------------------------------------
// review Important 1: check 4 は「最も近い行」で increment を割り当てていたため、
// 間隔の狭い**別の書き込み**(別モデル・別呼び出し)の increment を誤って
// 自分のものとして拾えてしまい、fetch-investigation.ts:646 で実際に空振りした
// (削除しても検出できない)。line距離ではなく、**その呼び出し自身の引数の
// 括弧バランス**の中だけを見るように作り直す。
// ---------------------------------------------------------------------------

/**
 * `startIdx`(既に1つ開いた括弧の直後の位置)から、対応する閉じ括弧までの
 * 中身を返す。文字列リテラル・コメントの中の括弧は数えない。
 */
function extractBalancedSpan(
  text: string,
  startIdx: number,
  openChar: string,
  closeChar: string,
): string {
  let depth = 1;
  let i = startIdx;
  const n = text.length;
  while (i < n && depth > 0) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      i++;
      while (i < n && text[i] !== quote) {
        if (text[i] === "\\") i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < n && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < n && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === openChar) depth++;
    else if (ch === closeChar) depth--;
    i++;
  }
  return text.slice(startIdx, Math.max(startIdx, i - 1));
}

/**
 * `version: { increment: 1 }`(オブジェクトリテラル形)と `x.version = { increment: 1 }`
 * (代入形。properties/[id]/clear-dm-undeliverable/route.ts のように条件つきで data を
 * 組み立てる経路がこの形を使う)の両方を1つの正規表現で拾う。
 *
 * review Important 1 後半: このパターン自体は型注釈(`version: { increment: 1 };` を
 * 型として書いた場合も)に一致し得るが、下の `siteHasOwnVersionIncrement` は
 * **呼び出し自身の引数の中**、または `data` 変数の**初期化式(型注釈より後ろ)**
 * だけにこのパターンを適用するため、型注釈だけでは実行時の bump の証拠になれない
 * (`corporate-restore-apply/route.ts:181` の型注釈はこの経路では見ない)。
 */
const VERSION_INCREMENT_PATTERN = /version\s*[:=]\s*\{\s*increment:\s*1\s*\}/;

/** ファイル内容から絶対文字位置 -> (行, その行内オフセット) を作るための行頭オフセット表。 */
function lineStartOffsets(lines: string[]): number[] {
  const offsets: number[] = [0];
  for (let i = 0; i < lines.length; i++) {
    offsets.push(offsets[i] + lines[i].length + 1); // +1 for the '\n' we split on
  }
  return offsets;
}

/**
 * `siteLine1Based` の呼び出し(`....update(`/`updateMany(`/`upsert(`)自身の
 * 引数括弧の中身を返す。呼び出し自体が見つからなければ null。
 *
 * ⚠review Important 1後半(Task 7レビュー Minor 9で持ち越し): `extractBalancedSpan`は
 * 正規表現リテラルの中の不釣り合いな括弧、正規表現の中の孤立したクォート、入れ子の
 * テンプレートリテラルを特別扱いしないため、稀にスパンが行き過ぎ(overrun)て
 * **後続の別の呼び出し**を自分の引数として取り込むことがある。抽出したスパンの中に
 * 別の `.update(`/`.updateMany(`/`.upsert(` が見つかったら、黙って通さず**ここで
 * 落ちる**(誤検出を握りつぶして「一致した」と誤判定するくらいなら、テストの失敗として
 * 気づけるほうが安全)。
 */
function callArgsSpanForSite(
  fullSrc: string,
  lines: string[],
  offsets: number[],
  siteLine1Based: number,
  contextLabel: string,
): string | null {
  const lineIdx = siteLine1Based - 1;
  const lineText = lines[lineIdx];
  const m = /\.(update|updateMany|upsert)\(/.exec(lineText);
  if (!m) return null;
  const openParenAbs = offsets[lineIdx] + m.index + m[0].length; // '(' の直後(既に depth=1)
  const span = extractBalancedSpan(fullSrc, openParenAbs, "(", ")");
  if (/\.(update|updateMany|upsert)\(/.test(span)) {
    throw new Error(
      `${contextLabel}: 引数括弧の中に別の .update/.updateMany/.upsert( が見つかった。` +
        "extractBalancedSpan が正規表現リテラルの括弧や入れ子のテンプレートリテラルで" +
        "overrunしている可能性がある。手動で確認すること。",
    );
  }
  return span;
}

/**
 * 呼び出し引数の中の `data:` が**その場のオブジェクトリテラル**なら、そのキー集合を
 * 返す。`data` が裸の識別子(変数参照)なら null を返す(=このスパンだけでは判定
 * できない、呼び出し元で別の解決を試みる)。
 */
function inlineDataObjectSpan(callArgs: string): string | null {
  const m = /\bdata\s*:\s*\{/.exec(callArgs);
  if (!m) return null;
  const openBraceAbs = m.index + m[0].length;
  return extractBalancedSpan(callArgs, openBraceAbs, "{", "}");
}

/** 裸の `data` 識別子(`data,` / `data }` / `data: data`)を引数が参照しているか。 */
function referencesBareDataVariable(callArgs: string): boolean {
  return /\bdata\s*[,}]/.test(callArgs) && !/\bdata\s*:\s*\{/.test(callArgs);
}

/**
 * `const data`/`let data` 宣言から `siteLine1Based`(呼び出し行)までのテキストを
 * 集め、**型注釈より後ろ**(`"} = {"` より後ろ)だけを対象に version increment
 * (オブジェクトリテラル形・代入形どちらも)を探す。これにより型注釈
 * (`version: { increment: 1 };` を型として書いた場合)は対象外になる
 * (review Important 1 の「型注釈を証拠にしない」要求)。
 */
function resolveBareDataVariableHasIncrement(
  lines: string[],
  siteLine1Based: number,
): boolean {
  const siteIdx = siteLine1Based - 1;
  for (let j = siteIdx; j >= Math.max(0, siteIdx - 80); j--) {
    if (/\b(?:const|let)\s+data\b/.test(lines[j])) {
      const block = lines.slice(j, siteIdx + 1).join("\n");
      const splitIdx = block.indexOf("} = {");
      // 型注釈(`const data: { ... }`)と初期化式(`= { ... }`)の境目。
      // ⚠review Important 1後半(Task 7レビュー Minor 9で持ち越し): 境目
      // (`"} = {"`)が見つからないときは**false を返す**(以前はブロック全体
      // = 型注釈だけを見てしまい、`const data: { version: { increment: 1 } }`
      // のような型注釈だけの宣言を「実行時に version を進めている」と誤判定
      // できてしまった)。境目が無ければ「実行時の増分の証拠は無い」とみなす。
      if (splitIdx < 0) return false;
      const runtimePart = block.slice(splitIdx + 1);
      return VERSION_INCREMENT_PATTERN.test(runtimePart);
    }
  }
  return false;
}

/**
 * VERSIONED の1箇所が、実際に**自分自身の呼び出し**(または自分が参照する
 * `data` 変数の初期化式)の中で version increment を書いているかを確認する。
 * 行距離での近傍割当はしない(review Important 1): 呼び出し自身の括弧バランスの
 * 中だけを見るため、間隔の狭い別の書き込み(別モデル・別呼び出し)の increment を
 * 誤って拾うことがない。
 */
function siteHasOwnVersionIncrement(
  fullSrc: string,
  lines: string[],
  offsets: number[],
  siteLine1Based: number,
  contextLabel: string,
): boolean {
  const callArgs = callArgsSpanForSite(fullSrc, lines, offsets, siteLine1Based, contextLabel);
  if (callArgs === null) return false;
  if (VERSION_INCREMENT_PATTERN.test(callArgs)) return true;
  if (referencesBareDataVariable(callArgs)) {
    return resolveBareDataVariableHasIncrement(lines, siteLine1Based);
  }
  return false;
}

function findVersionedSitesMissingIncrement(): string[] {
  const missing: string[] = [];
  for (const key of Object.keys(VERSIONED)) {
    const idx = key.lastIndexOf(":");
    const file = key.slice(0, idx);
    const line = Number(key.slice(idx + 1));
    const full = join(process.cwd(), file);
    const fullSrc = readFileSync(full, "utf8").replace(/\r\n/g, "\n");
    const lines = fullSrc.split("\n");
    const offsets = lineStartOffsets(lines);
    if (!siteHasOwnVersionIncrement(fullSrc, lines, offsets, line, key)) {
      missing.push(key);
    }
  }
  return missing;
}

// ---------------------------------------------------------------------------
// review Minor 4: ALLOWED_WITHOUT_VERSION は「載っているか」しか見ておらず、
// 後からそのサイトの `data:` が編集可能フィールドを書くように変わっても何も
// 落ちない。サイト自身の `data:` オブジェクトのキーが、許可した `keys` の
// 部分集合であることまで確認する。
// ---------------------------------------------------------------------------

/** オブジェクトリテラルの中身から、トップレベルのキー名一覧を返す。 */
function extractTopLevelKeys(objInner: string): string[] {
  const parts = splitTopLevel(objInner, ",");
  const keys: string[] = [];
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part || part.startsWith("...")) continue;
    const keyed = /^(?:"([^"]+)"|'([^']+)'|(\w+))\s*:/.exec(part);
    if (keyed) {
      keys.push(keyed[1] ?? keyed[2] ?? keyed[3]);
      continue;
    }
    const shorthand = /^(\w+)$/.exec(part);
    if (shorthand) keys.push(shorthand[1]);
  }
  return keys;
}

/** 深さ0のカンマだけで分割する(文字列リテラル・入れ子の括弧の中は無視)。 */
function splitTopLevel(text: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const start = i;
      const quote = ch;
      i++;
      while (i < n && text[i] !== quote) {
        if (text[i] === "\\") i++;
        i++;
      }
      i++;
      current += text.slice(start, i);
      continue;
    }
    if ("{([".includes(ch)) depth++;
    else if ("})]".includes(ch)) depth--;
    if (ch === sep && depth === 0) {
      parts.push(current);
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/**
 * ALLOWED_WITHOUT_VERSION の各サイト(コメント誤検出を除く)について、実際の
 * `data:` オブジェクトのキーが登録済み `keys` の部分集合かを確認する。
 * 部分集合でなければ「サイト → 想定外に書いているキー」を返す。
 */
function findAllowlistedSitesWithUnexpectedKeys(): Array<{
  site: string;
  unexpected: string[];
}> {
  const offenders: Array<{ site: string; unexpected: string[] }> = [];
  for (const [key, entry] of Object.entries(ALLOWED_WITHOUT_VERSION)) {
    if (entry.isComment) continue;
    const idx = key.lastIndexOf(":");
    const file = key.slice(0, idx);
    const line = Number(key.slice(idx + 1));
    const full = join(process.cwd(), file);
    const fullSrc = readFileSync(full, "utf8").replace(/\r\n/g, "\n");
    const lines = fullSrc.split("\n");
    const offsets = lineStartOffsets(lines);
    const callArgs = callArgsSpanForSite(fullSrc, lines, offsets, line, key);
    if (callArgs === null) {
      offenders.push({ site: key, unexpected: ["<呼び出しを再抽出できない>"] });
      continue;
    }
    const dataSpan = inlineDataObjectSpan(callArgs);
    if (dataSpan === null) {
      // data が裸の変数参照など、この単純な抽出では判定できない形。
      // ALLOWED_WITHOUT_VERSION の現在の15件は全て `data: { ... }` の
      // インラインリテラルなので、ここに来ること自体が形の変化のサイン。
      offenders.push({
        site: key,
        unexpected: ["<data がインラインオブジェクトではない(形が変わった)>"],
      });
      continue;
    }
    const actualKeys = extractTopLevelKeys(dataSpan);
    const allowed = new Set(entry.keys ?? []);
    const unexpected = actualKeys.filter((k) => !allowed.has(k));
    if (unexpected.length > 0) {
      offenders.push({ site: key, unexpected });
    }
  }
  return offenders;
}

describe("版番号の走査(仕様5.4 / Task 9)", () => {
  it("物件・所有者を書き換える箇所は、1件残らず一覧に載っている", () => {
    const known = new Set([
      ...Object.keys(VERSIONED),
      ...Object.keys(ALLOWED_WITHOUT_VERSION),
    ]);
    const sites = writeSites();
    const unknown = sites.filter((k) => !known.has(k));
    expect(
      unknown,
      unknown.length > 0
        ? `新しい書き込み箇所が見つかった: ${unknown.join(", ")}\n` +
            "この箇所は version:{increment:1} を足すか、docs/superpowers/plans/" +
            "2026-09-18-edit-lock-version-inventory.md と version-increment-scan.test.ts の " +
            "VERSIONED / ALLOWED_WITHOUT_VERSION 両方に理由つきで追記すること。"
        : undefined,
    ).toEqual([]);
  });

  it("一覧に載っている行は、今もその場所に存在する(行のずれを検出する)", () => {
    const sites = new Set(writeSites());
    const known = [
      ...Object.keys(VERSIONED),
      ...Object.keys(ALLOWED_WITHOUT_VERSION),
    ];
    const stale = known.filter((k) => !sites.has(k));
    expect(
      stale,
      stale.length > 0
        ? `一覧の行が実際のコードからずれている: ${stale.join(", ")}\n` +
            "ファイルが編集されて行番号がずれたか、書き込み自体が消えた。" +
            "version-increment-scan.test.ts の一覧を実際の行番号に更新すること。"
        : undefined,
    ).toEqual([]);
  });

  it("検出パターン自体が空振りしていない(健全性の確認)", () => {
    // 現時点で 54 箇所(VERSIONED 39 + ALLOWED_WITHOUT_VERSION 15)を検出している。
    // 0件はパターン自体が壊れているサイン。
    expect(writeSites().length).toBeGreaterThanOrEqual(50);
  });

  it("VERSIONED に載っている箇所は、実際に version increment を書いている(中身の空振り検出)", () => {
    const missing = findVersionedSitesMissingIncrement();
    expect(
      missing,
      missing.length > 0
        ? `VERSIONED に載っているのに version:{increment:1} が見つからない: ${missing.join(", ")}\n` +
            "一覧への記載だけでは足りない。実際のコードから version increment が消えている" +
            "(退行)か、一覧の記載が誤り。"
        : undefined,
    ).toEqual([]);
  });

  it("ALLOWED_WITHOUT_VERSION の各サイトは、許可したキー以外を data に書いていない(review Minor 4)", () => {
    const offenders = findAllowlistedSitesWithUnexpectedKeys();
    expect(
      offenders,
      offenders.length > 0
        ? offenders
            .map(
              (o) =>
                `${o.site} が想定外のキー(${o.unexpected.join(", ")})を書くようになった。` +
                "version increment を足すか、inventory と ALLOWED_WITHOUT_VERSION.keys に理由つきで追記すること。",
            )
            .join("\n")
        : undefined,
    ).toEqual([]);
  });
});
