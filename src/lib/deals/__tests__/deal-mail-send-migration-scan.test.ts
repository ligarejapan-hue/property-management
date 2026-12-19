import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8").replace(/\r\n/g, "\n");
const sql = read("prisma/migrations/20261220000000_add_deal_mail_sends/migration.sql");
const schema = read("prisma/schema.prisma");

describe("取引の書類のメール送付 migration(足すだけ)", () => {
  it("表を2つ作る", () => {
    expect(sql).toMatch(/CREATE TABLE "deal_mail_sends"/);
    expect(sql).toMatch(/CREATE TABLE "deal_mail_send_recipients"/);
    expect(sql.match(/CREATE TABLE/g)).toHaveLength(2);
  });
  it("取引・送った人・送付へは RESTRICT", () => {
    expect(sql).toMatch(/"deal_mail_sends_deal_id_fkey" FOREIGN KEY \("deal_id"\) REFERENCES "deals"\("id"\) ON DELETE RESTRICT/);
    expect(sql).toMatch(/"deal_mail_sends_sent_by_id_fkey" FOREIGN KEY \("sent_by_id"\) REFERENCES "users"\("id"\) ON DELETE RESTRICT/);
    expect(sql).toMatch(/"deal_mail_send_recipients_send_id_fkey" FOREIGN KEY \("send_id"\) REFERENCES "deal_mail_sends"\("id"\) ON DELETE RESTRICT/);
  });
  it("押し直しの鍵は送った人ごとに一意・索引", () => {
    expect(sql).toMatch(/CREATE UNIQUE INDEX "deal_mail_sends_sent_by_id_client_token_key" ON "deal_mail_sends"\("sent_by_id", "client_token"\);/);
    expect(sql).toMatch(/CREATE INDEX "deal_mail_sends_deal_id_created_at_idx" ON "deal_mail_sends"\("deal_id", "created_at"\);/);
    expect(sql).toMatch(/CREATE INDEX "deal_mail_send_recipients_send_id_sort_order_idx" ON "deal_mail_send_recipients"\("send_id", "sort_order"\);/);
    expect(sql).toMatch(/CREATE INDEX "deal_mail_send_recipients_to_address_idx" ON "deal_mail_send_recipients"\("to_address"\);/);
  });
  it("結果は資料送付と同じ型(新しい型を作らない)・本文の列は無い", () => {
    expect(sql).toMatch(/"result" "MaterialSendResult" NOT NULL DEFAULT 'sending',/);
    expect(sql).not.toMatch(/CREATE TYPE/);
    expect(sql).not.toMatch(/"body"/);
  });
  it("足すだけ(既存の表を変えない・消さない)", () => {
    expect(sql).not.toMatch(/ALTER |DROP |SET NOT NULL/);
  });
  it("schema にも同じ表がある", () => {
    expect(schema).toMatch(/@@map\("deal_mail_sends"\)/);
    expect(schema).toMatch(/@@map\("deal_mail_send_recipients"\)/);
    expect(schema).toMatch(/sentBy\s+User\s+@relation\("DealMailSendSentBy", fields: \[sentById\], references: \[id\], onDelete: Restrict\)/);
  });
});
