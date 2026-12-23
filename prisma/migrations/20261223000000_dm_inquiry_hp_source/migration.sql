-- HP(WordPress)の査定フォームの申込を「査定の申込」に入れる(2026-12-23 発注者承認)。
--
-- - external_id: HP の申込の番号(WordPress の投稿ID)。(source, external_id) の一意で、同じ申込が何回届いても1件だけにする。
-- - source_page: 送信元ページの題名(200字まで・アプリが確かめて入れる)。
-- - request_fingerprint: 中身の指紋(sha256 の16進)。同じ番号で中身の違う要求を受けないため。
-- - すべて NULL 可・初期値なし=列を足すだけで表の書き直しは起きない。既存の行は書き換えない(既存の行の external_id は NULL=一意にぶつからない)。
-- - CHECK dm_inquiries_origin_check を緩める: 「宛先か DMの種類のどちらかは必ずある」に「または HP の申込(source='hp' かつ external_id あり)」を足す。
--   既存の行はすべて前の条件を満たしているので、新しい条件も満たす(作り直しで弾かれる行は無い)。
--
-- 戻し方: アプリを前の版に戻すだけでよい(列・一意・緩めた CHECK は残してよい・前の版は source='hp' の行を作らない)。
--   元の CHECK に戻すときは、先に source='hp' の行が無いことを確かめてから:
--     ALTER TABLE "dm_inquiries" DROP CONSTRAINT "dm_inquiries_origin_check";
--     ALTER TABLE "dm_inquiries" ADD CONSTRAINT "dm_inquiries_origin_check" CHECK ("draft_id" IS NOT NULL OR "scenario_id" IS NOT NULL);
--   列を消すときは: DROP INDEX "dm_inquiries_source_external_id_key";
--     ALTER TABLE "dm_inquiries" DROP COLUMN "external_id", DROP COLUMN "source_page", DROP COLUMN "request_fingerprint";

BEGIN;
-- 書き込みを短く止める。10秒待っても取れなければ諦める
--   (失敗したら全部取り消し。やり直しは `npx prisma migrate resolve --rolled-back 20261223000000_dm_inquiry_hp_source` → `npx prisma migrate deploy`)。
SET LOCAL lock_timeout = '10s';

-- AlterTable
ALTER TABLE "dm_inquiries"
ADD COLUMN "external_id" TEXT,
ADD COLUMN "source_page" TEXT,
ADD COLUMN "request_fingerprint" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "dm_inquiries_source_external_id_key" ON "dm_inquiries"("source", "external_id");

-- CHECK を緩める(消して作り直す)。
ALTER TABLE "dm_inquiries" DROP CONSTRAINT "dm_inquiries_origin_check";
ALTER TABLE "dm_inquiries" ADD CONSTRAINT "dm_inquiries_origin_check"
  CHECK ("draft_id" IS NOT NULL OR "scenario_id" IS NOT NULL OR ("source" = 'hp' AND "external_id" IS NOT NULL));

COMMIT;
