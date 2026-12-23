-- 電話で受けた申込を「査定の申込」に手で登録できるようにする(2026-12-24 発注者承認)。
--
-- - CHECK dm_inquiries_origin_check を緩める: 「宛先か DMの種類のどちらかは必ずある、または HP の申込」に
--   「または電話で受けて手で登録した申込(source='phone')」を足す。電話の申込には宛先も種類も HP の番号も無い。
-- - 列は足さない・既存の行は書き換えない。既存の行はすべて前の条件を満たしているので、新しい条件も満たす。
--
-- 戻し方: アプリを前の版に戻すだけでよい(緩めた CHECK は残してよい・前の版は source='phone' の行を作らない)。
--   元の CHECK に戻すときは、先に source='phone' の行が無いことを確かめてから:
--     ALTER TABLE "dm_inquiries" DROP CONSTRAINT "dm_inquiries_origin_check";
--     ALTER TABLE "dm_inquiries" ADD CONSTRAINT "dm_inquiries_origin_check"
--       CHECK ("draft_id" IS NOT NULL OR "scenario_id" IS NOT NULL OR ("source" = 'hp' AND "external_id" IS NOT NULL));

BEGIN;
-- 書き込みを短く止める。10秒待っても取れなければ諦める
--   (失敗したら全部取り消し。やり直しは `npx prisma migrate resolve --rolled-back 20261224010000_dm_inquiry_phone_source` → `npx prisma migrate deploy`)。
SET LOCAL lock_timeout = '10s';

ALTER TABLE "dm_inquiries" DROP CONSTRAINT "dm_inquiries_origin_check";
ALTER TABLE "dm_inquiries" ADD CONSTRAINT "dm_inquiries_origin_check"
  CHECK ("draft_id" IS NOT NULL OR "scenario_id" IS NOT NULL OR ("source" = 'hp' AND "external_id" IS NOT NULL) OR "source" = 'phone');

COMMIT;
