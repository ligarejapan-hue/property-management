-- 広告用の公開ページ(/lp/<公開名>)の営業よけ(2026-12-14 発注者承認)。dm_inquiries に4列を足すだけ。
-- 既定値つき1列+空でもよい3列。既存の行は埋め直さない(既存の申込は「要確認ではない・点数なし・未確認の印なし」のまま)。
-- 戻すとき: この4列を DROP するだけ(古いコードはこの列を読まない)。

-- AlterTable
ALTER TABLE "dm_inquiries" ADD COLUMN "spam_suspect" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "dm_inquiries" ADD COLUMN "spam_reason" TEXT;
ALTER TABLE "dm_inquiries" ADD COLUMN "recaptcha_score" DOUBLE PRECISION;
ALTER TABLE "dm_inquiries" ADD COLUMN "recaptcha_unverified" TEXT;
