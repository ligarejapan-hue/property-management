-- 査定の申込に「どの広告から来たか」を持たせる(2026-12-24 発注者承認)。
--
-- - ad_channel: google / yahoo / smartnews / chatgpt / unknown(既定 unknown)。CHECK で決まった値だけにする。
-- - ad_channel_manual: 手で直したら true(以後、自動の判定で上書きしない)。既定 false。
-- - 既存の行: 広告から来た申込(source が public か hp)だけ、保存済みのクリックID・utm_source から1回だけ計算して入れる。
--   決め方はアプリ(src/lib/sale-dm-letter/inquiry-ad-channel.ts の adChannelOf)と同じ:
--     1. gclid / gbraid / wbraid → google、yclid → yahoo、oppref → chatgpt(この順)
--     2. クリックIDが無ければ utm_source(小文字・前後の空白を除く)の頭: google / yahoo / smartnews / chatgpt・openai
--     3. どちらも無ければ unknown
--   クリックIDは受け付けたときに許可リストで確かめた値だけが入っている(合わなければ NULL)=「空でない」で足りる。
--   名前・電話・メールなど個人情報の列は読まない・書かない。手紙の QR の申込(source=dm)は unknown のまま。
--
-- 戻し方: アプリを前の版に戻すだけでよい(列は残してよい・前の版は読まない)。
--   列を消すときは: DROP INDEX "dm_inquiries_ad_channel_idx";
--     ALTER TABLE "dm_inquiries" DROP CONSTRAINT "dm_inquiries_ad_channel_check";
--     ALTER TABLE "dm_inquiries" DROP COLUMN "ad_channel", DROP COLUMN "ad_channel_manual";

BEGIN;
-- 書き込みを短く止める。10秒待っても取れなければ諦める
--   (失敗したら全部取り消し。やり直しは `npx prisma migrate resolve --rolled-back 20261224000000_dm_inquiry_ad_channel` → `npx prisma migrate deploy`)。
SET LOCAL lock_timeout = '10s';

-- AlterTable(定数の既定値つきの列の追加=表の書き直しは起きない)
ALTER TABLE "dm_inquiries"
ADD COLUMN "ad_channel" TEXT NOT NULL DEFAULT 'unknown',
ADD COLUMN "ad_channel_manual" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "dm_inquiries" ADD CONSTRAINT "dm_inquiries_ad_channel_check"
  CHECK ("ad_channel" IN ('google', 'yahoo', 'smartnews', 'chatgpt', 'unknown'));

-- 既存の行に1回だけ入れる(広告から来た申込だけ)。
UPDATE "dm_inquiries" SET "ad_channel" = CASE
  WHEN NULLIF(btrim(coalesce("gclid", '')), '') IS NOT NULL
    OR NULLIF(btrim(coalesce("gbraid", '')), '') IS NOT NULL
    OR NULLIF(btrim(coalesce("wbraid", '')), '') IS NOT NULL THEN 'google'
  WHEN NULLIF(btrim(coalesce("yclid", '')), '') IS NOT NULL THEN 'yahoo'
  WHEN NULLIF(btrim(coalesce("oppref", '')), '') IS NOT NULL THEN 'chatgpt'
  WHEN lower(btrim(coalesce("utm_source", ''))) LIKE 'google%' THEN 'google'
  WHEN lower(btrim(coalesce("utm_source", ''))) LIKE 'yahoo%' THEN 'yahoo'
  WHEN lower(btrim(coalesce("utm_source", ''))) LIKE 'smartnews%' THEN 'smartnews'
  WHEN lower(btrim(coalesce("utm_source", ''))) LIKE 'chatgpt%'
    OR lower(btrim(coalesce("utm_source", ''))) LIKE 'openai%' THEN 'chatgpt'
  ELSE 'unknown'
END
WHERE "source" IN ('public', 'hp');

-- CreateIndex
CREATE INDEX "dm_inquiries_ad_channel_idx" ON "dm_inquiries"("ad_channel");

COMMIT;
