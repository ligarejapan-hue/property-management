-- 広告の成約データを送り返す準備 Phase 1(2026-12-20 発注者承認)。**申込の表に列を7つ足すだけ**(既存の行は書き換えない)。
--
-- - gbraid / wbraid(Google)・yclid(Yahoo!)・oppref(ChatGPT): LP を開いた URL の広告のクリックID。gclid は前からある列。
--   値は許可リスト(英数字と . _ - ・英字1つ以上・256字まで)に合うものだけをアプリが入れる。
-- - appraised_at / mediation_at / closed_at: 査定実施・媒介契約・成約の日時(段階ごとに残す・直す・消すは画面から)。
-- - すべて NULL 可・初期値なし=列を足すだけで表の書き直しは起きない。
--
-- 戻し方: アプリを前の版に戻すだけでよい(列は残してよい・前の版は読まない)。
--   消すときは: ALTER TABLE "dm_inquiries" DROP COLUMN "gbraid", DROP COLUMN "wbraid", DROP COLUMN "yclid", DROP COLUMN "oppref",
--     DROP COLUMN "appraised_at", DROP COLUMN "mediation_at", DROP COLUMN "closed_at";

BEGIN;
-- 列を足す間だけ短く書き込み止めにする。10秒待っても取れなければ諦める
--   (失敗したら全部取り消し。やり直しは `npx prisma migrate resolve --rolled-back 20261220000000_dm_inquiry_click_ids_stages` → `npx prisma migrate deploy`)。
SET LOCAL lock_timeout = '10s';

-- AlterTable
ALTER TABLE "dm_inquiries"
ADD COLUMN "gbraid" TEXT,
ADD COLUMN "wbraid" TEXT,
ADD COLUMN "yclid" TEXT,
ADD COLUMN "oppref" TEXT,
ADD COLUMN "appraised_at" TIMESTAMP(3),
ADD COLUMN "mediation_at" TIMESTAMP(3),
ADD COLUMN "closed_at" TIMESTAMP(3);

COMMIT;
