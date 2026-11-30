-- 人が作った添付ファイルの種類(2026-11-30 発注者「種類を新しく作れるように」)。
-- 表を1つ足すだけ(今ある表・行は触らない)。
-- 戻すとき: この表を DROP するだけ。ただし作った種類を付けた添付は doc_kind に `custom_…` が残り、
--   画面では種類名が出ず「その他」の名前の扱いになる(段階は doc_stage のまま・ファイルは消えない)。

-- CreateTable
CREATE TABLE "attachment_doc_kinds" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3),

    CONSTRAINT "attachment_doc_kinds_pkey" PRIMARY KEY ("id"),
    -- 本人確認(identity)の段階には作れない(本人確認は code で開ける人を絞っている)。
    CONSTRAINT "attachment_doc_kinds_stage_check" CHECK ("stage" IN ('pre_contract', 'management', 'contract', 'settlement', 'rental')),
    -- 決まった種類の code とぶつからないように、必ず custom_ で始める。
    CONSTRAINT "attachment_doc_kinds_code_check" CHECK ("code" LIKE 'custom\_%'),
    CONSTRAINT "attachment_doc_kinds_name_check" CHECK (char_length("name") BETWEEN 1 AND 30 AND "name" = btrim("name"))
);

-- CreateIndex
CREATE UNIQUE INDEX "attachment_doc_kinds_code_key" ON "attachment_doc_kinds"("code");

-- CreateIndex
CREATE UNIQUE INDEX "attachment_doc_kinds_stage_name_key" ON "attachment_doc_kinds"("stage", "name");
