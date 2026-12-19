-- 「間取り・3D」タブの公開リンク(第4弾・2026-12-19 発注者)。**新しい表を1つ足すだけ**(既存の行は書き換えない)。
--
-- - property_room_shares: 物件ごとに1本(property_id が一意)。トークンそのものは置かない(publicId と鍵で作る)。
-- - 物件を消すと、行も一緒に消える。行はアプリが作る(この migration では作らない)。
--
-- 戻し方: アプリを前の版に戻すだけでよい(表は残してよい・前の版は読まない)。
--   消すときは: DROP TABLE "property_room_shares";

BEGIN;
-- 既存の表(properties・users)へ外部キーを張るときに短く書き込み止めにする。10秒待っても取れなければ諦める
--   (失敗したら全部取り消し。やり直しは `npx prisma migrate resolve --rolled-back 20261219000000_property_room_shares` → `npx prisma migrate deploy`)。
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "property_room_shares" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "public_id" TEXT NOT NULL,
    "address_mode" TEXT NOT NULL DEFAULT 'town',
    "revoked_at" TIMESTAMP(3),
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "property_room_shares_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "property_room_shares_property_id_key" ON "property_room_shares"("property_id");

-- CreateIndex
CREATE UNIQUE INDEX "property_room_shares_public_id_key" ON "property_room_shares"("public_id");

-- AddForeignKey
ALTER TABLE "property_room_shares" ADD CONSTRAINT "property_room_shares_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_room_shares" ADD CONSTRAINT "property_room_shares_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
