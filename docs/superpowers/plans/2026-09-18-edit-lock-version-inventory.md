# Task 9: 版番号を進めない書き込みが無いことの確認(仕様 5.4) — 洗い出し結果

Step 1(`grep -rnE "(property|owner)\.(update|updateMany|upsert)\(|UPDATE \"?(properties|owners)\"?" src --include=*.ts | grep -v __tests__ | grep -v src/generated`)で検出した **54件**を1件ずつ開き、`data:` の中身そのもの(近くの行ではない)を読んで判定した。

判定は3つだけ:
- **要修正** = 編集画面で変えられる項目を書くのに版番号を進めていなかった → 本 Task で `version: { increment: 1 }` を追加した
- **対象外(許可)** = 編集画面で変えられない項目だけを書く(理由を明記)
- **対応済** = 元から版番号を進めていた

同じ内容を `src/lib/edit-lock/__tests__/version-increment-scan.test.ts` の `VERSIONED` / `ALLOWED_WITHOUT_VERSION` にも転記済み(走査テストは「検出した箇所が1件残らず一覧にあるか」「一覧の行がまだそこにあるか」「VERSIONED は実際に version increment を伴っているか」の3点だけを機械的に見る)。

## 要修正(本 Task で修正・11件)

Task 7 が直した「謄本取込が所有者の法人番号を版番号を進めずに埋めていた」バグと**同じ形の穴**。編集画面を開いていた人の保存が、これらの書き込みを黙って上書きしていた(修正前)。各行に対応する振る舞いテストを追加し、RED→GREEN を確認済み。

