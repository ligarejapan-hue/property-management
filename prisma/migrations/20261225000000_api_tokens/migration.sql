-- 個人ごとの API トークン(iPhone のショートカットから間取り図を送る・2026-12-25 発注者)。**新しい表を1つ足すだけ**(既存の行は書き換えない)。
--
-- - api_tokens: トークンそのものは置かない(SHA-256 の値=token_hash だけ)。行はアプリが作る(この migration では作らない)。
-- - 利用者を消すと、その人のトークンも一緒に消える。
--
-- 戻し方: アプリを前の版に戻すだけでよい(表は残してよい・前の版は読まない)。
--   消すときは: DROP TABLE "api_tokens";

BEGIN;
-- 既存の表(users)へ外部キーを張るときに短く書き込み止めにする。10秒待っても取れなければ諦める
--   (失敗したら全部取り消し。やり直しは `npx prisma migrate resolve --rolled-back 20261225000000_api_tokens` → `npx prisma migrate deploy`)。
SET LOCAL lock_timeout = '10s';

-- CreateTable
CREATE TABLE "api_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "token_prefix" TEXT NOT NULL,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "api_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "api_tokens_token_hash_key" ON "api_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "api_tokens_user_id_idx" ON "api_tokens"("user_id");

-- AddForeignKey
ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
