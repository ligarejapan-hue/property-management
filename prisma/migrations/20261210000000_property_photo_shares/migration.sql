-- 物件の写真の共有リンク(2026-12-09 発注者)。**新しい表を2つ足すだけ**(既存の行は書き換えない)。
--
-- - property_photo_shares: 共有リンク(トークンは保存しない)。property_photo_share_items: リンクに入れた写真。
-- - 写真・物件を消すと、行も一緒に消える(リンクからも見えなくなる)。
-- - 行はアプリが作る(この migration では作らない)。
--
-- 戻し方: アプリを前の版に戻すだけでよい(表は残してよい・前の版は読まない)。
--   消すときは: DROP TABLE "property_photo_share_items"; DROP TABLE "property_photo_shares";

BEGIN;
-- 既存の表(properties・property_photos・users)へ外部キーを張るときに短く書き込み止めにする。10秒待っても取れなければ諦める
--   (失敗したら全部取り消し。やり直しは `npx prisma migrate resolve --rolled-back 20261210000000_property_photo_shares` → `npx prisma migrate deploy`)。
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "property_photo_shares" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "public_id" TEXT NOT NULL,
    "title" TEXT,
    "memo" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "download_count" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "property_photo_shares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_photo_share_items" (
    "share_id" UUID NOT NULL,
    "photo_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "property_photo_share_items_pkey" PRIMARY KEY ("share_id","photo_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "property_photo_shares_public_id_key" ON "property_photo_shares"("public_id");

-- CreateIndex
CREATE INDEX "property_photo_shares_property_id_created_at_idx" ON "property_photo_shares"("property_id", "created_at");

-- CreateIndex
CREATE INDEX "property_photo_share_items_photo_id_idx" ON "property_photo_share_items"("photo_id");

-- AddForeignKey
ALTER TABLE "property_photo_shares" ADD CONSTRAINT "property_photo_shares_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_photo_shares" ADD CONSTRAINT "property_photo_shares_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_photo_share_items" ADD CONSTRAINT "property_photo_share_items_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "property_photo_shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_photo_share_items" ADD CONSTRAINT "property_photo_share_items_photo_id_fkey" FOREIGN KEY ("photo_id") REFERENCES "property_photos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