| # | ファイル:行 | 書く項目(編集画面で変えられるもの) | 修正内容 | 追加した振る舞いテスト |
|---|---|---|---|---|
| 1 | `src/app/api/import/csv/route.ts:631`(2026-10-05 重複更新を棟のつなぎと同じトランザクションへ移して 588→611→import 追加で612→棟郵便番号の書き先・取込の目印で615→2026-10-06 変更ログを同じ tx で書く import 追加で616→2026-10-07 取込行の確定用の import 追加で617→2026-10-15 取り込みの記録を受け取った直後に作るよう移して613→2026-11-11 土地の現況の import 追加で615→区分になった行の現況の確かめ直しで619→2026-11-30 一括査定の会社を空にする処理で631) | `finalUpdateData`(UPDATABLE_PROPERTY_FIELDS: address/postalCode/lotNumber/buildingNumber/note/…)。棟だけつなぐ行は空の data+version で進め、続けて同じトランザクションで applyBuildingLink | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/properties-csv-import-postal-code.test.ts`「13. update時にversionを進める」 |
| 2 | `src/app/api/import/jobs/[jobId]/rollback/route.ts:559`(2026-09-21 main合流で行番号ずれ・旧:461→493→外部レビュー対応で502→2026-09-28 業者からの反響の除外で525→2026-10-05 取込が作った空の棟の後始末で536→棟の復元で559) | `restoreData`(RESTORABLE_PROPERTY_FIELDS = UPDATABLE_PROPERTY_FIELDS ∩ PROPERTY_TRACKED_FIELDS、2026-10-05 から CSV 重複更新がつないだ buildingId/buildingName も組で) | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/import-rollback-restore-version.test.ts`(新規) |
| 3 | `src/app/api/import/jobs/[jobId]/rows/[rowId]/manual-link-reception-owner/route.ts:380` | `propertyUpdates`(lotNumber/buildingNumber。roomNoは対象外だが同じ更新に同居) | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/manual-link-archive-filter.test.ts`「物件の空欄補完は version を進める」 |
| 4 | `src/app/api/import/reception-owner/route.ts:361` | `updates`(lotNumber/buildingNumber/roomNo。同上) | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/reception-owner-archive-race.test.ts`「物件の空欄補完(lotNumber)は…」 |
| 5 | `src/app/api/import/reception-owner/route.ts:413` | `dmStatus`(hold→send昇格。PropertyEditForm「DM判断」で編集可能) | `data` に `version: { increment: 1 }` を追加 | 同上「DM○による dmStatus: hold→send の昇格は…」 |
| 6 | `src/app/api/import/reception-owner/route.ts:754` | `corporateNumber`(所有者編集カードの法人番号入力欄=`properties/[id]/page.tsx:1590`) | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/owner-corporate-import-integration.test.ts`「(Task 9) reuse パスの空欄埋めは…」(source-assertion。理由は本文末尾) |
| 7 | `src/app/api/import/reception-owner/route.ts:766` | `corporateNumber`/`companyRegistryNumber`(分断型復元。同上の入力欄) | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/corporate-import-guard-integration.test.ts`「(Task 9) 分断型復元の空欄埋めは…」(source-assertion) |
| 8 | `src/app/api/properties/sale-dm/drafts/[id]/outcome/route.ts:245` | `dmStatus`(no_send昇格。PropertyEditForm「DM判断」) | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/sale-dm-outcome-route.test.ts`「(Task 9) returned_undeliverable の物件連動は…」 |
| 9 | `src/app/api/properties/[id]/clear-dm-undeliverable/route.ts:64` | `dmStatus`(`restoreDmStatus` 指定時のみ。同上) | `restoreDmStatus` 指定時のみ `data.version = { increment: 1 }` を追加(dmUndeliverableAtのみのクリアは対象外のまま) | `src/lib/__tests__/sale-dm-clear-undeliverable-route.test.ts`「(Task 9) restoreDmStatus 指定時は…」 |
| 9b | `src/lib/dm-reaction/clear-undeliverable.ts:179` | `dmStatus`(宛先不明の解除で no_send→send に戻すときのみ。2026-11-13 追加) | 戻すときのみ `data` に `version: { increment: 1 }`(dmUndeliverableAtのみのクリアは対象外) | `src/lib/dm-reaction/__tests__/clear-undeliverable.test.ts`「★印を付け…」「印はあるが DM 可否が…」 |
| 10 | `src/app/api/properties/[id]/dm-logs/[logId]/reaction/route.ts:280` | `dmStatus`(no_send昇格。同上) | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/dm-reaction-patch-route.test.ts`「(Task 9) undeliverable 連動は…」 |
| 11 | `src/lib/registry-fetch/auto-fetch.ts:255`(`releaseSchedulingLock`) | `registryStatus`(scheduled解除。PropertyEditForm「登記状況」で編集可能) | `data` に `version: { increment: 1 }` を追加 | `src/lib/__tests__/registry-auto-fetch-api.test.ts`「8. provider失敗時に…」に追記 |
| 12 | `src/lib/bulk-assessment-site-backfill.ts:117`(2026-11-30 追加) | `bulkAssessmentSite`(既にある一括査定の物件に会社を入れる one-shot。物件の詳細の「一括査定の会社」で編集可能) | 初めから `data` に `version: { increment: 1 }` | `src/lib/__tests__/bulk-assessment-site-backfill.test.ts` |

**#6/#7 の補足**: `owner-corporate-import-integration.test.ts` / `corporate-import-guard-integration.test.ts` は、この2ファイル(reception-owner・registry-pdf・owner-csv の法人番号統合)を**最初から source-assertion(正規表現でコード片を固定)方式**で検証する既存方針を取っている(ファイル冒頭のコメントに明記)。他の9件は full prisma mock による振る舞いテストにしたが、#6/#7 はこの既存ファイル群の慣習(reception-owner の corporateNumber 書込は同ファイル内に既に同種の source-assertion が複数ある)に合わせ、同じ形式で「version increment を伴う」ことを固定した。

**#11 の補足**: この行は当初、`registryStatus` を「編集画面では変えられない運用フラグ」の例としてブリーフに挙げられていたが、実際に調べたところ **`registryStatus` は `src/components/properties/property-edit-form.tsx:129`(FORM_FIELDS の「登記状況」select)で編集画面から変更できる**。同じ `registryStatus` を書く他の2箇所(`src/lib/registry-pdf/process.ts:825`・`src/lib/registry-fetch/auto-fetch.ts:4338`)は既に version increment を伴っており、この解除処理(`releaseSchedulingLock`)だけが漏れていた。同じ資源・同じフィールドへの書き込みで一貫性が無かったため、要修正と判断し修正した。

