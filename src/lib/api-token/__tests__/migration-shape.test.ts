/**
 * API トークンの migration は「表を1つ足すだけ」(既存の表・行を書き換えない)ことを固定する。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const MIGRATION = path.join(process.cwd(), "prisma/migrations/20261225000000_api_tokens/migration.sql");
const SCHEMA = path.join(process.cwd(), "prisma/schema.prisma");
const read = (f: string) => fs.readFileSync(f, "utf-8").replace(/\r\n/g, "\n");
/** コメントを除いた SQL の文。 */
const statements = (sql: string) =>
  sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);

describe("API トークンの migration", () => {
  const sql = read(MIGRATION);
  const stmts = statements(sql);

  it("表 api_tokens を作るだけ(既存の表は外部キーを張る以外に触らない)", () => {
    for (const s of stmts) {
      const ok =
        /^BEGIN$/.test(s) ||
        /^COMMIT$/.test(s) ||
        /^SET LOCAL lock_timeout = '10s'$/.test(s) ||
        /^CREATE TABLE "api_tokens"/.test(s) ||
        /^CREATE (UNIQUE )?INDEX "api_tokens_[a-z_]+" ON "api_tokens"/.test(s) ||
        /^ALTER TABLE "api_tokens" ADD CONSTRAINT "api_tokens_user_id_fkey" FOREIGN KEY \("user_id"\) REFERENCES "users"\("id"\) ON DELETE CASCADE ON UPDATE CASCADE$/.test(s);
      expect(ok, s).toBe(true);
    }
    expect(stmts.join("\n")).not.toMatch(/\bDROP\b|\bUPDATE "|\bDELETE FROM\b|\bINSERT INTO\b/);
  });

  it("トークンの値そのものを置く列は無い(SHA-256 の値と頭の文字だけ)", () => {
    const table = stmts.find((s) => s.startsWith('CREATE TABLE "api_tokens"')) ?? "";
    expect(table).toContain('"token_hash" TEXT NOT NULL');
    expect(table).toContain('"token_prefix" TEXT NOT NULL');
    expect(table).not.toMatch(/"token"\s/);
    expect(sql).toContain('CREATE UNIQUE INDEX "api_tokens_token_hash_key" ON "api_tokens"("token_hash")');
  });

  it("schema の ApiToken と列がそろっている", () => {
    const schema = read(SCHEMA);
    const model = schema.slice(schema.indexOf("model ApiToken {"), schema.indexOf("}", schema.indexOf("model ApiToken {")));
    for (const col of ["user_id", "token_hash", "token_prefix", "last_used_at", "revoked_at", "created_at", "updated_at"]) {
      expect(model).toContain(`@map("${col}")`);
      expect(sql).toContain(`"${col}"`);
    }
    expect(model).toContain('@@map("api_tokens")');
    expect(model).toContain("tokenHash   String    @unique");
    expect(model).toContain("onDelete: Cascade");
  });
});
