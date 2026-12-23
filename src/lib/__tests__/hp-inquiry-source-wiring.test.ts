import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { AD_INTAKE_SOURCES, AUTO_REPLY_SENT_STATES, isAdIntakeSource } from "@/lib/sale-dm-letter/inquiry-source";

// 2026-12-23 発注者「HP の査定フォームの申込を「査定の申込」に入れる」: 段階・CSV・要確認・一覧の札は
// 広告用の公開ページ(public)と HP(hp)の両方を同じ決まりで扱う。「public だけ」の判定が残っていないことを走査で守る。

const ROOT = process.cwd();
function src(rel: string): string {
  return readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
}

describe("出どころの判定", () => {
  it("広告から来た反響=public と hp と phone(電話で受けて手で登録・2026-12-24)", () => {
    expect([...AD_INTAKE_SOURCES]).toEqual(["public", "hp", "phone"]);
    expect(isAdIntakeSource("public")).toBe(true);
    expect(isAdIntakeSource("hp")).toBe(true);
    expect(isAdIntakeSource("dm")).toBe(false);
    expect(isAdIntakeSource(null)).toBe(false);
  });
  it("受付メールが届いたとみなす状態=sent と sent_by_hp", () => {
    expect([...AUTO_REPLY_SENT_STATES]).toEqual(["sent", "sent_by_hp"]);
  });
});

describe("public だけの判定が残っていない", () => {
  const files = [
    "src/app/api/properties/sale-dm/inquiries/route.ts",
    "src/app/api/properties/sale-dm/inquiries/[inquiryId]/review/route.ts",
    "src/app/api/properties/sale-dm/inquiries/[inquiryId]/stage/route.ts",
    "src/app/api/properties/sale-dm/inquiries/conversions-csv/route.ts",
  ];
  it.each(files)("%s", (rel) => {
    // LP のリンク(公開名)は広告用の公開ページだけのもの=その1か所だけは public に限る。
    const s = src(rel).replace('lpUrl: r.source === "public" ? publicLpUrl(', "");
    expect(s).not.toMatch(/source\s*[!=]==\s*"public"/);
    expect(s).not.toMatch(/source:\s*"public"/);
    // 要確認の切り替えは外から届く申込(public・hp)だけ=isSpamReviewSource(2026-12-24)。
    expect(s).toMatch(/AD_INTAKE_SOURCES|isAdIntakeSource|isSpamReviewSource/);
  });
  it("一覧の画面: HP の札・要確認と段階の行は public と hp の両方", () => {
    const s = src("src/components/sale-dm/inquiry-list.tsx");
    expect(s).toContain('data-inquiry-source="hp"');
    expect(s).toContain("{HP_SOURCE_LABEL}");
    expect(s).toMatch(/isSpamReviewSource\(i\.source\) && i\.review/);
    expect(s).toMatch(/isAdIntakeSource\(i\.source\) && i\.adConversion/);
  });
  it("一覧の API: HP の申込に LP のリンクは付けない・送信元ページを返す", () => {
    const s = src("src/app/api/properties/sale-dm/inquiries/route.ts");
    expect(s).toContain('lpUrl: r.source === "public" ? publicLpUrl(');
    // 送信元ページの題名は外から届く文字=電話・メールを素で見られる人だけ(@codex #888 P1)。
    expect(s).toContain('sourcePage: r.source === "hp" && freeTextVisible ? (r.sourcePage ?? null) : null');
  });
  it("通知メール: 送信元ページの題名は件名・本文に入れない(最小の詳しさでも件名は出る・@codex #888 P1)", () => {
    const s = src("src/lib/sale-dm-letter/inquiry-notify.ts");
    expect(s).not.toContain("sourcePage");
    expect(s).toMatch(/\? HP_SOURCE_LABEL \/\//);
  });
  it("追客メール・受付メールの重複確認は HP が送った受付メールも数える", () => {
    expect(src("src/lib/lead-followup/run.ts")).toContain("autoReplyStatus: { in: [...AUTO_REPLY_SENT_STATES] }");
    expect(src("src/lib/sale-dm-letter/inquiry-auto-reply.ts")).toContain('autoReplyStatus: { in: ["sending", ...AUTO_REPLY_SENT_STATES] }');
  });
  it("受け口は受付メールを送らない(HP が送る)・通知メールは送る", () => {
    const s = src("src/app/lp/hp-inquiry/route.ts");
    expect(s).toContain("startInquiryNotify(recorded.inquiryId)");
    expect(s).not.toContain("startInquiryAutoReply");
    // 個人情報をログに出さない: console に渡すのはエラーの種類だけ。
    for (const m of s.matchAll(/console\.(error|warn|log|info)\(([^)]*)\)/g)) {
      expect(m[2]).not.toMatch(/\bv\b|input|body|json|name:\s*v|secret|signature/i);
    }
  });
});

describe("migration", () => {
  it("列を3つ足す・一意を作る・CHECK を緩める(HP の申込=source='hp' かつ external_id あり)だけ", () => {
    const sql = src("prisma/migrations/20261223000000_dm_inquiry_hp_source/migration.sql");
    const body = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(body).toMatch(/ADD COLUMN "external_id" TEXT,\s*ADD COLUMN "source_page" TEXT,\s*ADD COLUMN "request_fingerprint" TEXT;/);
    expect(body).toContain('CREATE UNIQUE INDEX "dm_inquiries_source_external_id_key" ON "dm_inquiries"("source", "external_id");');
    expect(body).toContain('CHECK ("draft_id" IS NOT NULL OR "scenario_id" IS NOT NULL OR ("source" = \'hp\' AND "external_id" IS NOT NULL))');
    expect(body).not.toMatch(/DROP COLUMN|DROP TABLE|ALTER COLUMN|UPDATE |DELETE /);
    expect(body).toMatch(/BEGIN;[\s\S]*SET LOCAL lock_timeout = '10s';[\s\S]*COMMIT;/);
  });
});