## 対象外(許可・15件)

| ファイル:行 | 書く項目 | 編集画面で書けない理由 |
|---|---|---|
| `src/app/api/admin/owners/correction/merge/route.ts:516` | `owner.updatedAt` のみ | 行ロック獲得のための touch-update。`updatedAt` は `PATCH /api/owners/[id]` の `updateOwnerSchema` にも `property-edit-form.tsx`/所有者編集フォームにも無く、画面から送信できない |
| `src/app/api/admin/owners/correction/merge/route.ts:524` | 同上(source側) | 同上 |
| `src/app/api/admin/owners/correction/mislink/route.ts:406` | `owner.updatedAt` のみ | 同上 |
| `src/app/api/admin/owners/correction/mislink/route.ts:435` | `property.updatedAt` のみ | 同上。`updatedAt` は `updatePropertySchema` にも `property-edit-form.tsx` の FORM_FIELDS にも無い |
| `src/app/api/import/jobs/[jobId]/rows/[rowId]/manual-link-reception-owner/route.ts:281` | `owner.updatedAt` のみ | 同上(所有者行ロックtouch) |
| `src/app/api/import/jobs/[jobId]/rows/[rowId]/route.ts:209` | `owner.updatedAt` のみ | 同上 |
| `src/app/api/import/paste/commit/route.ts:407` | `owner.updatedAt` のみ | 同上(既存所有者へのリンク可否確認のための行ロックtouch) |
| `src/app/api/import/reception-owner/route.ts:624` | `owner.updatedAt` のみ | 同上 |
| `src/app/api/owners/[id]/memos/route.ts:241` | (コード本体ではない) | **正規表現の誤検出**。`owner.updateMany({ where: { id, isArchived: false } })` という文字列は、実際の呼び出しの使い方を説明する**コードコメント**であり、実行されるコードではない(実際の呼び出しは同ファイル252行目) |
| `src/app/api/owners/[id]/memos/route.ts:252` | `owner.updatedAt` のみ | メモ作成時の行ロックtouch(archive/mergeとの直列化用)。owner本体のフィールドは一切書かない |
| `src/app/api/properties/[id]/dm-logs/[logId]/reaction/route.ts:293` | `property.dmUndeliverableAt = null` のみ | 残数ゼロによる自動解除。`dmUndeliverableAt` は `updatePropertySchema` にも `property-edit-form.tsx` の FORM_FIELDS にも存在せず、編集画面から書けない(dmStatus自体は据え置きで触らない) |
| `src/app/api/properties/[id]/dm-logs/[logId]/route.ts:90` | `property.dmUndeliverableAt = null` のみ | 送付記録削除に伴う自動解除。理由は同上 |
| `src/app/api/properties/[id]/owners/route.ts:58` | `owner.updatedAt` のみ | 所有者リンク時の行ロックtouch |
| `src/app/api/properties/sale-dm/drafts/[id]/outcome/route.ts:257` | `property.dmUndeliverableAt = null` のみ | 訂正による自動解除。理由は上記2件と同じ |
| `src/lib/registry-pdf/process.ts:424` | `owner.updatedAt` のみ | 既存所有者再利用時の行ロックtouch |
| `src/lib/building-link/apply.ts:136` | `property.buildingId = null` のみ | (2026-10-05 棟の自動づけで追加)**編集画面で書けない項目ではない**が、`applyBuildingLink` は必ず物件の保存と同じトランザクションで、物件を作った直後(新しい行)か version を進める更新の直後に呼ばれる。版番号はその保存で1回だけ進む |
| `src/lib/building-link/apply.ts:233` | `property.buildingId`/`buildingName` | 同上(棟へつなぎ、物件名を棟の正式な表記にそろえる) |
| `src/lib/case-status-auto.ts:77` | `property.caseStatus` のみ | (2026-10-20 案件ステータスの自動の切り替えで追加)`caseStatus` は `property-edit-form.tsx` の FORM_FIELDS に無く、鍵を持つ人の保存が上書きしない。版を進めると、所有者の申込(公開の経路)や査定報告書の添付で、編集中の人の保存が409で負ける(D9 と同じ理由)ため進めない。物件詳細のプルダウンは版を送るが、自動は前に進めるだけなので人の選択が後勝ちでよい |
| `src/lib/deals/case-dates-sync.ts:48` | `property.contractPlannedOn` / `settlementPlannedOn` のみ | (2026-11-26 契約日・決済予定日を取引の日付の写しにしたときに追加)この2つは物件の保存では受け付けず、編集画面にも無い=鍵を持つ人の保存が上書きしない。版を進めると、取引の保存で物件の編集中の人の保存が409で負ける(案件ステータスの連動と同じ理由)ため進めない |
| `src/lib/registry-status-auto.ts:77` | `property.registryStatus` のみ | (2026-11-06 謄本の添付で登記状況を未取得→取得済にする自動で追加)`registryStatus` は編集画面にあるが、編集画面は変えた欄だけ送るので、登記状況を触っていない人の保存は自動の値を上書きしない。版を進めると、謄本を添付しただけで編集中の人の保存が409で負ける(D9 と同じ理由)ため進めない。その人が登記状況を自分で変えて保存したら人の選択が後勝ちでよい。取得中(謄本の取得の鍵)からは上げない |

