-- 物件の「間取り・3D」タブ(2026-12-18 発注者)。**新しい表を2つ足すだけ**(既存の行は書き換えない)。
--
-- - property_rooms: 部屋(部屋名・面積・並び順)。property_room_files: 部屋のファイル(間取り図の PDF とページの画像。3D・写真・動画もここに入れる予定)。
-- - 物件・部屋を消すと、行も一緒に消える。行はアプリが作る(この migration では作らない)。
--
-- 戻し方: アプリを前の版に戻すだけでよい(表は残してよい・前の版は読まない)。
--   消すときは: DROP TABLE "property_room_files"; DROP TABLE "property_rooms";

BEGIN;
-- 既存の表(properties・users)へ外部キーを張るときに短く書き込み止めにする。10秒待っても取れなければ諦める
--   (失敗したら全部取り消し。やり直しは `npx prisma migrate resolve --rolled-back 20261218000000_property_rooms` → `npx prisma migrate deploy`)。
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "property_rooms" (
    "id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "area_sqm" DECIMAL(8,2),
    "area_source" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "property_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "property_room_files" (
    "id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "thumb_key" TEXT,
    "file_name" TEXT NOT NULL,
    "file_size" INTEGER NOT NULL,
    "mime_type" TEXT NOT NULL,
    "parent_id" UUID,
    "page_no" INTEGER,
    "page_count" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "area_candidates" DECIMAL(8,2)[] DEFAULT ARRAY[]::DECIMAL(8,2)[],
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "property_room_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "property_rooms_property_id_sort_order_idx" ON "property_rooms"("property_id", "sort_order");

-- CreateIndex
CREATE INDEX "property_room_files_room_id_kind_sort_order_idx" ON "property_room_files"("room_id", "kind", "sort_order");

-- CreateIndex
CREATE INDEX "property_room_files_property_id_idx" ON "property_room_files"("property_id");

-- CreateIndex
CREATE UNIQUE INDEX "property_room_files_parent_id_page_no_key" ON "property_room_files"("parent_id", "page_no");

-- AddForeignKey
ALTER TABLE "property_rooms" ADD CONSTRAINT "property_rooms_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_rooms" ADD CONSTRAINT "property_rooms_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_room_files" ADD CONSTRAINT "property_room_files_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "property_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_room_files" ADD CONSTRAINT "property_room_files_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_room_files" ADD CONSTRAINT "property_room_files_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "property_room_files"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "property_room_files" ADD CONSTRAINT "property_room_files_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
