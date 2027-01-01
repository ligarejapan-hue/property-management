/**
 * 「今も効力のある登記」の要約（rights）の配線と、PII を漏らさない作りの固定。
 * 既存の parse route テストと同じく、ソースの形を確かめる。
 */
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";

const read = (p: string) => fs.readFileSync(path.resolve(process.cwd(), p), "utf8");
const routeSrc = read("src/app/api/import/registry-pdf/parse/route.ts");
const moduleSrcs = ["index.ts", "extract.ts", "analyze.ts", "lines.ts"].map((f) =>
  read(`src/lib/registry-strike/${f}`),
);

describe("registry-pdf parse route: rights の配線", () => {
  it("プレビュー応答に rights を含める", () => {
    expect(routeSrc).toMatch(/summarizeRegistryRightsWithReason\(\{\s*pdf:\s*pdfBuffer,\s*text\s*\}\)/);
    expect(routeSrc).toMatch(/parsed,\s*rights: rights && !canSeeHistoryNames \? hideHistoryNames\(rights\) : rights,/);
  });

  it("画像だけのPDF（likely_scanned）では作らない", () => {
    expect(routeSrc).toMatch(/const judged = isLikelyScanned\s*\?\s*\{ rights: null, notJudged: null \}/);
  });

  it("プレビュー専用: rights を DB 書き込みや AuditLog に使わない", () => {
    expect(routeSrc).not.toMatch(/prisma\./);
    expect(routeSrc).not.toMatch(/auditLog\.create|createAuditLog|writeAuditLog/i);
  });
});

describe("registry-strike: 氏名・住所・本文をログに出さない", () => {
  it("console 出力をしない", () => {
    for (const src of moduleSrcs) expect(src).not.toMatch(/console\./);
  });

  it("失敗は null にして例外の中身を返さない", () => {
    const index = moduleSrcs[0];
    // 理由は page_limit / failed の2つだけ（例外の文・本文は返さない）
    // 時間切れだけはそのまま投げる（「読めない」で確定させない）。それ以外は理由の記号だけを返す。
    expect(index).toMatch(/catch \(e\) \{\s*\n\s*if \(\(e as \{ code\?: unknown \} \| null\)\?\.code === PDF_READ_TIMEOUT\) throw e;\s*\n\s*\/\/[^\n]*\n\s*return \{ rights: null, notJudged: e instanceof RegistryPdfPageLimitError \? "page_limit" : "failed" \};/);
    expect(index).not.toMatch(/e\.message|String\(e\)/);
  });
});

describe("registry-strike: ページ上限", () => {
  it("上限を超えるPDFは途中までで判定せず、失敗（null）にする", () => {
    const extract = read("src/lib/registry-strike/extract.ts");
    expect(extract).toMatch(/if \(doc\.numPages > MAX_PAGES\) \{\s*\n\s*throw/);
    expect(extract).not.toMatch(/Math\.min\(doc\.numPages, MAX_PAGES\)/);
  });
});

describe("registry-pdf parse route: 全部事項の所有者", () => {
  it("全部事項なら、確認画面の所有者を判定結果で埋める（判定できなければ空＋警告）", () => {
    expect(routeSrc).toMatch(/if \(isFullCertificateText\(text\)\) \{\s*\n\s*if \(rights && hasDeterminedOwners\(rights\)\) \{\s*\n\s*parsed\.owners = ownersFromRights\(rights\);/);
    expect(routeSrc).toMatch(/parsed\.owners = \[\];\s*\n\s*parsed\.warnings = \[\.\.\.parsed\.warnings, FULL_CERTIFICATE_PREVIEW_WARNING\]/);
    // 確認の要る注記がある判定は、下書きとして見せて注意を出す
    expect(routeSrc).toMatch(/parsed\.warnings = \[\.\.\.parsed\.warnings, FULL_CERTIFICATE_REVIEW_WARNING\]/);
  });
});

describe("抹消済みの事項の名前は、権限のある人にだけ返す（API 側で確かめる）", () => {
  it("取込の下見: 謄本を見る権限と所有者を見る権限の両方が無ければ、名前を外して返す", () => {
    expect(routeSrc).toMatch(
      /const canSeeHistoryNames =\s*\n\s*hasPermission\(perms, "registry_pdf", "preview"\) && hasPermission\(perms, "owner", "read"\);/,
    );
    // 伏せずに rights をそのまま返す書き方に戻さない
    expect(routeSrc).not.toMatch(/parsed,\s*rights,\s*\n/);
  });

  it("取込の下見: 全部事項を判定しなかった理由（30ページ超など）を返す", () => {
    expect(routeSrc).toMatch(/rightsNotJudged: isFullCertificateText\(text\) \? judged\.notJudged : null,/);
  });

  it("取引の登記の現況: 過去の名義人・権利者・目的の名前は showNames のときだけ", () => {
    const view = read("src/lib/deals/registry-rights.ts");
    expect(view).toMatch(/formerOwners: o\.showNames \? \(s\.summary\.formerOwners \?\? \[\]\)\.map\(\(f\) => \(\{ \.\.\.f \}\)\) : \[\],/);
    expect(view).toMatch(/purpose: o\.showNames \? e\.purpose : maskPurpose\(e\.purpose\), holder: o\.showNames \? e\.holder : null,/);
    const route = read("src/app/api/deals/[id]/registry-rights/route.ts");
    expect(route).toMatch(/registryResultView\(state, \{ showNames: hasPermission\(perms, "owner", "read"\) \}\)/);
  });

  it("抹消済みの一覧は保存しない・監査に名前を入れない（history.ts は読むだけの部品）", () => {
    const history = read("src/lib/registry-strike/history.ts");
    expect(history).not.toMatch(/prisma|writeAuditLog|console\./);
  });
});