`updatedAt` が編集画面から書けないことの根拠: `src/lib/validators.ts` の `updatePropertySchema`(200-241行)・`updateOwnerSchema`(266-283行)のどちらにも `updatedAt` フィールドが無く、`property-edit-form.tsx` の `FORM_FIELDS`(105-158行)にも該当キーが無い。`dmUndeliverableAt` も両スキーマ・両フォームどちらにも存在しない。

## 対応済(元から版番号を進めていた・28件)

| ファイル:行 | 書く項目 |
|---|---|
| `src/app/api/admin/owners/[id]/correction/address-fill/route.ts:275` | `owner.address`(空欄補完) |
| `src/app/api/admin/owners/[id]/correction/archive/route.ts:249` | `owner.isArchived` |
| `src/app/api/admin/owners/[id]/correction/unarchive/route.ts:70` | `owner.isArchived=false`(アーカイブを戻す・2026-11-24) |
| `src/app/api/admin/owners/[id]/correction/contact-fix/route.ts:332` | `owner` の連絡先系動的フィールド |
| `src/app/api/admin/owners/[id]/correction/name-fix/route.ts:239` | `owner.name` |
| `src/app/api/admin/owners/[id]/correction/text-fix/route.ts:299` | `owner` の動的フィールド + `currentZip` |
| `src/app/api/admin/owners/[id]/registry-address-cleanup/route.ts:168` | `owner.address` |
| `src/app/api/admin/owners/correction/corporate-number-bulk-apply/route.ts:124` | `owner.corporateNumber` |
| `src/app/api/admin/owners/correction/corporate-restore-apply/route.ts:135` | `owner.name` |
| `src/app/api/admin/owners/correction/corporate-restore-apply/route.ts:208` | `owner.name`/`corporateNumber`/`companyRegistryNumber`/`address` |
| `src/app/api/admin/owners/correction/merge/route.ts:754` | `owner.isArchived`(source側の統合アーカイブ) |
| `src/app/api/admin/owners/correction/merge/route.ts:787` | `owner.currentAddress`/`currentZip`(master引き継ぎ)+法人のペアの `address`/`zip`/`phone`/`corporateNumber`/`companyRegistryNumber`/`email`/`nameKana`(空欄だけ写す・2026-11-24) |
| `src/app/api/admin/owners/correction/mislink/route.ts:518` | `owner.version` のみ(付け替えのinvalidation) |
| `src/app/api/admin/owners/correction/mislink/route.ts:531` | `owner.version` のみ(target側) |
| `src/app/api/admin/owners/correction/mislink/route.ts:545` | `property.version` のみ |
| `src/app/api/import/jobs/[jobId]/rows/[rowId]/manual-link-reception-owner/route.ts:335` | `owner` の住所ペア空欄補完(2026-11-12〜: 同じ物件で同じ人が住所違いで2回出たとき、この処理で作った人は後の住所に替える) |
| `src/app/api/import/jobs/[jobId]/rows/[rowId]/route.ts:243` | `owner` の住所ペア空欄補完 |
| `src/app/api/import/reception-owner/route.ts:690` | `owner` の住所ペア空欄補完(2026-11-12〜: 同じ物件で同じ人が住所違いで2回出たとき、この取り込みで作った人は後の住所に替える) |
| `src/app/api/owners/[id]/corporate-apply/route.ts:368` | `owner` の法人番号適用フィールド(編集画面本体の保存窓口) |
| `src/app/api/owners/[id]/corporate-cleanup/route.ts:248` | `owner.name`/`address`/`note`/`corporateNumber` |
| `src/app/api/owners/[id]/route.ts:213` | `owner` の編集画面フィールド一式(編集画面本体の保存窓口) |
| `src/app/api/properties/[id]/actions/route.ts:157` | `property` のアクション実行結果フィールド |
| `src/app/api/properties/[id]/route.ts:494` | `property` の編集画面フィールド一式(編集画面本体の保存窓口) |
| `src/app/api/properties/[id]/parcel-change/route.ts:87` | `property` の地番(1筆目)・ほかの土地・建物(分筆・合筆の記録・2026-11-06。行ロック→編集中の鍵の確認→版の条件つき更新) |
| `src/app/api/properties/[id]/parcel-detach/route.ts:77` | `property` のほかの土地・建物(この筆を別の物件にする・2026-11-06。行ロック→編集中の鍵の確認→版の条件つき更新) |
| `src/lib/sales-sheet/property-writeback/apply-writeback.ts:30` | `property` の販売条件(販売図面の作成画面で入れた値の書き戻し。F3で追加。呼び出し側が `FOR UPDATE`+担当者スコープを取った上で `where` に version を付けて書く) |
| `src/app/api/properties/sale-dm/campaigns/[id]/properties/[propertyId]/scenario/route.ts:212` | `property.dmScenarioId`(売却DMの発送の画面から物件単位で「種類を変える」。DMの種類 PR-S2 Task 5。物件行 `FOR UPDATE`+編集中の鍵の確認の後、`where` に読んだ version を付けて書く・変更履歴1行) |
| `src/lib/building-link/rename.ts:126` | `property.buildingName`(棟の名前を直したとき、つながっている全部屋へ反映。段3 Task 14。部屋の行(id順 `FOR UPDATE`)→棟の行(`FOR NO KEY UPDATE`)の後・編集中の鍵が0件のときだけ同じトランザクションで書く。`version: { increment: 1 }` を伴う) |
| `src/app/api/properties/bulk-update/route.ts:87` | `property.caseStatus`/`registryStatus`/`dmStatus`/`assignedTo` |
| `src/lib/investigation/fetch-investigation.ts:646` | `property.zoningDistrict`/`buildingCoverageRatio`/`floorAreaRatio` |
| `src/lib/registry-fetch/auto-fetch.ts:4338` | `property.registryStatus = scheduled`(有料取得の予約) |
| `src/lib/registry-fetch/auto-fetch.ts:4579` | `property.registryStatus = obtained`(有料取得の確定) |
| `src/lib/registry-pdf/process.ts:203` | `owner.corporateNumber`(Task 7 で修正済) |
| `src/lib/registry-pdf/process.ts:825` | `property.registryStatus`/`realEstateNumber`/`lotNumber`/`buildingNumber` |
| `src/lib/registry-pdf/process.ts:318` | (2026-11-12 同じ物件の同じ名前)`owner.address`(`setOwnerAddressGuarded`)。使い回す人の住所も郵便番号も空なら埋める／この実行で作った人が、この実行の書いた住所のままなら後の行の住所に替える。所有者の行を押さえてから読み直し・編集中は書かない |
| `src/lib/registry-pdf/fill-areas.ts:62` | (2026-10-25 謄本から面積)`property.exclusiveAreaRegistry`/`landArea`/`landAreaMethod`/`totalFloorArea` の空欄補完(物件の画面の添付・一括取込・物件を指定しない取込から) |
| `src/lib/registry-owner-check/service.ts:476` | (2026-11-08 謄本の名義の確認)`property.dmStatus` を未判断→送付可に戻す(このままでよい・謄本の名義に直すで選んだとき) |
| `src/lib/dm-batch/second-letter.ts:345` | (2026-11-16 同じ所有者あての2通目)`property.dmStatus` を送付可→送付不可に(宛名CSV・売却DMの作成で、宛先が1つも残らなかった物件)。物件の行を押さえてから読み直し・編集中は書かない |

