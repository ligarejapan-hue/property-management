-- 一括査定の会社(どの査定サイトから入った反響か・2026-11-30 発注者)。
-- 列を1つと索引を1つ足すだけ(今ある行は触らない=全部 NULL のまま)。
-- 値の検査はアプリ側(導入ルート introduction_route と同じやり方)。
-- 戻すとき: この列を DROP するだけ(導入ルートなど他の欄は変わらない)。

-- AlterTable
ALTER TABLE "properties" ADD COLUMN "bulk_assessment_site" TEXT;

-- CreateIndex
CREATE INDEX "properties_bulk_assessment_site_idx" ON "properties"("bulk_assessment_site");