合計: 要修正11 + 対象外15 + 対応済28 = **54件**(全件解決・unresolved行なし)。

⚠追記(F3・販売図面の書き戻し): `apply-writeback.ts:30` を1件足して **55件**。同ファイルの `building.updateMany`(50行目)は走査の対象表(物件・所有者)に入らないため一覧には載らない(版番号は同じく `where` で照合し `increment` している)。

⚠追記(DMの種類 PR-S2 Task 5・「種類を変える」): `sale-dm/campaigns/[id]/properties/[propertyId]/scenario/route.ts:212` を1件足して **56件**。

⚠追記(棟の自動づけ 段3 Task 14・棟の名前の反映): `building-link/rename.ts:121` を1件足して **57件**(対応済)。

## 判定の根拠にした資料

- 編集画面で変更可能なフィールドの一次資料: `src/lib/validators.ts` の `updatePropertySchema`(物件)・`updateOwnerSchema`(所有者)、および実際のフォーム定義 `src/components/properties/property-edit-form.tsx`(FORM_FIELDS)・`src/app/(dashboard)/properties/[id]/page.tsx`(所有者編集カード。`editableFields.corporateNumber` の入力欄含む)。
- `UPDATABLE_PROPERTY_FIELDS` / `RESTORABLE_PROPERTY_FIELDS` の定義: `src/lib/import-dedupe.ts` / `src/lib/import-rollback.ts`。
- Task 7 の先例(法人番号の版番号追加): commit `a5a9e05e`(`fix(registry-pdf): 法人番号の補完で版番号を進め、編集中は補完を見送る`)。

## 第2の走査: 所有者フィールド権限のドリフト検出

`src/lib/edit-lock/permissions.ts` の `OWNER_FIELD_RESOURCES`(「所有者の何らかのフィールドを書けるか」の判定に使う resource 一覧)は、`src/app/api/owners/[id]/route.ts` の `fieldWriteChecks`(実際の書込ゲート)の resource 集合と手作業で二重管理されている(既存コメントに明記)。

**authoritative source として `fieldWriteChecks` を採用した理由**: `src/lib/permissions.ts` の `resolveOwnerDisplayConfig` や `prisma/seed.ts` も `owner_*` resource の一覧を持つが、これらは「表示レベルの解決」「初期テンプレートへの割当」という別の関心事の副産物であり、"どの resource が所有者フィールドの書込を許可するか" を定義してはいない。それを実際に定義している唯一のコードが `fieldWriteChecks` であり、`OWNER_FIELD_RESOURCES` 自身の既存コメントも既にこれを正としている(controller決定・2026-09-18)。

`src/lib/edit-lock/__tests__/owner-field-permission-drift-scan.test.ts` を新設し、`fieldWriteChecks` の resource 集合(重複除去)と `OWNER_FIELD_RESOURCES` を自動比較する。片方だけに新しい resource が足された場合、差分を名指しして失敗する。`OWNER_FIELD_RESOURCES` はこのテストが import して直接比較できるよう `export` に変更した(振る舞いは変えていない)。

## 走査テストの構成(round 1 レビュー対応後)

`src/lib/edit-lock/__tests__/version-increment-scan.test.ts`(5テスト):
1. 検出した書き込み箇所が1件残らず `VERSIONED`/`ALLOWED_WITHOUT_VERSION` のどちらかに載っているか
2. 一覧に載っている行が今もそこに存在するか(行のずれ検出)
3. 検出パターン自体が空振りしていないか(健全性)
4. `VERSIONED` の各箇所が実際に `version: { increment: 1 }`(またはその代入形)を伴っているか
5. `ALLOWED_WITHOUT_VERSION` の各箇所(コメント誤検出を除く)が、許可した `keys` 以外を `data:` に書いていないか(review Minor 4)

**check 4 の設計変更(round 1 Important 1 対応)**: 当初は「見つけた increment 行を最も近い呼び出し行へ割り当てる(最近傍割当)」方式だったが、レビューが `src/lib/investigation/fetch-investigation.ts:646` で実際に空振りすることを実証した(同ファイルに `propertyInvestigation.*` 向けの increment が5個あり、うち1個(`:639`)が間隔の近い `property.updateMany`(`:646`)へ誤って割り当てられ、`:653` の本物の increment を消しても検出できなかった)。現在は**その呼び出し自身の引数の括弧バランス**(`extractBalancedSpan`)の中だけを見るように作り直した。`data` が裸の変数(`clear-dm-undeliverable/route.ts:64` の `data` / `corporate-restore-apply/route.ts:203` の `data`)を参照する2箇所だけは、その変数の宣言から呼び出し行までのテキストを遡り、**型注釈より後ろ**(`"} = {"` より後ろ)だけを見ることで、型注釈(`corporate-restore-apply/route.ts:184` の `version: { increment: 1 };` という型)を実行時の証拠として数えない。

**sweep 検証(round 1 で実施)**: `VERSIONED` の 39 箇所すべてについて、その箇所自身の increment を取り除いて `siteHasOwnVersionIncrement` が false を返すことを確認するスクリプトを実行した結果は **39/39 検出**(カバーできない箇所は無い)。加えて実ファイルへの実削除でも4パターン(素朴な空振り実証済みの `fetch-investigation.ts:653`・裸変数の `corporate-restore-apply/route.ts:203`・裸変数+代入形の `clear-dm-undeliverable/route.ts:64`・間隔の狭い3つ組の中央 `mislink/route.ts:531`)を個別に確認し、いずれも該当箇所だけが失敗し、`md5sum` でファイルを元に戻せることを確認した。

⚠**フォーマッタの脆さ**(review Minor 7): この一覧は54行を**行番号**で特定しており、`owner-corporate-import-integration.test.ts` の2つの source-assertion テスト(#6/#7)も1行の正確な整形(`data: { corporateNumber: cnDecision.corporateNumber, version: { increment: 1 } }` 等)に依存している。`npm run format`(`prettier --write .`)を実行すると、行の折り返しが変わってこの一覧の行番号と source-assertion の両方が同時にずれる可能性がある。**もし実行してしまったら**: (1) `npx vitest run src/lib/edit-lock/__tests__/version-increment-scan.test.ts` を実行し、「一覧の行が実際のコードからずれている」の失敗メッセージが新しい行番号を教えてくれるのでそれを本ドキュメントと `VERSIONED`/`ALLOWED_WITHOUT_VERSION` に反映する。(2) `owner-corporate-import-integration.test.ts`/`corporate-import-guard-integration.test.ts` の該当テストが失敗したら、正規表現を新しい改行位置に合わせて調整する(判定内容は変えない)。

## round 1 レビュー対応: 隠れていた「版番号は上がらない」という前提の記述(Important 2)

このタスクが version increment を足した後も、以下5箇所のコメント・1箇所のテストタイトルが「version を上げない書込経路がある」という**修正前の前提**をそのまま残しており、修正済みの経路を名指ししているものもあった(そのまま読むと defense-in-depth のガードを不要と誤解し、外してしまう恐れがあった)。**ガード自体はどれも削除しておらず**、根拠の記述だけを「version 単独に頼らない TOCTOU 対策」に書き直した:

- `src/lib/registry-fetch/auto-fetch.ts:144-149`(`recoverExpectedAddress` のコメント)
- `src/lib/registry-fetch/auto-fetch.ts:4415-4421`(貼付直前の再確認のコメント)
- `src/app/api/admin/owners/correction/corporate-restore-apply/route.ts:129-134`(name_fragment パスの楽観ロックコメント)
- 同ファイル `:202-207`(分断型パスの楽観ロックコメント。fix #6 の reception-owner reuse を名指ししていた)
- `src/lib/__tests__/registry-auto-fetch-api.test.ts:1546-1552`(テストタイトルと本文コメント)
